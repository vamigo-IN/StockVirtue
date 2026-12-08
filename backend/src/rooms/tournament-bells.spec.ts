import { BadRequestException, Logger } from '@nestjs/common';
import {
  Books,
  PortfolioService,
  PricedBooks,
} from '../portfolio/portfolio.service';
import {
  BELL_RETRY_MS,
  FRESH_PRICE_WAIT_MS,
  RoomsLifecycleService,
  SWEEP_INTERVAL_MS,
} from './rooms-lifecycle.service';
import { ROOM_VALUATION_TTL_MS, RoomsService } from './rooms.service';

// Collaborators are fakes; keep Jest from loading firebase-admin (ESM-only).
jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

/// Local only (never pushed). Tournament results must stop moving at the
/// final bell and be measured from the opening one: bells run at their time,
/// read the books once, wait for fresh prices (never freezing at cost while
/// a quote can still be had), and a holding whose quote fails is valued at
/// its last known price rather than at cost.

const T0 = Date.parse('2026-12-08T10:00:00+05:30');
const at = (ms: number) => new Date(T0 + ms);
const quiet = () => {
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  return jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
};
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

// ─── Pricing: the last known price, never cost while one is known ─────────

describe('PortfolioService pricing falls back to the last known price', () => {
  const portfolioWith = (getMultiQuote: jest.Mock, prisma: object = {}) =>
    new PortfolioService(
      prisma as never,
      {} as never,
      { getMultiQuote } as never,
      {} as never,
      {} as never,
      {} as never,
    );

  it('a failed batch uses each contract’s last price; one never priced is left at cost', async () => {
    const quote = jest
      .fn()
      .mockResolvedValueOnce([{ exchange: 'NSE', symbolToken: '2885', ltp: 1450 }])
      .mockRejectedValueOnce(new Error('Market data is busy'))
      .mockResolvedValueOnce([{ exchange: 'NSE', symbolToken: '2885', ltp: 0 }]);
    const portfolio = portfolioWith(quote);
    const contracts = [
      { exchange: 'NSE', symboltoken: '2885' },
      { exchange: 'NFO', symboltoken: '4567' }, // never in an answer
    ];
    const price = () => (portfolio as any).priceContracts(contracts);

    let p = await price();
    expect([...p.prices]).toEqual([['NSE:2885', 1450]]);
    expect([...p.stale]).toEqual([]);
    expect([...p.unpriced]).toEqual(['NFO:4567']);

    p = await price(); // the quote is refused
    expect([...p.prices]).toEqual([['NSE:2885', 1450]]);
    expect([...p.stale]).toEqual(['NSE:2885']);
    expect([...p.unpriced]).toEqual(['NFO:4567']);

    p = await price(); // a zero LTP is no price
    expect(p.prices.get('NSE:2885')).toBe(1450);
    expect([...p.stale]).toEqual(['NSE:2885']);
  });

  it('room and leaderboard totals keep a holding at its last price when the quote fails', async () => {
    const quote = jest
      .fn()
      .mockResolvedValueOnce([{ exchange: 'NSE', symbolToken: '2885', ltp: 1500 }])
      .mockRejectedValueOnce(new Error('Market data is busy'));
    const prisma = {
      wallet: {
        findMany: async () => [{ userId: 'u1', balanceP: 90_000_00n, marginReservedP: 0n }],
      },
      position: {
        findMany: async () => [
          {
            userId: 'u1',
            exchange: 'NSE',
            symboltoken: '2885',
            quantity: 10,
            avgPriceP: 1000_00n,
            leveraged: false,
            marginP: 0n,
            realizedPnLP: 0n,
          },
        ],
      },
    };
    const portfolio = portfolioWith(quote, prisma);
    const first = await portfolio.computeTotalsForUsersP(['u1']);
    expect(first.get('u1')!.totalEquityP).toBe(90_000_00n + 15_000_00n);
    // Before: valued at cost (₹10,000), a ₹5,000 drop in the rankings.
    const second = await portfolio.computeTotalsForUsersP(['u1']);
    expect(second.get('u1')!.totalEquityP).toBe(90_000_00n + 15_000_00n);
  });

  it('readBooks reads wallets, positions and credits in one repeatable-read snapshot', async () => {
    let opts: unknown;
    const prisma = {
      wallet: { findMany: jest.fn(async () => [{ userId: 'u1', balanceP: 1n }]) },
      position: { findMany: jest.fn(async () => []) },
      walletCredit: {
        findMany: jest.fn(async () => [
          { userId: 'u1', amountP: 5n, createdAt: at(1) },
          { userId: 'u1', amountP: 7n, createdAt: at(2) },
        ]),
      },
      $transaction: jest.fn(async (queries: Promise<unknown>[], o: unknown) => {
        opts = o;
        return Promise.all(queries);
      }),
    };
    const portfolio = portfolioWith(jest.fn(), prisma);
    const books = await portfolio.readBooks(['u1', 'u1'], at(0));
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(opts).toEqual({ isolationLevel: 'RepeatableRead' });
    expect(books.userIds).toEqual(['u1']);
    expect(books.credits.get('u1')!.map((c) => c.amountP)).toEqual([5n, 7n]);
    expect(prisma.walletCredit.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { userId: { in: ['u1'] }, createdAt: { gte: at(0) } },
      }),
    );
  });
});

// ─── The bells ─────────────────────────────────────────────────────────────

interface FakeMember {
  id: string;
  userId: string;
  baselineAt: Date;
  baselineEquityP: bigint;
  finalEquityP: bigint | null;
  finalCreditsP: bigint | null;
}
interface FakeRoom {
  id: string;
  isTournament: boolean;
  startsAt: Date;
  endsAt: Date;
  startedAt: Date | null;
  finalizedAt: Date | null;
  members: FakeMember[];
}

type Cond = null | { not: null } | { lte: Date } | { gt: Date } | boolean;
const holds = (value: unknown, cond: Cond): boolean => {
  if (cond === null) return value === null;
  if (typeof cond === 'boolean') return value === cond;
  if ('not' in cond) return value !== null;
  if ('lte' in cond) return value !== null && (value as Date) <= cond.lte;
  return value !== null && (value as Date) > cond.gt;
};
const matches = (r: FakeRoom, where: Record<string, Cond>) =>
  Object.entries(where).every(([k, c]) => holds((r as never)[k], c));

function fakeDb(rooms: FakeRoom[]) {
  const roomOps = {
    findMany: async ({ where }: { where: Record<string, Cond> }) =>
      rooms
        .filter((r) => matches(r, where))
        .map((r) => ({
          id: r.id,
          members: r.members.map((m) => ({ id: m.id, userId: m.userId, baselineAt: m.baselineAt })),
        })),
    findFirst: async (args: { where: Record<string, Cond>; orderBy: Record<string, 'asc'> }) => {
      const [field] = Object.keys(args.orderBy) as (keyof FakeRoom)[];
      const found = rooms
        .filter((r) => matches(r, args.where))
        .sort((a, b) => +(a[field] as Date) - +(b[field] as Date))[0];
      return found ? { [field]: found[field] } : null;
    },
    updateMany: async ({ where, data }: { where: { id: string } & Record<string, Cond>; data: Partial<FakeRoom> }) => {
      const { id, ...rest } = where;
      const r = rooms.find((x) => x.id === id && matches(x, rest as never));
      if (!r) return { count: 0 };
      Object.assign(r, data);
      return { count: 1 };
    },
  };
  const memberOps = {
    updateMany: async ({ where, data }: { where: { id: string }; data: Partial<FakeMember> }) => {
      const m = rooms.flatMap((r) => r.members).find((x) => x.id === where.id);
      if (!m) return { count: 0 };
      Object.assign(m, data);
      return { count: 1 };
    },
  };
  const tx = { room: roomOps, roomMember: memberOps };
  return {
    room: roomOps,
    roomMember: memberOps,
    $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };
}

/** A portfolio whose books and prices the test controls. */
function fakePortfolio(prices: (books: Books, call: number) => PricedBooks) {
  const reads: { userIds: string[]; since?: Date; books: Books }[] = [];
  let calls = 0;
  const credits = new Map<string, { amountP: bigint; createdAt: Date }[]>();
  return {
    reads,
    credits,
    readBooks: jest.fn(async (userIds: string[], since?: Date) => {
      const books = {
        readAt: new Date(),
        userIds,
        wallets: new Map(),
        positions: [],
        credits,
      } as unknown as Books;
      reads.push({ userIds, since, books });
      return books;
    }),
    priceBooks: jest.fn(async (books: Books) => prices(books, calls++)),
  };
}
const totals = (entries: [string, bigint][], stale: string[] = [], unpriced: string[] = []) => ({
  totals: new Map(entries.map(([u, e]) => [u, { totalEquityP: e } as never])),
  stale: new Set(stale),
  unpriced: new Set(unpriced),
});
const member = (id: string, userId: string, baselineAt: Date): FakeMember => ({
  id,
  userId,
  baselineAt,
  baselineEquityP: 100n,
  finalEquityP: null,
  finalCreditsP: null,
});

describe('RoomsLifecycleService: the bells', () => {
  const clock = (ms: number) =>
    jest.useFakeTimers({ now: T0 + ms, doNotFake: ['nextTick', 'setImmediate'] });

  it('the opening bell reads the books once and waits for fresh prices before re-baselining', async () => {
    quiet();
    const room: FakeRoom = {
      id: 'r1',
      isTournament: true,
      startsAt: at(0),
      endsAt: at(3_600_000),
      startedAt: null,
      finalizedAt: null,
      members: [member('m1', 'u1', at(-86_400_000)), member('m2', 'u2', at(-3_600_000))],
    };
    const portfolio = fakePortfolio((_b, call) =>
      call === 0
        ? totals([['u1', 500n], ['u2', 600n]], ['u2']) // u2's quote failed
        : totals([['u1', 501n], ['u2', 602n]]),
    );
    const svc = new RoomsLifecycleService(fakeDb([room]) as never, portfolio as never);

    clock(50); // the timer fires 50 ms after the bell
    expect(await svc.sweep()).toEqual({ waiting: true });
    expect(room.startedAt).toBeNull();
    expect(room.members[0].baselineEquityP).toBe(100n);

    clock(BELL_RETRY_MS + 50); // trading meanwhile can't count: no new read
    expect(await svc.sweep()).toEqual({ waiting: false });
    expect(portfolio.readBooks).toHaveBeenCalledTimes(1);
    expect(portfolio.priceBooks).toHaveBeenCalledTimes(2);
    const readAt = portfolio.reads[0].books.readAt;
    expect(+readAt).toBe(T0 + 50);
    expect(room.startedAt).toEqual(readAt);
    expect(room.members.map((m) => [m.baselineEquityP, +m.baselineAt])).toEqual([
      [501n, T0 + 50],
      [602n, T0 + 50],
    ]);
    // Done: a later sweep reads nothing.
    expect(await svc.sweep()).toEqual({ waiting: false });
    expect(portfolio.readBooks).toHaveBeenCalledTimes(1);
  });

  it('the final bell settles for the last known prices after waiting, with credits only to the bell', async () => {
    const warn = quiet();
    const b1 = at(-7_200_000);
    const b2 = at(-3_600_000);
    const room: FakeRoom = {
      id: 'r2',
      isTournament: true,
      startsAt: b1,
      endsAt: at(0),
      startedAt: b1,
      finalizedAt: null,
      members: [member('m1', 'u1', b1), member('m2', 'u2', b2)],
    };
    const portfolio = fakePortfolio(() => totals([['u1', 700n], ['u2', 800n]], ['u1']));
    // Credits read with the books: u2's first one came before u2's baseline.
    portfolio.credits.set('u1', [{ amountP: 10n, createdAt: at(-60_000) }]);
    portfolio.credits.set('u2', [
      { amountP: 5n, createdAt: at(-5_000_000) },
      { amountP: 20n, createdAt: at(-60_000) },
    ]);
    const svc = new RoomsLifecycleService(fakeDb([room]) as never, portfolio as never);

    clock(50);
    expect(await svc.sweep()).toEqual({ waiting: true });
    expect(portfolio.reads[0].since).toEqual(b1); // the earliest baseline
    clock(FRESH_PRICE_WAIT_MS - 1_000);
    expect(await svc.sweep()).toEqual({ waiting: true });
    expect(room.finalizedAt).toBeNull();
    expect(warn).not.toHaveBeenCalled();

    clock(FRESH_PRICE_WAIT_MS + 100);
    expect(await svc.sweep()).toEqual({ waiting: false });
    expect(portfolio.readBooks).toHaveBeenCalledTimes(1);
    expect(+room.finalizedAt!).toBe(T0 + 50); // as of the bell's read
    expect(room.members.map((m) => [m.finalEquityP, m.finalCreditsP])).toEqual([
      [700n, 10n],
      [800n, 20n],
    ]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('last known price'));
  });

  it('the final bell waits for the opening one; both in one sweep after a long outage', async () => {
    quiet();
    const room: FakeRoom = {
      id: 'r3',
      isTournament: true,
      startsAt: at(-7_200_000),
      endsAt: at(-3_600_000),
      startedAt: null,
      finalizedAt: null,
      members: [member('m1', 'u1', at(-86_400_000))],
    };
    let fresh = false;
    const portfolio = fakePortfolio(() =>
      fresh ? totals([['u1', 900n]]) : totals([['u1', 900n]], [], ['u1']),
    );
    const svc = new RoomsLifecycleService(fakeDb([room]) as never, portfolio as never);

    clock(0);
    expect(await svc.sweep()).toEqual({ waiting: true });
    expect(portfolio.readBooks).toHaveBeenCalledTimes(1); // the start only
    expect(room.finalizedAt).toBeNull();

    fresh = true;
    clock(BELL_RETRY_MS);
    expect(await svc.sweep()).toEqual({ waiting: false });
    expect(room.startedAt).not.toBeNull();
    expect(room.finalizedAt).not.toBeNull();
    // The end bell counted credits from the new baseline.
    expect(portfolio.reads.map((r) => r.since)).toEqual([undefined, room.startedAt]);
    expect(room.members[0].finalEquityP).toBe(900n);
  });

  it('a member who left before the claim is skipped, not an error', async () => {
    quiet();
    const room: FakeRoom = {
      id: 'r4',
      isTournament: true,
      startsAt: at(-7_200_000),
      endsAt: at(0),
      startedAt: at(-7_200_000),
      finalizedAt: null,
      members: [member('m1', 'u1', at(-7_200_000)), member('m2', 'u2', at(-7_200_000))],
    };
    const portfolio = fakePortfolio(() => {
      room.members.pop(); // u2 leaves while the books are priced
      return totals([['u1', 1n], ['u2', 2n]]);
    });
    const svc = new RoomsLifecycleService(fakeDb([room]) as never, portfolio as never);
    clock(50);
    expect(await svc.sweep()).toEqual({ waiting: false });
    expect(room.finalizedAt).not.toBeNull();
    expect(room.members.map((m) => m.finalEquityP)).toEqual([1n]);
  });

  it('the next sweep is set for the next bell, at most a minute away (15 s while a bell waits)', async () => {
    const rooms: FakeRoom[] = [];
    const svc = new RoomsLifecycleService(fakeDb(rooms) as never, {} as never);
    expect(await svc.nextDelay(false, T0)).toBe(SWEEP_INTERVAL_MS);
    expect(await svc.nextDelay(true, T0)).toBe(BELL_RETRY_MS);
    rooms.push({
      id: 'r5',
      isTournament: true,
      startsAt: at(20_000),
      endsAt: at(40_000),
      startedAt: null,
      finalizedAt: null,
      members: [],
    });
    expect(await svc.nextDelay(false, T0)).toBe(20_050);
    rooms[0].startedAt = at(20_000);
    expect(await svc.nextDelay(false, T0 + 20_000)).toBe(20_050); // the end
    expect(await svc.nextDelay(true, T0 + 20_000)).toBe(BELL_RETRY_MS);
    rooms[0].finalizedAt = at(40_000);
    expect(await svc.nextDelay(false, T0 + 40_000)).toBe(SWEEP_INTERVAL_MS);
  });
});

// ─── Rooms: the join gate, the shared valuation, the frozen flag ─────────

describe('RoomsService', () => {
  const badges = { badgeTagsFor: async () => new Map<string, string>() };

  it('refuses a join whose baseline took it past the start bell', async () => {
    const startsAt = at(0);
    jest.useFakeTimers({ now: T0 - 1_000, doNotFake: ['nextTick', 'setImmediate'] });
    const create = jest.fn();
    const prisma = {
      roomMember: { findUnique: async () => null, create, count: async () => 1 },
      $transaction: async (fn: (tx: object) => Promise<unknown>) =>
        fn({ $executeRaw: async () => 1, roomMember: { create, count: async () => 1 } }),
    };
    const portfolio = {
      computeTotalsP: async () => {
        jest.setSystemTime(T0 + 1_000); // a slow quote at peak
        return { totalEquityP: 100n };
      },
    };
    const svc = new RoomsService(prisma as never, portfolio as never, badges as never);
    const room = {
      id: 'r1',
      isTournament: true,
      startsAt,
      maxMembers: 0,
      _count: { members: 1 },
    };
    await expect((svc as any).joinInternal('u9', room)).rejects.toBeInstanceOf(BadRequestException);
    expect(create).not.toHaveBeenCalled();
  });

  const detailRoom = (overrides: Partial<FakeRoom> = {}, members?: FakeMember[]) => ({
    id: 'r1',
    code: 'ABCDEF',
    name: 'Room',
    description: null,
    ownerId: 'u1',
    owner: { id: 'u1', displayName: 'Owner' },
    isPublic: true,
    isTournament: true,
    startsAt: at(-7_200_000),
    endsAt: at(3_600_000),
    maxMembers: 0,
    createdAt: at(-86_400_000),
    startedAt: at(-7_200_000),
    finalizedAt: null,
    ...overrides,
    members: (members ?? [member('m1', 'u1', at(-7_200_000)), member('m2', 'u2', at(-7_200_000))]).map(
      (m) => ({ ...m, joinedAt: at(-86_400_000), user: { id: m.userId, displayName: m.userId } }),
    ),
  });

  it('viewers share a room’s valuation for 15 s; a membership change or expiry values it again', async () => {
    jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'setImmediate'] });
    let room = detailRoom();
    const computeTotalsForUsersP = jest.fn(async (ids: string[]) =>
      new Map(ids.map((id) => [id, { totalEquityP: 150n }])),
    );
    const prisma = {
      room: { findUnique: async () => room },
      walletCredit: { findMany: async () => [] },
    };
    const svc = new RoomsService(
      prisma as never,
      { computeTotalsForUsersP } as never,
      badges as never,
    );
    const a = await svc.getDetail('r1', 'u1');
    const b = await svc.getDetail('r1', 'u2');
    expect(computeTotalsForUsersP).toHaveBeenCalledTimes(1);
    expect(a.leaderboard.find((r) => r.isYou)!.userId).toBe('u1');
    expect(b.leaderboard.find((r) => r.isYou)!.userId).toBe('u2');
    expect(a.leaderboard[0].returnPct).toBe(50);

    room = detailRoom({}, [member('m1', 'u1', at(-7_200_000))]); // u2 left
    await svc.getDetail('r1', 'u1');
    expect(computeTotalsForUsersP).toHaveBeenCalledTimes(2);

    jest.setSystemTime(T0 + ROOM_VALUATION_TTL_MS + 1);
    await svc.getDetail('r1', 'u1');
    expect(computeTotalsForUsersP).toHaveBeenCalledTimes(3);
  });

  describe('handing a room over', () => {
    const db = (ownerId: string, members: string[]) => {
      const state = { ownerId, members: [...members], locks: 0 };
      const tx = {
        $queryRaw: async () => {
          state.locks += 1;
          return [{ ownerId: state.ownerId }];
        },
        roomMember: {
          findUnique: async ({ where }: { where: { roomId_userId: { userId: string } } }) =>
            state.members.includes(where.roomId_userId.userId) ? { id: 'm' } : null,
          deleteMany: async ({ where }: { where: { userId: string } }) => {
            const before = state.members.length;
            state.members = state.members.filter((u) => u !== where.userId);
            return { count: before - state.members.length };
          },
        },
        room: {
          update: async ({ data }: { data: { ownerId: string } }) => {
            state.ownerId = data.ownerId;
            return {};
          },
        },
      };
      const prisma = { $transaction: async (fn: (t: typeof tx) => Promise<unknown>) => fn(tx) };
      return { state, svc: new RoomsService(prisma as never, {} as never, badges as never) };
    };

    it('the host hands over to a member, stays in, and can then leave', async () => {
      const { state, svc } = db('u1', ['u1', 'u2']);
      await expect(svc.leave('u1', 'r1')).rejects.toThrow('Hand the room to another member');
      await expect(svc.transferOwnership('u1', 'r1', 'u2')).resolves.toEqual({
        ok: true,
        ownerId: 'u2',
      });
      expect(state.ownerId).toBe('u2');
      expect(state.members).toEqual(['u1', 'u2']);
      await expect(svc.leave('u1', 'r1')).resolves.toEqual({ ok: true });
      expect(state.members).toEqual(['u2']);
      expect(state.locks).toBe(3); // every step locked the room row
    });

    it('refuses anyone but the host, the host themselves, a non-member, or no one', async () => {
      const { state, svc } = db('u1', ['u1', 'u2']);
      await expect(svc.transferOwnership('u2', 'r1', 'u2')).rejects.toThrow('Only the host');
      await expect(svc.transferOwnership('u1', 'r1', 'u1')).rejects.toThrow('already host');
      await expect(svc.transferOwnership('u1', 'r1', 'u3')).rejects.toThrow('no longer in this room');
      await expect(svc.transferOwnership('u1', 'r1', '  ')).rejects.toThrow('Choose the member');
      await expect(svc.transferOwnership('u1', 'r1', undefined)).rejects.toThrow('Choose the member');
      expect(state.ownerId).toBe('u1');
      await expect(svc.leave('u3', 'r1')).rejects.toThrow('not a member');
    });
  });

  it('shows "frozen" only once the final standings are stored', async () => {
    jest.useFakeTimers({ now: T0, doNotFake: ['nextTick', 'setImmediate'] });
    const computeTotalsForUsersP = jest.fn(async (ids: string[]) =>
      new Map(ids.map((id) => [id, { totalEquityP: 120n }])),
    );
    let room = detailRoom({ endsAt: at(-1_000) }); // ended, not captured yet
    const svc = new RoomsService(
      { room: { findUnique: async () => room }, walletCredit: { findMany: async () => [] } } as never,
      { computeTotalsForUsersP } as never,
      badges as never,
    );
    const live = await svc.getDetail('r1', 'u1');
    expect([live.phase, live.frozen]).toEqual(['ended', false]);
    expect(live.leaderboard[0].returnPct).toBe(20);

    const final = (m: FakeMember, e: bigint) => ({ ...m, finalEquityP: e, finalCreditsP: 0n });
    room = detailRoom({ endsAt: at(-1_000), finalizedAt: at(-1_000) }, [
      final(member('m1', 'u1', at(-7_200_000)), 130n),
      final(member('m2', 'u2', at(-7_200_000)), 110n),
    ]);
    jest.setSystemTime(T0 + ROOM_VALUATION_TTL_MS + 1);
    computeTotalsForUsersP.mockClear();
    const frozen = await svc.getDetail('r1', 'u1');
    expect(frozen.frozen).toBe(true);
    expect(computeTotalsForUsersP).not.toHaveBeenCalled();
    expect(frozen.leaderboard.map((r) => [r.userId, r.returnPct])).toEqual([
      ['u1', 30],
      ['u2', 10],
    ]);
  });
});
