import { InjectQueue } from '@nestjs/bullmq';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OrderStatus, Prisma, UserStatus } from '@prisma/client';
import { Queue } from 'bullmq';
import { istDate, MarketCalendar } from '../common/market-calendar';
import { AppConfig } from '../config/configuration';
import { isConnectionError } from '../mail/mail-queue';
import { MailService } from '../mail/mail.service';
import { HolidaysService } from '../market/holidays.service';
import { PnlService } from '../pnl/pnl.service';
import { PrismaService } from '../prisma/prisma.service';
import { QUEUES } from '../queue/queue.module';
import { RedisService } from '../redis/redis.service';
import { MAX_OPEN_ROWS, renderTradeSummary } from './trade-summary.email';
import {
  inAppSummary,
  SUMMARY_NOTIFIER,
  SummaryNotifier,
  TRADE_SUMMARY_KIND,
} from './trade-summary.in-app';
import {
  closesInWindow,
  Fill,
  positionKey,
  summarize,
  summaryCutoff,
  summaryDaysBetween,
  summaryJobId,
  SummaryWindow,
  summaryWindow,
  TradeSummary,
} from './trade-summary.math';

export const TRADE_SUMMARY_DAILY_JOB = 'trade-summary-daily';
export const TRADE_SUMMARY_RUN_JOB = 'trade-summary-run';

/** The last summary day handled (YYYY-MM-DD), for catching up after a break. */
export const LAST_DAY_KEY = 'trade-summary:last-day';
const LAST_DAY_TTL_SECONDS = 60 * 24 * 60 * 60;
/**
 * Days a stopped worker missed are caught up when the last run was at most
 * this long ago (a long weekend); after a longer gap (the feature switched
 * off for weeks) only today is sent, never a pile of old summaries.
 */
export const MAX_CATCH_UP_MS = 4 * 24 * 60 * 60 * 1000;
/** A summary job id stays taken this long, after it was sent and removed. */
export const SUMMARY_DEDUPE_MS = 3 * 24 * 60 * 60 * 1000;
/** Summaries wait behind other bulk mail (invitations, notices). */
export const SUMMARY_PRIORITY = 10;
/** Opted-in people looked up per query. */
const USER_CHUNK = 500;
/** Fills replayed per person at most (newest kept): far beyond real use. */
const HISTORY_CAP = 50_000;

const FILL_SELECT = {
  id: true,
  side: true,
  quantity: true,
  fillPriceP: true,
  feesP: true,
  filledAt: true,
  createdAt: true,
  symbol: true,
  symboltoken: true,
  exchange: true,
  product: true,
  type: true,
  origin: true,
} satisfies Prisma.OrderSelect;

type FillRow = Prisma.OrderGetPayload<{ select: typeof FILL_SELECT }>;

export interface DayResult {
  date: string;
  window: { start: string; end: string };
  /** People with the summary on, by email, in the app or both. */
  optedIn: number;
  /** Of them, the people who traded in the window. */
  traded: number;
  /** Emails queued (the same as email.queued). */
  queued: number;
  /** People whose summary failed on at least one channel. */
  failed: number;
  /** Email: people with it on, emails queued (a re-run queues the same job
   *  id, which BullMQ sends once), failures. */
  email: { optedIn: number; queued: number; failed: number };
  /** In the app: people with it on, inbox items created, ones a re-run
   *  found already there (nothing sent again), failures. */
  inApp: { optedIn: number; created: number; existing: number; failed: number };
}

/** One person the day's summary may go to, and by which channels. */
interface Recipient {
  id: string;
  /** Set when the email channel is on (and they have an address). */
  email: string | null;
  name: string | null;
  inApp: boolean;
}

export interface RunResult {
  skipped?: 'disabled' | 'no-session';
  days: DayResult[];
  deferred: string[];
}

/**
 * The daily trade summary: one per person per trading day, after the market
 * closes, covering every fill since the previous summary. Opt-in, off by
 * default, by two channels a person turns on in the app's Settings:
 *
 *   email   (`User.tradeEmailsOptIn`) every fill, the P&L of each position
 *           closed (+ or −), the charges, the day's net and the positions
 *           still open; queued on the bulk lane with the job id
 *           `trade-summary:<userId>:<date>`, kept for three days, so a
 *           re-run never sends a second one;
 *   in app  (`User.tradeSummaryInApp`) an inbox notification ("Your trades
 *           on Tue 1 Dec", "+₹870 net · 5 trades · ₹40.25 charges") with the
 *           window's central P&L (PnlService.window, the numbers
 *           `GET /portfolio/pnl?start&end` gives) in its data, and a push to
 *           their phones as every notification has; stored under the key
 *           `trade-summary:<userId>:<date>`, so a re-run adds no second one.
 *           A summary for an earlier day (the worker was down at its cut)
 *           goes to the inbox without a push.
 *
 * Nobody who didn't trade gets one. Runs in the worker
 * (trade-summary.processor.ts) at 16:00 IST every day; on a day without an
 * equity or F&O session it does nothing. A special session that ends after
 * 15:40 (Muhurat trading) moves that day's run to 20 minutes after it ends.
 */
@Injectable()
export class TradeSummaryService {
  private readonly logger = new Logger(TradeSummaryService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly mail: MailService,
    private readonly holidays: HolidaysService,
    private readonly redis: RedisService,
    private readonly config: ConfigService<AppConfig, true>,
    @InjectQueue(QUEUES.tradeSummary) private readonly queue: Queue,
    // The in-app channel. Optional only so older constructions keep
    // working (without them the run is email only); the worker provides
    // both.
    @Optional() private readonly pnl?: PnlService,
    @Optional()
    @Inject(SUMMARY_NOTIFIER)
    private readonly notifications?: SummaryNotifier,
  ) {}

  /** The in-app channel can be delivered (the worker always can). */
  private get inAppReady(): boolean {
    return !!this.pnl && !!this.notifications;
  }

  get enabled(): boolean {
    return this.config.get('mail', { infer: true }).tradeSummaryEnabled;
  }

  /**
   * The 16:00 IST run: today's summaries (if today has a session) and any a
   * stopped worker missed since the last run. A day whose cut is still ahead
   * (a late special session) gets its own delayed run.
   */
  async runDue(now = new Date()): Promise<RunResult> {
    if (!this.enabled) return { skipped: 'disabled', days: [], deferred: [] };
    if (!this.inAppReady) {
      // Never skip a channel quietly: people who turned "In app" on would
      // otherwise just stop getting summaries.
      this.logger.warn(
        'In-app trade summaries are unavailable in this process (no P&L service or notifier): sending by email only',
      );
    }
    const cal = this.holidays.calendar();
    const last = await this.lastDay();
    const today = istDate(now);
    const recent =
      last !== null &&
      now.getTime() - summaryCutoff(cal, last) <= MAX_CATCH_UP_MS;
    const days = summaryDaysBetween(
      cal,
      recent || (last !== null && last >= today) ? last : null,
      today,
    );
    if (days.length === 0) {
      this.logger.log(
        last && last >= today
          ? `Trade summary ${today} already queued`
          : `No trade summary today (${today}): no equity or F&O session`,
      );
      return { skipped: 'no-session', days: [], deferred: [] };
    }
    const result: RunResult = { days: [], deferred: [] };
    for (const day of days) {
      const cut = summaryCutoff(cal, day);
      if (cut > now.getTime()) {
        await this.defer(day, cut, now);
        result.deferred.push(day);
        continue;
      }
      result.days.push(await this.runFor(day, cal, now));
      await this.markDone(day);
    }
    return result;
  }

  /** A delayed run for one day (a special session that ends late). */
  async runDeferred(day: string, now = new Date()): Promise<RunResult> {
    if (!this.enabled) return { skipped: 'disabled', days: [], deferred: [] };
    const cal = this.holidays.calendar();
    const cut = summaryCutoff(cal, day);
    if (cut > now.getTime()) {
      // The session was moved later meanwhile.
      await this.defer(day, cut, now);
      return { days: [], deferred: [day] };
    }
    const done = await this.runFor(day, cal, now);
    await this.markDone(day);
    return { days: [done], deferred: [] };
  }

  /**
   * Sends the summaries for one day, by each person's channels. Each
   * channel of each person is tried on its own: a summary that failed
   * because Redis or the database was unreachable makes the run throw at the
   * end, so BullMQ retries it (emails already queued are dropped by their
   * job ids, inbox items already made by their keys); one that failed for
   * any other reason is logged and skipped, so one person's data can never
   * hold up anyone else's summary (or their other channel), today or later.
   * `now` decides the push: only a summary for today's date pushes.
   */
  async runFor(
    day: string,
    cal: MarketCalendar,
    now = new Date(),
  ): Promise<DayResult> {
    const window = summaryWindow(cal, day);
    const people = await this.recipients();
    const result: DayResult = {
      date: day,
      window: {
        start: new Date(window.start).toISOString(),
        end: new Date(window.end).toISOString(),
      },
      optedIn: people.length,
      traded: 0,
      queued: 0,
      failed: 0,
      email: {
        optedIn: people.filter((p) => p.email !== null).length,
        queued: 0,
        failed: 0,
      },
      inApp: {
        optedIn: people.filter((p) => p.inApp).length,
        created: 0,
        existing: 0,
        failed: 0,
      },
    };
    // A late summary (an earlier day, caught up) goes to the inbox quietly.
    const push = day === istDate(now);
    let transient = 0;
    let lastError = '';
    const failedOn = (channel: string, userId: string, err: unknown) => {
      if (isTransient(err)) transient++;
      lastError = (err as Error).message;
      this.logger.warn(
        `Trade summary ${day} ${channel} for ${userId} failed: ${lastError}`,
      );
    };
    for (let i = 0; i < people.length; i += USER_CHUNK) {
      const chunk = people.slice(i, i + USER_CHUNK);
      const tradedIds = await this.tradedIn(
        chunk.map((u) => u.id),
        window,
      );
      for (const person of chunk) {
        if (!tradedIds.has(person.id)) continue;
        result.traded++;
        let failed = false;
        let emailed = '-';
        let notified = '-';
        if (person.email !== null) {
          try {
            const queued = await this.sendOne(
              person.id,
              person.email,
              person.name,
              window,
            );
            emailed = queued ? 'queued' : 'nothing to send';
            if (queued) {
              result.queued++;
              result.email.queued++;
            }
          } catch (err) {
            failed = true;
            emailed = 'failed';
            result.email.failed++;
            failedOn('email', person.id, err);
          }
        }
        if (person.inApp) {
          try {
            notified = await this.notifyOne(person.id, window, push);
            if (notified === 'created') result.inApp.created++;
            if (notified === 'existing') result.inApp.existing++;
          } catch (err) {
            failed = true;
            notified = 'failed';
            result.inApp.failed++;
            failedOn('in-app', person.id, err);
          }
        }
        if (failed) result.failed++;
        this.logger.debug(
          `Trade summary ${day} for ${person.id}: email ${emailed}, in app ${notified}`,
        );
      }
    }
    const { email, inApp } = result;
    this.logger.log(
      `Trade summary ${day}: ${result.traded} of ${result.optedIn} people traded; ` +
        `email ${email.queued} queued, ${email.failed} failed (${email.optedIn} on); ` +
        `in app ${inApp.created} created${push ? '' : ' without a push'}, ${inApp.existing} already there, ${inApp.failed} failed (${inApp.optedIn} on); ` +
        `trades from ${result.window.start} to ${result.window.end}`,
    );
    if (transient > 0) {
      throw new Error(
        `${transient} trade summaries for ${day} couldn't be sent (${lastError}); retrying the run`,
      );
    }
    return result;
  }

  /**
   * Everyone with a channel on, by id: the email channel's people (an
   * address needed), then the in-app channel's (when it can be delivered).
   */
  private async recipients(): Promise<Recipient[]> {
    const byId = new Map<string, Recipient>();
    const emailUsers = await this.prisma.user.findMany({
      where: {
        tradeEmailsOptIn: true,
        status: UserStatus.ACTIVE,
        emailAlias: { not: null },
      },
      select: { id: true, emailAlias: true, displayName: true },
      orderBy: { id: 'asc' },
    });
    for (const u of emailUsers) {
      if (!u.emailAlias) continue;
      byId.set(u.id, {
        id: u.id,
        email: u.emailAlias,
        name: u.displayName,
        inApp: false,
      });
    }
    if (this.inAppReady) {
      const inAppUsers = await this.prisma.user.findMany({
        where: { tradeSummaryInApp: true, status: UserStatus.ACTIVE },
        select: { id: true },
        orderBy: { id: 'asc' },
      });
      for (const u of inAppUsers) {
        const known = byId.get(u.id);
        if (known) known.inApp = true;
        else byId.set(u.id, { id: u.id, email: null, name: null, inApp: true });
      }
    }
    return [...byId.values()].sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    );
  }

  /**
   * One person's in-app summary: the window's central P&L in an inbox
   * notification (and a push unless `push` is false), once per person and
   * day. 'existing' when a re-run finds it already made (nothing is sent),
   * 'none' when they had no fill after all.
   */
  private async notifyOne(
    userId: string,
    window: SummaryWindow,
    push: boolean,
  ): Promise<'created' | 'existing' | 'none'> {
    const report = await this.pnl!.window(userId, {
      start: new Date(window.start),
      end: new Date(window.end),
    });
    if (report.fills === 0) return 'none';
    const note = inAppSummary(window, report);
    const created = await this.notifications!.createOnce(
      userId,
      summaryJobId(userId, window.date),
      {
        kind: TRADE_SUMMARY_KIND,
        title: note.title,
        body: note.body,
        data: { ...note.data },
        push,
      },
    );
    return created ? 'created' : 'existing';
  }

  /** One person's summary for a window; null when they didn't trade in it. */
  async build(
    userId: string,
    window: SummaryWindow,
  ): Promise<TradeSummary | null> {
    const rows = await this.prisma.order.findMany({
      where: {
        userId,
        status: OrderStatus.FILLED,
        filledAt: { gte: new Date(window.start), lt: new Date(window.end) },
      },
      orderBy: [{ filledAt: 'asc' }, { createdAt: 'asc' }],
      select: FILL_SELECT,
    });
    const trades = rows.map(toFill).filter((f): f is Fill => f !== null);
    if (trades.length === 0) return null;

    // Every earlier fill of the positions traded in the window: the average
    // price a position closed at depends on all of them.
    const keys = new Map<string, Fill>();
    for (const f of trades) keys.set(positionKey(f), f);
    const historyRows = await this.prisma.order.findMany({
      where: {
        userId,
        status: OrderStatus.FILLED,
        filledAt: { lt: new Date(window.end) },
        OR: [...keys.values()].map((k) => ({
          exchange: k.exchange,
          symboltoken: k.symboltoken,
          product: k.product as FillRow['product'],
        })),
      },
      orderBy: [{ filledAt: 'desc' }, { createdAt: 'desc' }],
      select: FILL_SELECT,
      take: HISTORY_CAP,
    });
    if (historyRows.length >= HISTORY_CAP) {
      this.logger.warn(
        `Trade summary for ${userId}: over ${HISTORY_CAP} fills, average prices from the newest only`,
      );
    }
    const history = historyRows
      .reverse()
      .map(toFill)
      .filter((f): f is Fill => f !== null);
    const adjustments =
      (await this.pnl?.adjustments(userId, [...keys.values()])) ?? [];
    const closes = closesInWindow(history, window, adjustments);

    const openWhere = { userId, quantity: { not: 0 } };
    const [openRows, openCount] = await Promise.all([
      this.prisma.position.findMany({
        where: openWhere,
        orderBy: [{ symbol: 'asc' }],
        take: MAX_OPEN_ROWS,
        select: {
          symbol: true,
          exchange: true,
          product: true,
          quantity: true,
          avgPriceP: true,
        },
      }),
      this.prisma.position.count({ where: openWhere }),
    ]);
    return summarize(window, trades, closes, {
      rows: openRows,
      count: openCount,
    });
  }

  /** Builds, renders and queues one summary; false when there was nothing. */
  private async sendOne(
    userId: string,
    to: string,
    name: string | null,
    window: SummaryWindow,
  ): Promise<boolean> {
    const summary = await this.build(userId, window);
    if (!summary) return false;
    const message = renderTradeSummary(this.mail, { to, name }, summary);
    const id = summaryJobId(userId, window.date);
    await this.mail.enqueue('bulk', message, {
      kind: 'trade-summary',
      jobId: id,
      dedupe: { id, ttlMs: SUMMARY_DEDUPE_MS },
      priority: SUMMARY_PRIORITY,
      // The run retries on its own; a direct send could go out twice.
      directFallback: false,
    });
    return true;
  }

  /** Which of these people have a fill in the window. */
  private async tradedIn(
    userIds: string[],
    window: SummaryWindow,
  ): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.prisma.order.groupBy({
      by: ['userId'],
      where: {
        userId: { in: userIds },
        status: OrderStatus.FILLED,
        filledAt: { gte: new Date(window.start), lt: new Date(window.end) },
      },
    });
    return new Set(rows.map((r) => r.userId));
  }

  private async defer(day: string, cut: number, now: Date): Promise<void> {
    await this.queue.add(
      TRADE_SUMMARY_RUN_JOB,
      { date: day },
      {
        jobId: `trade-summary-run-${day}-${cut}`,
        delay: Math.max(0, cut - now.getTime()),
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: 30,
        removeOnFail: 60,
      },
    );
    this.logger.log(
      `Trade summary ${day} waits for the session to end: runs at ${new Date(cut).toISOString()}`,
    );
  }

  private async lastDay(): Promise<string | null> {
    try {
      return await this.redis.client.get(LAST_DAY_KEY);
    } catch {
      return null;
    }
  }

  private async markDone(day: string): Promise<void> {
    const last = await this.lastDay();
    if (last && last >= day) return;
    await this.redis.client
      .set(LAST_DAY_KEY, day, 'EX', LAST_DAY_TTL_SECONDS)
      .catch((err: Error) =>
        this.logger.warn(
          `Couldn't record the trade summary day: ${err.message}`,
        ),
      );
  }
}

/** Prisma's "can't reach / lost / timed out" errors. */
const PRISMA_TRANSIENT = new Set(['P1001', 'P1002', 'P1008', 'P1017', 'P2024']);

/**
 * The same, as Prisma 7's pg driver adapter reports some of them: a raw query
 * that can't reach the database fails as P2010 with this text, and a full
 * connection pool fails with pg's own message (no Prisma code).
 */
const DB_UNREACHABLE =
  /Can't reach database server|timeout exceeded when trying to connect|Connection terminated/i;

/** Redis or the database was unreachable: worth retrying the whole run. */
export function isTransient(err: unknown): boolean {
  if (isConnectionError(err)) return true;
  if (DB_UNREACHABLE.test((err as Error | null)?.message ?? '')) return true;
  const e = err as { code?: string; name?: string } | null;
  return (
    !!e &&
    (PRISMA_TRANSIENT.has(e.code ?? '') ||
      e.name === 'PrismaClientInitializationError' ||
      e.name === 'PrismaClientRustPanicError')
  );
}

function toFill(r: FillRow): Fill | null {
  if (r.fillPriceP === null || r.filledAt === null) return null;
  return {
    id: r.id,
    side: r.side,
    quantity: r.quantity,
    fillPriceP: r.fillPriceP,
    feesP: r.feesP,
    filledAt: r.filledAt,
    symbol: r.symbol,
    symboltoken: r.symboltoken,
    exchange: r.exchange,
    product: r.product,
    type: r.type,
    origin: r.origin,
  };
}
