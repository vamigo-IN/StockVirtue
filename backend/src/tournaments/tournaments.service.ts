import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isListed, LISTED } from '../common/listing';
import { paiseToRupees } from '../common/money';
import { OrdersService } from '../orders/orders.service';
import { PortfolioService } from '../portfolio/portfolio.service';
import { PrismaService } from '../prisma/prisma.service';
import { OrganizerProfileService } from './organizer-profile.service';
import { TournamentCertificatesService } from './tournament-certificates.service';
import {
  CODE_RE,
  joinOpen,
  normalizeCode,
  phaseOf,
  rankStandings,
} from './tournament-rules';
import {
  leaderboardRow,
  round2,
  type StandingRow,
  type Standings,
  summaryView,
  TOURNAMENT_SELECT,
  type TournamentRow,
} from './tournament-view';
import { tournamentKey } from './tournament-web';

/** How long a tournament's valuation is shared between its viewers. */
export const VALUATION_TTL_MS = 15_000;
/** Valuations kept at once (oldest dropped first). */
const VALUATION_CAP = 200;
/** The app's leaderboard: the top this many, and you. */
const LEADERBOARD_ROWS = 100;
/** Ended public tournaments stay listed this long, for their results. */
const ENDED_LISTED_MS = 3 * 24 * 3_600_000;

interface Valuation {
  at: number;
  /** The accounts it was made for. */
  key: string;
  equity: Map<string, bigint>;
  trades: Map<string, number>;
}

/** What standings() needs of a tournament. */
type StandingsSource = Pick<
  TournamentRow,
  | 'id'
  | 'capitalP'
  | 'minTrades'
  | 'finalizedAt'
  | 'status'
  | 'startsAt'
  | 'endsAt'
>;

/**
 * Hosted tournaments for the people in them (the app): the public list,
 * "mine", a look by code, the detail with its leaderboard, joining and
 * leaving. The standings are shared with the organizer portal, the admin
 * console and the end bell.
 */
@Injectable()
export class TournamentsService {
  private readonly logger = new Logger(TournamentsService.name);
  private readonly valuations = new Map<string, Valuation>();
  private readonly valuing = new Map<string, Promise<Valuation>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly portfolio: PortfolioService,
    private readonly orders: OrdersService,
    private readonly profile: OrganizerProfileService,
    private readonly certificates: TournamentCertificatesService,
  ) {}

  // ─── The app ──────────────────────────────────────────────────────

  /**
   * Public tournaments: live first, then upcoming, then recently ended.
   * One an admin unpublished isn't listed: to the app it's a private one.
   */
  async listPublic(userId: string) {
    const now = new Date();
    const rows = await this.prisma.tournament.findMany({
      where: {
        ...LISTED,
        status: 'ACTIVE',
        endsAt: { gt: new Date(now.getTime() - ENDED_LISTED_MS) },
      },
      select: TOURNAMENT_SELECT,
      orderBy: { startsAt: 'asc' },
      take: 100,
    });
    const joined = await this.joinedIds(
      userId,
      rows.map((t) => t.id),
    );
    const order = { live: 0, upcoming: 1, ended: 2, cancelled: 3 } as const;
    return {
      tournaments: rows
        .map((t) =>
          this.summary(t, { joined: joined.has(t.id), showCode: true, now }),
        )
        .sort((a, b) => order[a.phase] - order[b.phase]),
    };
  }

  /** The tournaments I'm in (or was), newest first, with where I stand. */
  async listMine(userId: string) {
    const entries = await this.prisma.tournamentEntry.findMany({
      where: { userId },
      orderBy: { joinedAt: 'desc' },
      take: 50,
      select: {
        status: true,
        removedReason: true,
        tournament: { select: TOURNAMENT_SELECT },
      },
    });
    const now = new Date();
    const tournaments = await Promise.all(
      entries.map(async (e) => ({
        ...this.summary(e.tournament, { joined: true, showCode: true, now }),
        me: await this.myStanding(e.tournament, userId).catch((err) => {
          this.logger.warn(
            `Standing in ${e.tournament.id} unavailable: ${(err as Error).message}`,
          );
          return null;
        }),
      })),
    );
    return { tournaments };
  }

  /** A tournament found by its code, to look at before joining. */
  async previewByCode(userId: string, codeRaw: string) {
    const code = normalizeCode(codeRaw);
    if (!CODE_RE.test(code)) {
      throw new NotFoundException('No tournament has that code.');
    }
    const t = await this.prisma.tournament.findUnique({
      where: { code },
      select: TOURNAMENT_SELECT,
    });
    if (!t) throw new NotFoundException('No tournament has that code.');
    const joined = (await this.joinedIds(userId, [t.id])).has(t.id);
    return {
      ...this.summary(t, { joined, showCode: true }),
      rules: t.rules,
      joinQuestion: t.joinQuestion,
    };
  }

  /** The tournament and its leaderboard (top 100, and you). */
  async detail(userId: string, id: string) {
    const t = await this.find(id);
    const entry = await this.prisma.tournamentEntry.findUnique({
      where: { tournamentId_userId: { tournamentId: t.id, userId } },
      select: { status: true, removedReason: true },
    });
    if (!isListed(t) && !entry) {
      throw new ForbiddenException(
        'This tournament is private. Join it with the code from its organizer.',
      );
    }
    const standings = await this.standings(t);
    const listed = standings.rows.filter(
      (r) => r.status === 'ACTIVE' && !r.accountClosed,
    );
    const mine = standings.rows.find((r) => r.userId === userId) ?? null;
    const top = listed.slice(0, LEADERBOARD_ROWS);
    const leaderboard = top.map((r) => leaderboardRow(r, userId));
    if (mine && mine.status === 'ACTIVE' && !top.includes(mine)) {
      leaderboard.push(leaderboardRow(mine, userId));
    }
    const certificate =
      t.finalizedAt && entry?.status === 'ACTIVE'
        ? await this.certificates.mine(userId, t.id).catch((err) => {
            this.logger.warn(
              `Certificate in ${t.id} unavailable: ${(err as Error).message}`,
            );
            return null;
          })
        : null;
    return {
      ...this.summary(t, {
        joined: !!entry,
        showCode: !!entry || isListed(t),
      }),
      rules: t.rules,
      joinQuestion: t.joinQuestion,
      frozen: standings.frozen,
      ranked: listed.filter((r) => r.rank !== null).length,
      leaderboard,
      me: entry && mine ? this.meView(mine, t.minTrades) : null,
      certificate,
      webUrl: t.showStandings ? await this.webUrl(t) : null,
    };
  }

  /** Corrects the name on my certificate: the app's certificate screen. */
  async renameCertificate(userId: string, id: string, name: unknown) {
    return {
      certificate: await this.certificates.rename(userId, id, name),
    };
  }

  /** Its page on the website; null while it has none. */
  async webUrl(
    t: Pick<TournamentRow, 'id' | 'name' | 'status' | 'unpublishedAt'> & {
      organizer: Pick<
        TournamentRow['organizer'],
        'id' | 'slug' | 'orgName' | 'status'
      >;
    },
  ): Promise<string | null> {
    if (
      t.status !== 'ACTIVE' ||
      t.unpublishedAt ||
      t.organizer.status !== 'APPROVED'
    ) {
      return null;
    }
    const slug = await this.profile.slugOf(t.organizer);
    return `${this.profile.pageUrl(slug)}/${tournamentKey(t)}`;
  }

  /**
   * Joins a tournament: a trading account of its own, holding the
   * tournament's capital. Private tournaments need their code; everyone
   * accepts the rules, and answers the join question when there is one.
   */
  async join(
    userId: string,
    id: string,
    body: { code?: unknown; answer?: unknown; acceptRules?: unknown },
  ) {
    if (body?.acceptRules !== true) {
      throw new BadRequestException('Accept the rules to join.');
    }
    const person = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { status: true, accountOfId: true },
    });
    if (!person || person.accountOfId || person.status !== 'ACTIVE') {
      throw new ForbiddenException('This account can’t join tournaments.');
    }
    const t = await this.find(id);
    if (!isListed(t) && normalizeCode(body.code) !== t.code) {
      throw new ForbiddenException(
        'This tournament is private. Join it with the code from its organizer.',
      );
    }
    const existing = await this.prisma.tournamentEntry.findUnique({
      where: { tournamentId_userId: { tournamentId: t.id, userId } },
      select: { status: true },
    });
    if (existing?.status === 'REMOVED') {
      throw new ForbiddenException(`The organizer removed you from ${t.name}.`);
    }
    if (existing?.status === 'LEFT') {
      throw new BadRequestException(
        `You left ${t.name}, so you can’t join it again.`,
      );
    }
    if (existing) return this.detail(userId, id);
    this.assertJoinable(t);
    const answer = typeof body.answer === 'string' ? body.answer.trim() : '';
    if (t.joinQuestion && !answer) {
      throw new BadRequestException(`Answer “${t.joinQuestion}” to join.`);
    }
    if (answer.length > 120) {
      throw new BadRequestException('Keep your answer under 120 characters.');
    }

    try {
      await this.prisma.$transaction(async (tx) => {
        // One join at a time per tournament, so the last place can't be
        // taken twice; the capital is read under the same lock, so an
        // organizer's change before the start can't be missed.
        await tx.$executeRaw`SELECT 1 FROM "tournaments" WHERE id = ${t.id}::uuid FOR UPDATE`;
        const fresh = await tx.tournament.findUniqueOrThrow({
          where: { id: t.id },
          select: {
            name: true,
            status: true,
            startsAt: true,
            endsAt: true,
            joinUntil: true,
            capitalP: true,
            maxParticipants: true,
          },
        });
        this.assertJoinable(fresh);
        const count = await tx.tournamentEntry.count({
          where: { tournamentId: t.id, status: 'ACTIVE' },
        });
        if (count >= fresh.maxParticipants) {
          throw new BadRequestException(`${fresh.name} is full.`);
        }
        const account = await tx.user.create({
          data: {
            accountOfId: userId,
            // Never evaluated for badges (see AchievementsService).
            achievementsBaselinedAt: new Date(),
          },
          select: { id: true },
        });
        await tx.wallet.create({
          data: { userId: account.id, balanceP: fresh.capitalP },
        });
        await tx.tournamentEntry.create({
          data: {
            tournamentId: t.id,
            userId,
            accountId: account.id,
            answer: answer || null,
          },
        });
      });
    } catch (err) {
      // A second tap that raced the first: already in.
      if (!(
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )) {
        throw err;
      }
    }
    this.forget(t.id);
    return this.detail(userId, id);
  }

  /**
   * Leaves a tournament. Before it starts, the entry and its account go
   * altogether. While it's live, the entry stays (left, not ranked) for the
   * organizer's records, and the account's pending orders are cancelled.
   */
  async leave(userId: string, id: string) {
    const entry = await this.prisma.tournamentEntry.findUnique({
      where: { tournamentId_userId: { tournamentId: id, userId } },
      select: {
        id: true,
        status: true,
        accountId: true,
        tournament: {
          select: { name: true, status: true, startsAt: true, endsAt: true },
        },
      },
    });
    if (!entry) throw new NotFoundException('You’re not in this tournament.');
    if (entry.status !== 'ACTIVE') {
      throw new BadRequestException('You’re no longer in this tournament.');
    }
    const t = entry.tournament;
    const now = new Date();
    if (now < t.startsAt) {
      // Nothing traded yet: the account and the entry go.
      await this.prisma.user.delete({ where: { id: entry.accountId } });
    } else if (phaseOf(t, now) === 'live') {
      await this.prisma.tournamentEntry.update({
        where: { id: entry.id },
        data: { status: 'LEFT' },
      });
      await this.cancelPendingOrders([entry.accountId]);
    } else {
      throw new BadRequestException(
        `${t.name} is over, so your result stays as it is.`,
      );
    }
    this.forget(id);
    return { ok: true };
  }

  // ─── Shared ───────────────────────────────────────────────────────

  /**
   * Everyone's place in a tournament. Final standings once the end bell has
   * stored them; before the start, everyone at their capital; otherwise
   * valued now (shared between viewers for VALUATION_TTL_MS).
   */
  async standings(t: StandingsSource): Promise<Standings> {
    const entries = await this.prisma.tournamentEntry.findMany({
      where: { tournamentId: t.id },
      orderBy: { joinedAt: 'asc' },
      select: {
        id: true,
        userId: true,
        accountId: true,
        status: true,
        answer: true,
        joinedAt: true,
        removedReason: true,
        finalEquityP: true,
        finalTrades: true,
        user: { select: { displayName: true, status: true } },
      },
    });
    const frozen = t.finalizedAt !== null;
    let equity = new Map<string, bigint>();
    let trades = new Map<string, number>();
    let valuedAt: Date | null = null;
    if (frozen) {
      for (const e of entries) {
        equity.set(e.accountId, e.finalEquityP ?? t.capitalP);
        trades.set(e.accountId, e.finalTrades ?? 0);
      }
      valuedAt = t.finalizedAt;
    } else if (new Date() >= t.startsAt && entries.length > 0) {
      const v = await this.valuation(
        t.id,
        entries.map((e) => e.accountId),
      );
      equity = v.equity;
      trades = v.trades;
      valuedAt = new Date(v.at);
    }
    const closed = (e: (typeof entries)[number]) => e.user.status !== 'ACTIVE';
    const ranked = rankStandings(
      entries.map((e) => ({
        entryId: e.id,
        // A person whose own account was deleted or blocked isn't ranked.
        status: closed(e) && e.status === 'ACTIVE' ? 'LEFT' : e.status,
        equityP: equity.get(e.accountId) ?? t.capitalP,
        trades: trades.get(e.accountId) ?? 0,
      })),
      t.capitalP,
      t.minTrades,
    );
    const byId = new Map(entries.map((e) => [e.id, e]));
    const rows: StandingRow[] = ranked.map((s) => {
      const e = byId.get(s.entryId)!;
      return {
        ...s,
        status: e.status,
        userId: e.userId,
        accountId: e.accountId,
        name: e.user.displayName?.trim() || 'Trader',
        answer: e.answer,
        joinedAt: e.joinedAt,
        removedReason: e.removedReason,
        accountClosed: closed(e),
      };
    });
    return { rows, frozen, valuedAt };
  }

  /**
   * Cancels the accounts' pending orders (releasing what they hold), one at
   * a time through the order engine. Best effort: one that fails is logged.
   */
  async cancelPendingOrders(accountIds: string[]): Promise<number> {
    if (accountIds.length === 0) return 0;
    const pending = await this.prisma.order.findMany({
      where: {
        userId: { in: accountIds },
        status: 'PENDING',
        origin: 'USER',
      },
      select: { id: true, userId: true },
    });
    let cancelled = 0;
    for (const o of pending) {
      try {
        await this.orders.cancel(o.userId, o.id);
        cancelled++;
      } catch (err) {
        this.logger.warn(
          `Couldn't cancel tournament order ${o.id}: ${(err as Error).message}`,
        );
      }
    }
    return cancelled;
  }

  /** Each account's own filled orders (automatic square-offs don't count). */
  async tradeCounts(accountIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (accountIds.length === 0) return out;
    const rows = await this.prisma.order.groupBy({
      by: ['userId'],
      where: {
        userId: { in: accountIds },
        status: 'FILLED',
        origin: 'USER',
      },
      _count: { _all: true },
    });
    for (const r of rows) out.set(r.userId, r._count._all);
    return out;
  }

  /** Drops a tournament's shared valuation (someone joined, left, …). */
  forget(tournamentId: string): void {
    this.valuations.delete(tournamentId);
  }

  // ─── Internals ────────────────────────────────────────────────────

  private summary(
    t: TournamentRow,
    opts: { joined: boolean; showCode: boolean; now?: Date },
  ) {
    return summaryView(t, { ...opts, logo: this.profile.logoOf(t.organizer) });
  }

  private async find(id: string): Promise<TournamentRow> {
    const t = /^[0-9a-f-]{36}$/i.test(id)
      ? await this.prisma.tournament.findUnique({
          where: { id },
          select: TOURNAMENT_SELECT,
        })
      : null;
    if (!t) throw new NotFoundException('Tournament not found.');
    return t;
  }

  private assertJoinable(t: {
    name: string;
    status: 'ACTIVE' | 'CANCELLED';
    startsAt: Date;
    endsAt: Date;
    joinUntil: Date;
  }): void {
    if (joinOpen(t)) return;
    if (t.status === 'CANCELLED') {
      throw new BadRequestException(`${t.name} was cancelled.`);
    }
    throw new BadRequestException(
      new Date() >= t.endsAt
        ? `${t.name} has ended.`
        : `Joining ${t.name} has closed.`,
    );
  }

  private async joinedIds(userId: string, ids: string[]): Promise<Set<string>> {
    if (ids.length === 0) return new Set();
    const rows = await this.prisma.tournamentEntry.findMany({
      where: { userId, tournamentId: { in: ids } },
      select: { tournamentId: true },
    });
    return new Set(rows.map((r) => r.tournamentId));
  }

  private async myStanding(t: TournamentRow, userId: string) {
    const standings = await this.standings(t);
    const mine = standings.rows.find((r) => r.userId === userId);
    return mine ? this.meView(mine, t.minTrades) : null;
  }

  private meView(row: StandingRow, minTrades: number) {
    return {
      status: row.status,
      removedReason: row.removedReason,
      rank: row.rank,
      returnPct: round2(row.returnPct),
      equity: paiseToRupees(row.equityP),
      trades: row.trades,
      qualified: row.qualified,
      tradesNeeded: Math.max(0, minTrades - row.trades),
    };
  }

  /**
   * The accounts' equity and trades: the last valuation while it's under
   * VALUATION_TTL_MS old and made for the same accounts, else a new one
   * (shared with viewers asking meanwhile).
   */
  private async valuation(
    tournamentId: string,
    accountIds: string[],
  ): Promise<Valuation> {
    const key = [...accountIds].sort().join(',');
    const last = this.valuations.get(tournamentId);
    if (last && last.key === key && Date.now() - last.at < VALUATION_TTL_MS) {
      return last;
    }
    const running = this.valuing.get(tournamentId);
    if (running) {
      const shared = await running;
      if (shared.key === key) return shared;
    }
    const made = (async (): Promise<Valuation> => {
      const [totals, trades] = await Promise.all([
        this.portfolio.computeTotalsForUsersP(accountIds),
        this.tradeCounts(accountIds),
      ]);
      const equity = new Map<string, bigint>();
      for (const [id, t] of totals) equity.set(id, t.totalEquityP);
      return { at: Date.now(), key, equity, trades };
    })();
    this.valuing.set(tournamentId, made);
    try {
      const v = await made;
      this.valuations.delete(tournamentId);
      this.valuations.set(tournamentId, v);
      for (const oldest of this.valuations.keys()) {
        if (this.valuations.size <= VALUATION_CAP) break;
        this.valuations.delete(oldest);
      }
      return v;
    } finally {
      if (this.valuing.get(tournamentId) === made) {
        this.valuing.delete(tournamentId);
      }
    }
  }
}
