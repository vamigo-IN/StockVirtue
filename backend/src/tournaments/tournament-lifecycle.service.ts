import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { paiseToRupees } from '../common/money';
import { AppConfig } from '../config/configuration';
import { escapeHtml, MailService } from '../mail/mail.service';
import {
  type Books,
  PortfolioService,
  type PricedBooks,
} from '../portfolio/portfolio.service';
import { PrismaService } from '../prisma/prisma.service';
import { inBackgroundJob } from '../smartapi/smartapi.rate-limiter';
import { TournamentCertificatesService } from './tournament-certificates.service';
import { TournamentNoticesService } from './tournament-notices.service';
import {
  istText,
  rankStandings,
  type EntryStatus,
  type Standing,
} from './tournament-rules';
import { round2 } from './tournament-view';
import { TournamentsService } from './tournaments.service';

/** The longest gap between sweeps: it finds tournaments made meanwhile. */
const SWEEP_INTERVAL_MS = 60_000;
/** An end bell whose prices aren't all fresh prices them again this often… */
const BELL_RETRY_MS = 15_000;
/** …for up to this long, then uses the contracts' last known prices. */
const FRESH_PRICE_WAIT_MS = 3 * 60_000;
/** Timers may fire a little early: a sweep is set this long past a bell. */
const BELL_MARGIN_MS = 50;

interface EndEntry {
  id: string;
  userId: string;
  accountId: string;
  status: EntryStatus;
  closed: boolean;
}

/** An end bell's books, read once at the bell, waiting for fresh prices. */
interface PendingEnd {
  books: Books;
  trades: Map<string, number>;
  entries: EndEntry[];
  since: number;
}

interface EndingTournament {
  id: string;
  name: string;
  capitalP: bigint;
  minTrades: number;
  organizer: {
    email: string;
    orgName: string;
    contactName: string;
    logoKey: string | null;
  };
}

/// Drives hosted tournaments through their bells:
///
///   • START (startsAt): marks it started and tells everyone in it that
///     trading is open. Nothing is valued: every account holds exactly the
///     capital until then (trading is refused before the start).
///   • END (endsAt): trading is refused from the bell (TradingAccountGuard);
///     pending orders are cancelled, every account's books are read once and
///     priced, and each entry's equity, trades and rank are stored, so the
///     result can't move. Everyone still in it gets a certificate and is
///     told where they finished, and the organizer gets an email.
///
/// As RoomsLifecycleService: a timer for the next bell, a sweep at startup
/// and at least every minute, transitions claimed with conditional updates,
/// prices retried for up to FRESH_PRICE_WAIT_MS before settling for the last
/// known ones. Cancelled tournaments ring no bells.
@Injectable()
export class TournamentLifecycleService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(TournamentLifecycleService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  private readonly pending = new Map<string, PendingEnd>();
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly portfolio: PortfolioService,
    private readonly tournaments: TournamentsService,
    private readonly certificates: TournamentCertificatesService,
    private readonly notices: TournamentNoticesService,
    private readonly mail: MailService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.siteUrl = config
      .get('site', { infer: true })
      .publicUrl.replace(/\/+$/, '');
  }

  onApplicationBootstrap() {
    void this.tick();
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private async tick(): Promise<void> {
    const { waiting } = await this.sweep();
    if (this.stopped) return;
    const delay = await this.nextDelay(waiting).catch((err: unknown) => {
      this.logger.warn(
        `Tournament bells: finding the next one failed: ${(err as Error).message}`,
      );
      return waiting ? BELL_RETRY_MS : SWEEP_INTERVAL_MS;
    });
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), delay);
    this.timer.unref?.();
  }

  async nextDelay(waiting: boolean, now = Date.now()): Promise<number> {
    const at = new Date(now);
    const [start, end] = await Promise.all([
      this.prisma.tournament.findFirst({
        where: { status: 'ACTIVE', startedAt: null, startsAt: { gt: at } },
        orderBy: { startsAt: 'asc' },
        select: { startsAt: true },
      }),
      this.prisma.tournament.findFirst({
        where: { status: 'ACTIVE', finalizedAt: null, endsAt: { gt: at } },
        orderBy: { endsAt: 'asc' },
        select: { endsAt: true },
      }),
    ]);
    let delay = waiting ? BELL_RETRY_MS : SWEEP_INTERVAL_MS;
    for (const bell of [start?.startsAt, end?.endsAt]) {
      if (bell) delay = Math.min(delay, bell.getTime() - now + BELL_MARGIN_MS);
    }
    return Math.max(delay, BELL_MARGIN_MS);
  }

  /** Rings every bell that's due; `waiting`: one waits for prices. */
  async sweep(now = new Date()): Promise<{ waiting: boolean }> {
    if (this.running) return { waiting: false };
    this.running = true;
    let waiting = false;
    const due = new Set<string>();
    try {
      const toStart = await this.prisma.tournament.findMany({
        where: { status: 'ACTIVE', startedAt: null, startsAt: { lte: now } },
        select: { id: true, name: true, endsAt: true, capitalP: true },
      });
      for (const t of toStart) await this.start(t, now);

      const toEnd = await this.prisma.tournament.findMany({
        where: { status: 'ACTIVE', finalizedAt: null, endsAt: { lte: now } },
        select: {
          id: true,
          name: true,
          capitalP: true,
          minTrades: true,
          organizer: {
            select: {
              email: true,
              orgName: true,
              contactName: true,
              logoKey: true,
            },
          },
        },
      });
      for (const t of toEnd) {
        due.add(t.id);
        if ((await this.end(t)) === 'waiting') waiting = true;
      }
      for (const key of this.pending.keys()) {
        if (!due.has(key)) this.pending.delete(key);
      }
    } catch (err) {
      this.logger.warn(`Tournament bells failed: ${(err as Error).message}`);
      waiting = true;
    } finally {
      this.running = false;
    }
    return { waiting };
  }

  private async start(
    t: { id: string; name: string; endsAt: Date; capitalP: bigint },
    now: Date,
  ): Promise<void> {
    try {
      const claim = await this.prisma.tournament.updateMany({
        where: { id: t.id, startedAt: null, status: 'ACTIVE' },
        data: { startedAt: now },
      });
      // A start passed while the server was down, after the end: no news.
      if (claim.count === 0 || t.endsAt <= now) return;
      const people = await this.notices.people(t.id);
      this.notices.tellAll(
        t.id,
        people,
        `${t.name} has started`,
        `Trading is open until ${istText(t.endsAt)} IST. Open the tournament and tap Trade to use your ₹${paiseToRupees(t.capitalP).toLocaleString('en-IN')}.`,
      );
      this.logger.log(`Tournament ${t.id} started (${people.length} in it)`);
    } catch (err) {
      this.logger.warn(
        `Tournament ${t.id} start failed: ${(err as Error).message}`,
      );
    }
  }

  private async end(t: EndingTournament): Promise<'done' | 'waiting'> {
    try {
      let pending = this.pending.get(t.id);
      if (!pending) {
        const rows = await this.prisma.tournamentEntry.findMany({
          where: { tournamentId: t.id },
          select: {
            id: true,
            userId: true,
            accountId: true,
            status: true,
            user: { select: { status: true } },
          },
        });
        const entries: EndEntry[] = rows.map((r) => ({
          id: r.id,
          userId: r.userId,
          accountId: r.accountId,
          status: r.status,
          closed: r.user.status !== 'ACTIVE',
        }));
        const accounts = entries.map((e) => e.accountId);
        // Orders still resting can't fill after the end.
        await this.tournaments.cancelPendingOrders(accounts);
        const books = await this.portfolio.readBooks(accounts);
        const trades = await this.tournaments.tradeCounts(accounts);
        pending = { books, trades, entries, since: Date.now() };
        this.pending.set(t.id, pending);
      }
      const books = pending.books;
      const priced = await inBackgroundJob(() =>
        this.portfolio.priceBooks(books),
      );
      if (!this.settled(t.id, pending, priced)) return 'waiting';
      this.pending.delete(t.id);
      await this.finalize(t, pending, priced);
      return 'done';
    } catch (err) {
      this.logger.warn(
        `Tournament ${t.id} end failed: ${(err as Error).message}`,
      );
      return 'waiting';
    }
  }

  private settled(
    id: string,
    pending: PendingEnd,
    priced: PricedBooks,
  ): boolean {
    if (priced.stale.size === 0 && priced.unpriced.size === 0) return true;
    if (Date.now() - pending.since < FRESH_PRICE_WAIT_MS) return false;
    this.logger.warn(
      `Tournament ${id} end bell: the broker's quote failed for ` +
        `${FRESH_PRICE_WAIT_MS / 60_000} min, so ${priced.stale.size} account(s) ` +
        `hold a contract at its last known price and ${priced.unpriced.size} at cost`,
    );
    return true;
  }

  private async finalize(
    t: EndingTournament,
    pending: PendingEnd,
    priced: PricedBooks,
  ): Promise<void> {
    const byAccount = new Map(pending.entries.map((e) => [e.accountId, e]));
    const standings = rankStandings(
      pending.entries.map((e) => ({
        entryId: e.id,
        status: e.closed && e.status === 'ACTIVE' ? 'LEFT' : e.status,
        equityP: priced.totals.get(e.accountId)?.totalEquityP ?? t.capitalP,
        trades: pending.trades.get(e.accountId) ?? 0,
      })),
      t.capitalP,
      t.minTrades,
    );
    const rung = await this.prisma.$transaction(
      async (tx) => {
        const claim = await tx.tournament.updateMany({
          where: { id: t.id, finalizedAt: null, status: 'ACTIVE' },
          data: { finalizedAt: pending.books.readAt },
        });
        if (claim.count === 0) return false;
        for (const s of standings) {
          await tx.tournamentEntry.update({
            where: { id: s.entryId },
            data: {
              finalEquityP: s.equityP,
              finalTrades: s.trades,
              finalRank: s.rank,
            },
          });
        }
        return true;
      },
      // Up to 10,000 participants, one row each.
      { timeout: 60_000 },
    );
    if (!rung) return;
    this.tournaments.forget(t.id);
    // One that fails here is issued when its holder opens the tournament.
    const issued = await this.certificates.issue(t.id).catch((err: Error) => {
      this.logger.warn(`Certificates of ${t.id} failed: ${err.message}`);
      return 0;
    });
    this.logger.log(
      `Tournament ${t.id} finalized — ${standings.length} result(s) stored, ${issued} certificate(s) issued`,
    );

    const entryOf = new Map(pending.entries.map((e) => [e.id, e]));
    const ranked = standings.filter((s) => s.rank !== null).length;
    this.notices.tell(
      t.id,
      standings
        .filter((s) => s.status === 'ACTIVE' && !entryOf.get(s.entryId)?.closed)
        .map((s) => ({
          userId: entryOf.get(s.entryId)!.userId,
          title: `${t.name} has ended`,
          body: `${resultText(s, ranked, t.minTrades)} Your certificate is ready.`,
        })),
    );
    void this.emailOrganizer(t, standings, byAccount.size, ranked).catch(
      (err: Error) =>
        this.logger.warn(`Tournament results email failed: ${err.message}`),
    );
  }

  private async emailOrganizer(
    t: EndingTournament,
    standings: Standing[],
    participants: number,
    ranked: number,
  ): Promise<void> {
    const names = await this.prisma.tournamentEntry.findMany({
      where: { id: { in: standings.slice(0, 3).map((s) => s.entryId) } },
      select: {
        id: true,
        answer: true,
        user: { select: { displayName: true } },
      },
    });
    const nameOf = new Map(
      names.map((n) => [
        n.id,
        `${n.user.displayName?.trim() || 'Trader'}${n.answer ? ` (${n.answer})` : ''}`,
      ]),
    );
    const podium = standings
      .filter((s) => s.rank !== null && s.rank <= 3)
      .map((s) => ({
        label: `#${s.rank}`,
        value: `${nameOf.get(s.entryId) ?? 'Trader'}: ${signed(s.returnPct)}`,
      }));
    const url = `${this.siteUrl}/organizer/admin/tournaments/${t.id}`;
    await this.mail.notify(
      t.organizer.email,
      `Results: ${t.name}`,
      `${t.name} has ended`,
      [
        this.mail.para(
          `The final standings of <b>${escapeHtml(t.name)}</b> are in: ${ranked} of ${participants} participant${participants === 1 ? '' : 's'} ranked.`,
        ),
        podium.length ? this.mail.detailTable(podium) : '',
        this.mail.button('See the standings', url),
        this.mail.para(
          'Everyone who was in it at the end now has a certificate in the StockVirtue app, with your name beside ours. In the organizer portal you can see each one and download every result as a spreadsheet.',
        ),
        t.organizer.logoKey
          ? ''
          : this.mail.para(
              `Want your logo on the certificates? <a href="${this.siteUrl}/organizer/admin/profile">Add it in the portal</a> and they all show it.`,
            ),
      ].join(''),
      `The final standings of ${t.name} are in: ${ranked} of ${participants} ranked. ${podium.map((p) => `${p.label} ${p.value}`).join('; ')}. Everyone who was in it at the end has a certificate in the app. See them: ${url}${t.organizer.logoKey ? '' : ` Add your logo to the certificates: ${this.siteUrl}/organizer/admin/profile`}`,
      { kind: 'tournament-results' },
    );
  }
}

function signed(pct: number): string {
  const r = round2(pct);
  return `${r > 0 ? '+' : ''}${r.toFixed(2)}%`;
}

/** What a participant is told at the end. */
function resultText(s: Standing, ranked: number, minTrades: number): string {
  if (s.rank !== null) {
    return `You finished #${s.rank} of ${ranked} with ${signed(s.returnPct)}.`;
  }
  return `You made ${s.trades} of the ${minTrades} trades needed, so you weren't ranked. Your return: ${signed(s.returnPct)}.`;
}
