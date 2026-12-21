import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  AlertStatus,
  CorporateAction,
  CorporateActionKind,
  CorporateActionStatus,
  OrderStatus,
  PriceAlert,
  Prisma,
} from '@prisma/client';
import {
  addDays,
  hhmm,
  istDate,
  istInstant,
  istMinutes,
} from '../common/market-calendar';
import type { Exchange } from '../common/exchange';
import { rupeesToPaise } from '../common/money';
import { HolidaysService } from '../market/holidays.service';
import { ScripMasterService } from '../market/scrip-master.service';
import type { Instrument } from '../market/scrip-master.types';
import { AlertWatcherService } from '../notifications/alert-watcher.service';
import { NotificationsService } from '../notifications/notifications.service';
import {
  errorLine,
  LimitWatcherService,
} from '../orders/limit-watcher.service';
import { PrismaService } from '../prisma/prisma.service';
import { inBackgroundJob } from '../smartapi/smartapi.rate-limiter';
import { SmartApiService } from '../smartapi/smartapi.service';
import { CorporateActionHolds, HoldFor } from './corporate-action-holds';
import {
  Book,
  BookResult,
  CorporateActionsApplier,
  exYmd,
  ratioOf,
} from './corporate-actions.applier';
import { onTickP, priceAfterP } from './corporate-actions.math';
import { fetchNseCorporateActions } from './corporate-actions.nse';
import {
  describeAction,
  MAX_DIVIDEND_P,
  MAX_RATIO,
  ParsedCorporateAction,
  parseCorporateActions,
  reduced,
  skippedRows,
} from './corporate-actions.parse';
import {
  actionNotice,
  actionTitle,
  holdMessage,
} from './corporate-actions.text';
import { PastSplit, PriceBasis, SplitBasis } from './price-basis';

/**
 * Splits and bonuses are applied just after midnight on the ex-date, so
 * holdings and prices (PriceBasis) change over together while nothing
 * trades; dividends are paid in the morning, and holders are told then.
 */
export const SPLIT_FROM_MIN = 5;
export const MORNING_FROM_MIN = 8 * 60 + 30;
/** A regular day's open, for a day the calendar has none. */
const REGULAR_OPEN_MIN = 9 * 60 + 15;
/** A split without its last price isn't applied until this near the open. */
const PRICE_WAIT_MS = 45 * 60_000;
/** The last price is taken this long after the close (no trades since). */
const PRICE_SETTLED_MS = 150 * 60_000;
/**
 * Orders on a split stock stop waiting this long after the open even if it
 * could not be applied (the error is on the admin page), so one bad action
 * can't stop trading in a stock all day.
 */
export const RELEASE_AFTER_OPEN_MIN = 15;
/** NSE's list is read for this many days back (late actions) and ahead. */
export const LOOK_BACK_DAYS = 30;
export const LOOK_AHEAD_DAYS = 90;
/** A stock that hasn't traded since its split can answer its old price. */
export const BASIS_DAYS = 10;
/**
 * A BSE share of the same name priced this far from NSE's is taken to be
 * another company's, and left alone.
 */
const SAME_COMPANY_GAP = 0.1;
export const TICK_MS = 60_000;
export const SYNC_EVERY_MS = 4 * 60 * 60_000;
export const SYNC_RETRY_MS = 15 * 60_000;
const FIRST_SYNC_MS = 20_000;
/** The splits behind the charts are read again this often. */
const PAST_EVERY_MS = 60 * 60_000;
/** Holdings applied at once. */
const BOOKS_AT_ONCE = 4;
/** Messages sent at once. */
const NOTICES_AT_ONCE = 4;
const ERROR_LOG_EVERY_MS = 5 * 60_000;

/** An IST date as the date columns store it: UTC midnight. */
export const dateOf = (ymd: string): Date => new Date(`${ymd}T00:00:00Z`);

/** What an action's run did, kept on the row (CorporateAction.result). */
export interface ActionResult {
  holdings: number;
  ordersChanged: number;
  ordersCancelled: number;
  cashP: string;
  /** Holdings whose trades didn't add up: left alone, for an admin. */
  mismatch: string[];
  /** Open F&O positions on it: those aren't adjusted. */
  fnoOpen?: number;
  failed?: number;
  error?: string;
}

/** The last download of NSE's list, for the admin page. */
export interface SyncReport {
  at: Date;
  ok: boolean;
  error?: string;
  rows: number;
  added: number;
  changed: number;
  /** Rights issues, buybacks and the like: not applied. */
  notApplied: Array<{ symbol: string; exDate: string; subject: string }>;
}

/** The stored actions a round looks at. */
interface Current {
  rows: CorporateAction[];
  listed: (a: CorporateAction) => boolean;
}

const isSplit = (a: { kind: CorporateActionKind }): boolean =>
  a.kind !== CorporateActionKind.DIVIDEND;

/**
 * Splits, bonuses and dividends (owner, 18 Dec 2026). NSE's list is read
 * every few hours. On an action's ex-date, before the market opens, every
 * holding of the company (NSE and BSE), its pending orders and its price
 * alerts are adjusted (corporate-actions.applier.ts), and the holders are
 * told in their inbox. Until the stock trades at its new price, orders and
 * alerts on it wait (corporate-action-holds.ts) and the broker's old price
 * is shown in the new shares (price-basis.ts). An action found late (the
 * server was down, or it was listed after its ex-date) is applied as soon as
 * it is seen, on the shares held when its ex-date began.
 *
 * Runs in the API, where the watchers are, one round a minute.
 */
@Injectable()
export class CorporateActionsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(CorporateActionsService.name);
  private timer: NodeJS.Timeout | null = null;
  private syncTimer: NodeJS.Timeout | null = null;
  private ticking = false;
  private syncing: Promise<SyncReport> | null = null;
  private lastSync: SyncReport | null = null;
  private lastErrorAt = 0;
  private pastAt = 0;
  private stopped = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly scripMaster: ScripMasterService,
    private readonly holidays: HolidaysService,
    private readonly smartapi: SmartApiService,
    private readonly applier: CorporateActionsApplier,
    private readonly orderWatcher: LimitWatcherService,
    private readonly alertWatcher: AlertWatcherService,
    private readonly holds: CorporateActionHolds,
    private readonly basis: PriceBasis,
    private readonly notifications: NotificationsService,
  ) {}

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
    this.scheduleSync(FIRST_SYNC_MS);
    void this.tick();
  }

  onModuleDestroy(): void {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    if (this.syncTimer) clearTimeout(this.syncTimer);
  }

  private scheduleSync(inMs: number): void {
    if (this.stopped) return;
    if (this.syncTimer) clearTimeout(this.syncTimer);
    this.syncTimer = setTimeout(() => void this.syncAndApply(), inMs);
    this.syncTimer.unref?.();
  }

  /** A timed download, then a round. Never rejects. */
  private async syncAndApply(): Promise<void> {
    const { ok } = await this.sync();
    this.scheduleSync(ok ? SYNC_EVERY_MS : SYNC_RETRY_MS);
    await this.tick();
  }

  // ─── Rounds ───────────────────────────────────────────────────────────

  /** One round: last prices, who waits, what is due. Never rejects. */
  async tick(now = Date.now()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      let current = await this.current(now);
      await this.takePrices(current, now);
      this.publish(current, now);
      let applied = false;
      // After a start, NSE's list is read first (or tried): an action it has
      // moved or called off since must not be applied.
      if (this.lastSync) {
        for (const a of current.rows) {
          if (!this.isDue(a, current, now)) continue;
          await this.applyAction(a, now);
          applied = true;
        }
        if (applied) {
          current = await this.current(now);
          this.publish(current, now);
        }
      }
      if (applied || now - this.pastAt >= PAST_EVERY_MS) {
        await this.publishPast(now);
      }
      await this.tellDue(now);
    } catch (err) {
      if (now - this.lastErrorAt >= ERROR_LOG_EVERY_MS) {
        this.lastErrorAt = now;
        this.logger.error(`Corporate actions round failed: ${errorLine(err)}`);
      }
    } finally {
      this.ticking = false;
    }
  }

  /**
   * Unapplied actions up to the next trading day, and the splits applied
   * lately. A dividend is for the shares held before a split of the same
   * day, so it comes first.
   */
  private async current(now: number): Promise<Current> {
    const today = istDate(now);
    const next = this.holidays.calendar().nextWindow(now, 'EQ');
    const ahead = next ? istDate(next.start) : today;
    const [rows, newest] = await Promise.all([
      this.prisma.corporateAction.findMany({
        where: {
          OR: [
            {
              status: CorporateActionStatus.SCHEDULED,
              exDate: { lte: dateOf(ahead > today ? ahead : today) },
            },
            {
              status: CorporateActionStatus.APPLIED,
              kind: { not: CorporateActionKind.DIVIDEND },
              exDate: { gte: dateOf(addDays(today, -BASIS_DAYS)) },
            },
          ],
        },
        orderBy: [{ exDate: 'asc' }, { kind: 'asc' }, { createdAt: 'asc' }],
      }),
      this.newestSeen(),
    ]);
    return { rows, listed: (a) => isListed(a, newest) };
  }

  /** The download most rows were last seen in: NSE's current list. */
  private async newestSeen(): Promise<Date | null> {
    const { _max } = await this.prisma.corporateAction.aggregate({
      where: { source: 'nse' },
      _max: { lastSeenAt: true },
    });
    return _max.lastSeenAt;
  }

  private isDue(a: CorporateAction, current: Current, now: number): boolean {
    if (a.status !== CorporateActionStatus.SCHEDULED) return false;
    if (!current.listed(a)) return false;
    const ymd = exYmd(a);
    const today = istDate(now);
    if (ymd !== today) return ymd < today;
    if (!isSplit(a)) return istMinutes(now) >= MORNING_FROM_MIN;
    if (istMinutes(now) < SPLIT_FROM_MIN) return false;
    return pricesOf(a).size > 0 || now >= this.openAt(ymd) - PRICE_WAIT_MS;
  }

  /** When the equity market opens on an IST date (ms). */
  private openAt(ymd: string): number {
    const window = this.holidays.calendar().plan(ymd, 'EQ').windows[0];
    return istInstant(ymd, window?.open ?? REGULAR_OPEN_MIN);
  }

  /** The company's share listings. BSE's of another company are left out. */
  private listingsOf(a: CorporateAction): Instrument[] {
    if (!this.scripMaster.isReady()) return [];
    const nse = this.scripMaster.sharesOf('NSE', a.symbol);
    const bse = this.scripMaster.sharesOf('BSE', a.symbol);
    const prices = pricesOf(a);
    const of = (i: Instrument) => prices.get(`${i.exchange}:${i.token}`);
    const onNse = nse.map(of).find((p) => p !== undefined);
    return [
      ...nse,
      ...bse.filter((i) => {
        const p = of(i);
        return (
          p === undefined ||
          onNse === undefined ||
          Math.abs(p / onNse - 1) <= SAME_COMPANY_GAP
        );
      }),
    ];
  }

  /**
   * The last price of the shares before they split: taken once, when their
   * last day in the old shares is over (the evening before, usually) and
   * before the open.
   */
  private async takePrices(current: Current, now: number): Promise<void> {
    const calendar = this.holidays.calendar();
    if (calendar.currentWindow(now, 'EQ')) return;
    if (now - calendar.lastClose(now, 'EQ') < PRICE_SETTLED_MS) return;
    const next = calendar.nextWindow(now, 'EQ');
    for (const a of current.rows) {
      if (!isSplit(a) || a.status !== CorporateActionStatus.SCHEDULED) continue;
      if (a.pricesBefore !== null || !current.listed(a)) continue;
      const open = this.openAt(exYmd(a));
      if (now >= open) continue; // too late: it trades at the new price
      if (next && next.start < open) continue; // a day in the old shares to go
      const tokens: Record<string, string[]> = {};
      for (const i of this.listingsOf(a)) {
        (tokens[i.exchange] ??= []).push(i.token);
      }
      if (Object.keys(tokens).length === 0) continue;
      try {
        const rows = await inBackgroundJob(() =>
          this.smartapi.getMultiQuote(tokens, 'LTP', false),
        );
        const prices: Record<string, string> = {};
        for (const q of rows) {
          if (q.ltp > 0) {
            prices[`${q.exchange}:${q.symbolToken}`] = q.ltp.toFixed(2);
          }
        }
        if (Object.keys(prices).length === 0) continue;
        await this.prisma.corporateAction.update({
          where: { id: a.id },
          data: { pricesBefore: prices },
        });
        a.pricesBefore = prices;
      } catch (err) {
        this.logger.warn(
          `No last price for ${a.symbol} yet (it splits on ${exYmd(a)}): ${errorLine(err)}`,
        );
      }
    }
  }

  /** Tells the order engine, the alerts and the price feed (in memory). */
  private publish(current: Current, now: number): void {
    const today = istDate(now);
    const openAt = this.openAt(today);
    const openText = timeText(istMinutes(openAt));
    const holds: HoldFor[] = [];
    const basis = new Map<string, SplitBasis & { exDate: string }>();
    for (const a of current.rows) {
      if (!isSplit(a)) continue;
      const exDate = exYmd(a);
      const applied = a.status === CorporateActionStatus.APPLIED;
      const listings = this.listingsOf(a).map(
        (i) => `${i.exchange}:${i.token}`,
      );
      if (exDate === today) {
        const waiting = applied
          ? now < openAt
          : current.listed(a) && now < openAt + RELEASE_AFTER_OPEN_MIN * 60_000;
        if (waiting) {
          holds.push({
            symbol: a.symbol,
            listings,
            message: holdMessage(a, openText),
          });
        }
      }
      if (!applied) continue;
      const r = ratioOf(a);
      const prices = pricesOf(a);
      for (const listing of listings) {
        const before = prices.get(listing);
        if (before === undefined) continue;
        // A split and a bonus on one day: both from the same old price.
        const same = basis.get(listing);
        const factor =
          (r.den / r.num) * (same?.exDate === exDate ? same.factor : 1);
        basis.set(listing, {
          listing,
          before,
          factor,
          today: exDate === today,
          exDate,
        });
      }
    }
    this.holds.replace(holds);
    this.basis.replace([...basis.values()]);
  }

  /** Every split and bonus applied, for the charts (in memory). */
  private async publishPast(now: number): Promise<void> {
    if (!this.scripMaster.isReady()) return;
    const rows = await this.prisma.corporateAction.findMany({
      where: {
        status: CorporateActionStatus.APPLIED,
        kind: { not: CorporateActionKind.DIVIDEND },
      },
      orderBy: { exDate: 'asc' },
    });
    const past = new Map<string, PastSplit>();
    for (const a of rows) {
      const exDate = exYmd(a);
      const r = ratioOf(a);
      const prices = pricesOf(a);
      for (const i of this.listingsOf(a)) {
        const listing = `${i.exchange}:${i.token}`;
        const key = `${listing}|${exDate}`;
        // A split and a bonus on one day are one step for the chart.
        const same = past.get(key);
        past.set(key, {
          listing,
          exDate,
          factor: (r.den / r.num) * (same?.factor ?? 1),
          before: prices.get(listing) ?? same?.before,
        });
      }
    }
    this.basis.replacePast([...past.values()]);
    this.pastAt = now;
  }

  // ─── Applying ─────────────────────────────────────────────────────────

  /**
   * Applies one action to every holding and pending order on the company.
   * Books already done by an earlier, interrupted run are skipped (one entry
   * each), so a failed round is simply run again.
   */
  private async applyAction(a: CorporateAction, now: number): Promise<void> {
    const ymd = exYmd(a);
    const afterOpen = now >= this.openAt(ymd);
    const late = ymd < istDate(now);
    const exchanges = new Set(
      this.listingsOf(a).map((i) => i.exchange as string),
    );
    // Without the scrip master, or with the shares delisted since: by name.
    if (exchanges.size === 0) ['NSE', 'BSE'].forEach((e) => exchanges.add(e));
    const books = await this.booksOf(a, [...exchanges], afterOpen);
    const prices = pricesOf(a);
    const anyPrice = [...prices.values()][0];
    const mismatch: string[] = [];
    let failed = 0;
    let error: string | undefined;
    for (let i = 0; i < books.length; i += BOOKS_AT_ONCE) {
      const part = await Promise.allSettled(
        books.slice(i, i + BOOKS_AT_ONCE).map((book) => {
          const last =
            prices.get(`${book.exchange}:${book.symboltoken}`) ?? anyPrice;
          return this.applier.apply(a, book, {
            afterOpen,
            lastPriceP: last === undefined ? null : rupeesToPaise(last),
          });
        }),
      );
      for (const r of part) {
        if (r.status === 'rejected') {
          failed++;
          error = errorLine(r.reason);
          continue;
        }
        this.follow(r.value);
        if (r.value.outcome === 'mismatch') {
          mismatch.push(`${r.value.book.userId} ${r.value.book.product}`);
        }
      }
    }
    if (isSplit(a) && a.alertsChanged === null) {
      try {
        await this.changeAlerts(a, [...exchanges], afterOpen);
      } catch (err) {
        failed++;
        error = errorLine(err);
      }
    }
    const [done, fnoOpen] = await Promise.all([
      this.prisma.corporateActionEntry.aggregate({
        where: { actionId: a.id },
        _count: { _all: true },
        _sum: { cashP: true, ordersChanged: true, ordersCancelled: true },
      }),
      isSplit(a)
        ? this.prisma.position.count({
            where: {
              exchange: { in: ['NFO', 'BFO'] },
              symbol: a.symbol,
              quantity: { not: 0 },
            },
          })
        : 0,
    ]);
    const result: ActionResult = {
      holdings: done._count._all,
      ordersChanged: done._sum.ordersChanged ?? 0,
      ordersCancelled: done._sum.ordersCancelled ?? 0,
      cashP: String(done._sum.cashP ?? 0n),
      mismatch: mismatch.slice(0, 20),
      ...(fnoOpen > 0 ? { fnoOpen } : {}),
      ...(failed > 0 ? { failed, error } : {}),
    };
    await this.prisma.corporateAction.update({
      where: { id: a.id },
      data: {
        result: result as unknown as Prisma.InputJsonValue,
        ...(failed > 0
          ? {}
          : {
              status: CorporateActionStatus.APPLIED,
              appliedAt: new Date(now),
            }),
      },
    });
    if (failed > 0) {
      this.logger.error(
        `${actionTitle(a)} (ex-date ${ymd}): ${failed} of ${books.length} holding(s) failed, trying again in a minute: ${error}`,
      );
      return;
    }
    this.logger.log(
      `${actionTitle(a)} (ex-date ${ymd})${late ? ', found late,' : ''} applied: ${result.holdings} holding(s), ${result.ordersChanged} pending order(s) changed, ${result.ordersCancelled} cancelled, ₹${Number(done._sum.cashP ?? 0n) / 100} paid in virtual money${mismatch.length ? `, ${mismatch.length} left alone` : ''}`,
    );
  }

  /** Holdings of the company, and pending orders on it, one per book. */
  private async booksOf(
    a: CorporateAction,
    exchanges: string[],
    afterOpen: boolean,
  ): Promise<Book[]> {
    const on = { exchange: { in: exchanges }, symbol: a.symbol };
    const select = {
      userId: true,
      exchange: true,
      symboltoken: true,
      product: true,
    } as const;
    const [held, pending, traded] = await Promise.all([
      this.prisma.position.findMany({
        where: { ...on, quantity: { gt: 0 } },
        select,
      }),
      isSplit(a)
        ? this.prisma.order.findMany({
            where: { ...on, status: OrderStatus.PENDING },
            select,
          })
        : [],
      // Sold out since the ex-date began: still owed for what they held then.
      afterOpen
        ? this.prisma.order.findMany({
            where: {
              ...on,
              status: OrderStatus.FILLED,
              filledAt: { gte: new Date(istInstant(exYmd(a), 0)) },
            },
            select,
          })
        : [],
    ]);
    const books = new Map<string, Book>();
    for (const b of [...held, ...pending, ...traded]) {
      books.set(`${b.userId}|${b.exchange}|${b.symboltoken}|${b.product}`, b);
    }
    return [...books.values()];
  }

  /**
   * Puts the price alerts on a split stock at its new price, once: those set
   * before it, at the old price. Kept on the action's row in the same
   * transaction, so a second run leaves them alone.
   */
  private async changeAlerts(
    a: CorporateAction,
    exchanges: string[],
    afterOpen: boolean,
  ): Promise<void> {
    const r = ratioOf(a);
    const changed = await this.prisma.$transaction(
      async (tx): Promise<PriceAlert[]> => {
        const alerts = await tx.priceAlert.findMany({
          where: {
            status: AlertStatus.ACTIVE,
            exchange: { in: exchanges },
            symbol: a.symbol,
            ...(afterOpen
              ? { createdAt: { lt: new Date(istInstant(exYmd(a), 0)) } }
              : {}),
          },
        });
        const out: PriceAlert[] = [];
        for (const alert of alerts) {
          out.push(
            await tx.priceAlert.update({
              where: { id: alert.id },
              data: { priceP: onTickP(priceAfterP(alert.priceP, r)) },
            }),
          );
        }
        await tx.corporateAction.update({
          where: { id: a.id },
          data: { alertsChanged: out.length },
        });
        return out;
      },
      { timeout: 30_000, maxWait: 10_000 },
    );
    for (const alert of changed) {
      this.alertWatcher.untrack(alert.id);
      this.alertWatcher.track(alert);
    }
  }

  /** The limit watcher follows the orders at their new prices. */
  private follow(r: BookResult): void {
    for (const order of r.changed) {
      this.orderWatcher.untrack(order.id);
      this.orderWatcher.track(order);
    }
    for (const order of r.cancelled) this.orderWatcher.untrack(order.id);
  }

  // ─── Telling the holders ──────────────────────────────────────────────

  /** Applied actions whose holders haven't been told, from the morning on. */
  private async tellDue(now: number): Promise<void> {
    const today = istDate(now);
    const untold = await this.prisma.corporateAction.findMany({
      where: {
        status: CorporateActionStatus.APPLIED,
        toldAt: null,
        ...(istMinutes(now) >= MORNING_FROM_MIN
          ? {}
          : { exDate: { lt: dateOf(today) } }),
      },
      orderBy: { appliedAt: 'asc' },
      take: 50,
    });
    for (const a of untold) {
      const failed = await this.tellHolders(a, exYmd(a) < today);
      if (failed) continue; // the next round tries those again
      await this.prisma.corporateAction.update({
        where: { id: a.id },
        data: { toldAt: new Date(now) },
      });
    }
  }

  /**
   * Tells every holder, once each (the key stops a second message when this
   * runs again). Late news goes to the inbox only, without a push. Returns
   * how many couldn't be told.
   */
  private async tellHolders(
    a: CorporateAction,
    late: boolean,
  ): Promise<number> {
    const entries = await this.prisma.corporateActionEntry.findMany({
      where: { actionId: a.id },
    });
    let failed = 0;
    for (let i = 0; i < entries.length; i += NOTICES_AT_ONCE) {
      await Promise.all(
        entries.slice(i, i + NOTICES_AT_ONCE).map(async (e) => {
          const { title, body } = actionNotice(a, e);
          try {
            await this.notifications.createOnce(
              e.userId,
              `corporate-action:${a.id}:${e.userId}:${e.exchange}:${e.symboltoken}:${e.product}`,
              {
                kind: 'corporate-action',
                title,
                body,
                // Tapped, it opens the stock.
                data: {
                  symbol: a.symbol,
                  exchange: e.exchange,
                  symboltoken: e.symboltoken,
                  tradingsymbol:
                    this.scripMaster.getByToken(
                      e.exchange as Exchange,
                      e.symboltoken,
                    )?.symbol ?? a.symbol,
                },
                ...(late ? { push: false } : {}),
              },
            );
          } catch (err) {
            failed++;
            this.logger.warn(
              `Couldn't tell ${e.userId} about ${actionTitle(a)}: ${errorLine(err)}`,
            );
          }
        }),
      );
    }
    return failed;
  }

  // ─── NSE's list ───────────────────────────────────────────────────────

  /** Reads NSE's list and stores what is new or changed. Never rejects. */
  async sync(now = Date.now()): Promise<SyncReport> {
    if (this.syncing) return this.syncing;
    this.syncing = this.runSync(now).catch((err: unknown): SyncReport => {
      const error = errorLine(err);
      this.logger.warn(`NSE's corporate actions list wasn't read: ${error}`);
      return {
        at: new Date(now),
        ok: false,
        error,
        rows: 0,
        added: 0,
        changed: 0,
        notApplied: this.lastSync?.notApplied ?? [],
      };
    });
    try {
      return (this.lastSync = await this.syncing);
    } finally {
      this.syncing = null;
    }
  }

  private async runSync(now: number): Promise<SyncReport> {
    const today = istDate(now);
    const from = addDays(today, -LOOK_BACK_DAYS);
    const rows = await fetchNseCorporateActions(
      from,
      addDays(today, LOOK_AHEAD_DAYS),
    );
    if (rows.length === 0) throw new Error('the list was empty');
    const before = this.lastSync?.ok ? this.lastSync.rows : 0;
    if (before > 20 && rows.length < before / 2) {
      throw new Error(
        `only ${rows.length} rows, after ${before} last time: taken to be cut short`,
      );
    }
    const parsed = parseCorporateActions(rows).filter((p) => p.exDate >= from);
    const existing = new Map(
      (
        await this.prisma.corporateAction.findMany({
          where: { exDate: { gte: dateOf(from) } },
        })
      ).map((r) => [keyOf(r.symbol, r.kind, exYmd(r)), r]),
    );
    const seenAt = new Date(now);
    const seen: string[] = [];
    let added = 0;
    let changed = 0;
    for (const p of parsed) {
      const row = existing.get(keyOf(p.symbol, p.kind, p.exDate));
      if (!row) {
        try {
          await this.prisma.corporateAction.create({
            data: { ...detailsOf(p), source: 'nse', lastSeenAt: seenAt },
          });
          added++;
        } catch (err) {
          // Entered by an admin at the same moment: theirs stands.
          if (!isDuplicate(err)) throw err;
        }
        continue;
      }
      seen.push(row.id);
      if (!sameTerms(row, p)) {
        changed++;
        await this.termsChanged(row, p);
      }
    }
    if (seen.length > 0) {
      await this.prisma.corporateAction.updateMany({
        where: { id: { in: seen } },
        data: { lastSeenAt: seenAt },
      });
    }
    // Too old to apply: holdings and prices have moved on.
    await this.prisma.corporateAction.updateMany({
      where: {
        status: CorporateActionStatus.SCHEDULED,
        source: 'nse',
        exDate: { lt: dateOf(from) },
      },
      data: {
        status: CorporateActionStatus.SKIPPED,
        note: `Not applied within ${LOOK_BACK_DAYS} days of its ex-date`,
      },
    });
    this.logger.log(
      `NSE's corporate actions: ${rows.length} rows, ${parsed.length} dividends, splits and bonuses (${added} new, ${changed} changed)`,
    );
    return {
      at: seenAt,
      ok: true,
      rows: rows.length,
      added,
      changed,
      notApplied: skippedRows(rows).filter((r) => r.exDate >= today),
    };
  }

  /** NSE changed an action it already listed. */
  private async termsChanged(
    row: CorporateAction,
    p: ParsedCorporateAction,
  ): Promise<void> {
    if (
      row.status === CorporateActionStatus.SCHEDULED &&
      row.source === 'nse'
    ) {
      await this.prisma.corporateAction.update({
        where: { id: row.id },
        data: detailsOf(p),
      });
      return;
    }
    const note = `NSE now lists it as: ${describeAction(p)}`;
    if (row.note === note) return;
    this.logger.warn(
      `${p.symbol} on ${p.exDate}: ${note}, but the one here is ${describeAction(row)} (${row.status}); left as it is`,
    );
    await this.prisma.corporateAction.update({
      where: { id: row.id },
      data: { note },
    });
  }

  // ─── For the app ──────────────────────────────────────────────────────

  /** What is coming for a stock (and today), soonest first. */
  async upcoming(symbol: string, now = Date.now()) {
    const name = symbol
      .trim()
      .toUpperCase()
      .replace(/-[A-Z]{2}$/, '');
    if (!/^[A-Z0-9&_-]{1,40}$/.test(name)) return [];
    const [rows, newest] = await Promise.all([
      this.prisma.corporateAction.findMany({
        where: {
          symbol: name,
          exDate: { gte: dateOf(istDate(now)) },
          status: { not: CorporateActionStatus.SKIPPED },
        },
        orderBy: [{ exDate: 'asc' }, { kind: 'asc' }],
        take: 5,
      }),
      this.newestSeen(),
    ]);
    return rows
      .filter((a) => isListed(a, newest))
      .map((a) => ({
        id: a.id,
        kind: a.kind.toLowerCase(),
        exDate: exYmd(a),
        title: actionTitle(a),
        amount: a.amountP === null ? null : Number(a.amountP) / 100,
        sharesAfter: a.ratioNum,
        sharesBefore: a.ratioDen,
        applied: a.status === CorporateActionStatus.APPLIED,
      }));
  }

  // ─── For the admins ───────────────────────────────────────────────────

  async list(now = Date.now()) {
    const today = istDate(now);
    const [rows, newest] = await Promise.all([
      this.prisma.corporateAction.findMany({
        where: { exDate: { gte: dateOf(addDays(today, -LOOK_BACK_DAYS)) } },
        orderBy: [{ exDate: 'asc' }, { symbol: 'asc' }, { kind: 'asc' }],
        take: 3_000,
      }),
      this.newestSeen(),
    ]);
    return {
      today,
      rows: rows.map((a) => ({ action: a, listed: isListed(a, newest) })),
      sync: this.lastSync,
    };
  }

  /** Not applied, by an admin's choice. Only before it is applied. */
  async skip(
    id: string,
    note: string,
    admin: string,
  ): Promise<CorporateAction> {
    const { count } = await this.prisma.corporateAction.updateMany({
      where: { id, status: CorporateActionStatus.SCHEDULED },
      data: {
        status: CorporateActionStatus.SKIPPED,
        note: note.trim().slice(0, 500) || null,
        decidedBy: admin.slice(0, 160),
      },
    });
    const row = await this.find(id);
    if (count === 0) {
      throw new BadRequestException(
        row.status === CorporateActionStatus.APPLIED
          ? `${actionTitle(row)} was already applied.`
          : `${actionTitle(row)} was already skipped.`,
      );
    }
    void this.tick();
    return row;
  }

  /**
   * Back to being applied on its day (at once when that has passed): a
   * skipped one, or one NSE took off its list that should still go ahead.
   */
  async allow(id: string, admin: string): Promise<CorporateAction> {
    const { count } = await this.prisma.corporateAction.updateMany({
      where: { id, status: { not: CorporateActionStatus.APPLIED } },
      data: {
        status: CorporateActionStatus.SCHEDULED,
        source: 'admin',
        note: null,
        decidedBy: admin.slice(0, 160),
      },
    });
    const row = await this.find(id);
    if (count === 0) {
      throw new BadRequestException(`${actionTitle(row)} was already applied.`);
    }
    void this.tick();
    return row;
  }

  private async find(id: string): Promise<CorporateAction> {
    const row = await this.prisma.corporateAction.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('That corporate action is gone.');
    return row;
  }

  /** An action NSE doesn't list (a BSE-only company, a late circular). */
  async add(
    input: {
      symbol: string;
      kind: CorporateActionKind;
      exDate: string;
      /** DIVIDEND: rupees a share. */
      amount?: number;
      /** SPLIT: shares after and before. BONUS: new shares, and held for them. */
      first?: number;
      second?: number;
      note?: string;
    },
    admin: string,
    now = Date.now(),
  ): Promise<CorporateAction> {
    const symbol = input.symbol.trim().toUpperCase();
    const inst =
      this.scripMaster.sharesOf('NSE', symbol)[0] ??
      this.scripMaster.sharesOf('BSE', symbol)[0];
    if (!inst) {
      throw new BadRequestException(
        `There is no NSE or BSE share named “${symbol}”. Use its symbol, e.g. BOSCHLTD.`,
      );
    }
    const today = istDate(now);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.exDate)) {
      throw new BadRequestException('Give the ex-date.');
    }
    if (input.exDate < addDays(today, -LOOK_BACK_DAYS)) {
      throw new BadRequestException(
        `The ex-date can’t be more than ${LOOK_BACK_DAYS} days ago.`,
      );
    }
    const terms = termsFrom(input);
    try {
      const row = await this.prisma.corporateAction.create({
        data: {
          symbol: inst.name.toUpperCase(),
          series: (inst.symbol.split('-')[1] ?? inst.exchange).slice(0, 4),
          company: inst.name,
          kind: input.kind,
          exDate: dateOf(input.exDate),
          ...terms,
          subject: 'Entered by an admin',
          source: 'admin',
          note: input.note?.trim().slice(0, 500) || null,
          decidedBy: admin.slice(0, 160),
        },
      });
      void this.tick();
      return row;
    } catch (err) {
      if (isDuplicate(err)) {
        throw new BadRequestException(
          `${symbol} already has a ${input.kind.toLowerCase()} on ${input.exDate}.`,
        );
      }
      throw err;
    }
  }
}

type Terms = Pick<ParsedCorporateAction, 'amountP' | 'ratioNum' | 'ratioDen'>;

/** The terms an admin typed, checked. */
function termsFrom(input: {
  kind: CorporateActionKind;
  amount?: number;
  first?: number;
  second?: number;
}): Terms {
  if (input.kind === CorporateActionKind.DIVIDEND) {
    const amountP =
      input.amount !== undefined && input.amount > 0
        ? rupeesToPaise(input.amount)
        : 0n;
    if (amountP <= 0n || amountP > MAX_DIVIDEND_P) {
      throw new BadRequestException(
        'Give the dividend a share in rupees, e.g. 6.50.',
      );
    }
    return { amountP, ratioNum: null, ratioDen: null };
  }
  const a = input.first ?? 0;
  const b = input.second ?? 0;
  const bonus = input.kind === CorporateActionKind.BONUS;
  const whole = Number.isInteger(a) && Number.isInteger(b) && a > 0 && b > 0;
  const num = bonus ? a + b : a;
  if (!whole || num === b || num > MAX_RATIO * b || b > MAX_RATIO * num) {
    throw new BadRequestException(
      bonus
        ? 'Give the bonus as whole numbers: new shares, and how many held for them (1 and 1 for a 1:1 bonus).'
        : 'Give the split as whole numbers: shares after, and before (5 and 1 when one share becomes five).',
    );
  }
  const r = reduced(num, b);
  return { amountP: null, ratioNum: r.num, ratioDen: r.den };
}

const isDuplicate = (err: unknown): boolean =>
  (err as { code?: string } | null)?.code === 'P2002';

const keyOf = (symbol: string, kind: string, ymd: string): string =>
  `${symbol}|${kind}|${ymd}`;

/** CorporateAction.pricesBefore: `exchange:token` → rupees. */
export function pricesOf(a: {
  pricesBefore: Prisma.JsonValue;
}): Map<string, number> {
  const out = new Map<string, number>();
  const stored = a.pricesBefore;
  if (!stored || typeof stored !== 'object' || Array.isArray(stored))
    return out;
  for (const [listing, value] of Object.entries(stored)) {
    const price = Number(value);
    if (price > 0) out.set(listing, price);
  }
  return out;
}

/**
 * Still on NSE's list at the last download, or an admin's. NSE takes an
 * action off when it is called off or moves to another day.
 */
export function isListed(
  a: Pick<CorporateAction, 'source' | 'lastSeenAt'>,
  newest: Date | null,
): boolean {
  if (a.source !== 'nse' || !newest) return true;
  if (!a.lastSeenAt) return false;
  return newest.getTime() - a.lastSeenAt.getTime() < 60_000;
}

function detailsOf(p: ParsedCorporateAction) {
  return {
    symbol: p.symbol,
    series: p.series.slice(0, 4),
    company: p.company,
    isin: p.isin,
    kind: p.kind,
    exDate: dateOf(p.exDate),
    recordDate: p.recordDate ? dateOf(p.recordDate) : null,
    amountP: p.amountP,
    ratioNum: p.ratioNum,
    ratioDen: p.ratioDen,
    subject: p.subject,
  };
}

const sameTerms = (row: Terms, p: Terms): boolean =>
  row.amountP === p.amountP &&
  row.ratioNum === p.ratioNum &&
  row.ratioDen === p.ratioDen;

/** "9:15 AM" */
export function timeText(minutes: number): string {
  const [h, m] = hhmm(minutes).split(':').map(Number);
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
