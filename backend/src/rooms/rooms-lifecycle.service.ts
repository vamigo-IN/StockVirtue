import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import {
  Books,
  PortfolioService,
  PricedBooks,
} from '../portfolio/portfolio.service';
import { PrismaService } from '../prisma/prisma.service';
import { inBackgroundJob } from '../smartapi/smartapi.rate-limiter';

/** The longest gap between sweeps: it finds rooms created meanwhile. */
export const SWEEP_INTERVAL_MS = 60_000;
/** A bell whose prices aren't all fresh prices them again this often… */
export const BELL_RETRY_MS = 15_000;
/** …for up to this long, then uses the contracts' last known prices. */
export const FRESH_PRICE_WAIT_MS = 3 * 60_000;
/** Timers may fire a little early: a sweep is set this long past a bell. */
const BELL_MARGIN_MS = 50;

export type Bell = 'start' | 'end';

interface TournamentRow {
  id: string;
  members: { id: string; userId: string; baselineAt: Date }[];
}

/** A bell's books, read at the bell, while it waits for fresh prices. */
interface PendingBell {
  books: Books;
  /** When the bell first priced them. */
  since: number;
}

/// Drives tournament rooms through their bells, like a real contest:
///
///   • START (startsAt reached): every member's baseline is re-captured, so
///     the race is measured from the bell — trading done while waiting in
///     the lobby, and bonuses received before the start, don't count.
///   • END (endsAt reached): every member's equity (and the bonus credits
///     received during the contest) is frozen on their row, so the final
///     ranking can no longer move with post-contest trading.
///
/// When: a timer is set for the next bell, so each bell runs at its time,
/// not at the next minute's sweep. A sweep also runs at startup (for a bell
/// passed while the server was down) and at least every SWEEP_INTERVAL_MS
/// (for rooms created meanwhile).
///
/// How: the members' books are read once, at the bell, in one snapshot
/// (PortfolioService.readBooks), and priced in the broker's background lane,
/// which waits its turn at peak instead of being refused. If a contract's
/// quote fails, the bell prices the same books again every BELL_RETRY_MS:
/// it never reads them again, so trading after the bell can't count. After
/// FRESH_PRICE_WAIT_MS it settles for the contracts' last known prices
/// (cost only for one never priced), as a frozen result can't be redone.
///
/// Each transition is claimed with a conditional update (startedAt /
/// finalizedAt IS NULL), so a sweep that overlaps or repeats is a no-op.
/// The end bell waits for the start bell, so a race is always measured
/// from its start.
@Injectable()
export class RoomsLifecycleService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(RoomsLifecycleService.name);
  private timer: NodeJS.Timeout | null = null;
  private running = false;
  private stopped = false;
  /** Bells waiting for fresh prices, by `start:<room>` / `end:<room>`. */
  private readonly pending = new Map<string, PendingBell>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly portfolio: PortfolioService,
  ) {}

  onApplicationBootstrap() {
    void this.tick();
  }

  onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  /** Runs the bells that are due, then sets the timer for the next one. */
  private async tick(): Promise<void> {
    const { waiting } = await this.sweep();
    if (this.stopped) return;
    const delay = await this.nextDelay(waiting).catch((err: unknown) => {
      this.logger.warn(
        `Room lifecycle: finding the next bell failed: ${(err as Error).message}`,
      );
      return waiting ? BELL_RETRY_MS : SWEEP_INTERVAL_MS;
    });
    if (this.stopped) return;
    this.timer = setTimeout(() => void this.tick(), delay);
    this.timer.unref?.();
  }

  /**
   * Milliseconds until the next sweep: the next bell, but no later than
   * SWEEP_INTERVAL_MS (BELL_RETRY_MS while a bell waits for prices).
   */
  async nextDelay(waiting: boolean, now = Date.now()): Promise<number> {
    const at = new Date(now);
    const [start, end] = await Promise.all([
      this.prisma.room.findFirst({
        where: { isTournament: true, startedAt: null, startsAt: { gt: at } },
        orderBy: { startsAt: 'asc' },
        select: { startsAt: true },
      }),
      this.prisma.room.findFirst({
        where: { isTournament: true, finalizedAt: null, endsAt: { gt: at } },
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

  /**
   * Runs every bell that's due. `waiting`: one is waiting for fresh prices
   * (or failed), so the next sweep should come sooner.
   */
  async sweep(now = new Date()): Promise<{ waiting: boolean }> {
    if (this.running) return { waiting: false };
    this.running = true;
    let waiting = false;
    const due = new Set<string>();
    try {
      const members = {
        select: { id: true, userId: true, baselineAt: true },
      } as const;
      const toStart = await this.prisma.room.findMany({
        where: { isTournament: true, startedAt: null, startsAt: { lte: now } },
        select: { id: true, members },
      });
      for (const room of toStart) {
        due.add(bellKey('start', room.id));
        if ((await this.ring('start', room)) === 'waiting') waiting = true;
      }
      // Rooms started above are read again, with their new baselines.
      const toFinalize = await this.prisma.room.findMany({
        where: {
          isTournament: true,
          startedAt: { not: null },
          finalizedAt: null,
          endsAt: { lte: now },
        },
        select: { id: true, members },
      });
      for (const room of toFinalize) {
        due.add(bellKey('end', room.id));
        if ((await this.ring('end', room)) === 'waiting') waiting = true;
      }
      // A bell no longer due (its room deleted, or rung elsewhere).
      for (const key of this.pending.keys()) {
        if (!due.has(key)) this.pending.delete(key);
      }
    } catch (err) {
      this.logger.warn(
        `Room lifecycle sweep failed: ${(err as Error).message}`,
      );
      waiting = true;
    } finally {
      this.running = false;
    }
    return { waiting };
  }

  /** One bell for one room: 'waiting' while its prices aren't settled. */
  private async ring(
    bell: Bell,
    room: TournamentRow,
  ): Promise<'done' | 'waiting'> {
    const key = bellKey(bell, room.id);
    try {
      let pending = this.pending.get(key);
      if (!pending) {
        const books = await this.portfolio.readBooks(
          room.members.map((m) => m.userId),
          bell === 'end' ? earliestBaseline(room.members) : undefined,
        );
        pending = { books, since: Date.now() };
        this.pending.set(key, pending);
      }
      const books = pending.books;
      const priced = await inBackgroundJob(() =>
        this.portfolio.priceBooks(books),
      );
      if (!this.settled(bell, room.id, pending, priced)) return 'waiting';
      this.pending.delete(key);
      const rung =
        bell === 'start'
          ? await this.start(room, books, priced)
          : await this.finalize(room, books, priced);
      if (rung) {
        this.logger.log(
          bell === 'start'
            ? `Tournament ${room.id} started — ${room.members.length} member(s) re-baselined`
            : `Tournament ${room.id} finalized — standings frozen for ${room.members.length} member(s)`,
        );
      }
      return 'done';
    } catch (err) {
      this.logger.warn(
        `Tournament ${room.id} ${bell === 'start' ? 'start' : 'finalize'} failed: ${(err as Error).message}`,
      );
      return 'waiting';
    }
  }

  /**
   * Whether a bell's prices will do: all priced now, or the bell has waited
   * FRESH_PRICE_WAIT_MS for them (the last known prices are used then).
   */
  private settled(
    bell: Bell,
    roomId: string,
    pending: PendingBell,
    priced: PricedBooks,
    now = Date.now(),
  ): boolean {
    if (priced.stale.size === 0 && priced.unpriced.size === 0) return true;
    if (now - pending.since < FRESH_PRICE_WAIT_MS) return false;
    this.logger.warn(
      `Tournament ${roomId} ${bell} bell: the broker's quote failed for ` +
        `${FRESH_PRICE_WAIT_MS / 60_000} min, so ${priced.stale.size} member(s) ` +
        `hold a contract valued at its last known price and ` +
        `${priced.unpriced.size} one valued at cost`,
    );
    return true;
  }

  /** The start bell: every member's baseline as of the bell. */
  private async start(
    room: TournamentRow,
    books: Books,
    priced: PricedBooks,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.room.updateMany({
        where: { id: room.id, startedAt: null },
        data: { startedAt: books.readAt },
      });
      if (claim.count === 0) return false;
      for (const m of room.members) {
        const t = priced.totals.get(m.userId);
        if (!t) continue;
        // A member who left meanwhile is simply not there to update.
        await tx.roomMember.updateMany({
          where: { id: m.id },
          data: { baselineEquityP: t.totalEquityP, baselineAt: books.readAt },
        });
      }
      return true;
    });
  }

  /**
   * The end bell: every member's equity as of the bell, and the bonus
   * credits they received from their baseline to the bell (read with it).
   */
  private async finalize(
    room: TournamentRow,
    books: Books,
    priced: PricedBooks,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const claim = await tx.room.updateMany({
        where: { id: room.id, finalizedAt: null },
        data: { finalizedAt: books.readAt },
      });
      if (claim.count === 0) return false;
      for (const m of room.members) {
        const t = priced.totals.get(m.userId);
        if (!t) continue;
        const creditsP = (books.credits.get(m.userId) ?? [])
          .filter((c) => c.createdAt >= m.baselineAt)
          .reduce((sum, c) => sum + c.amountP, 0n);
        await tx.roomMember.updateMany({
          where: { id: m.id },
          data: { finalEquityP: t.totalEquityP, finalCreditsP: creditsP },
        });
      }
      return true;
    });
  }
}

function bellKey(bell: Bell, roomId: string): string {
  return `${bell}:${roomId}`;
}

/** The earliest baseline among a room's members (credits count from it). */
function earliestBaseline(members: { baselineAt: Date }[]): Date | undefined {
  let min: Date | undefined;
  for (const m of members) if (!min || m.baselineAt < min) min = m.baselineAt;
  return min;
}
