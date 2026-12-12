/* eslint-disable @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-call, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument, @typescript-eslint/require-await */
// Local only (PGlite on :15433, all migrations applied): NSE moves a held
// stock from EQ to BE and renumbers its token; the holding, its history and
// its pending orders follow it, and it can be sold by name afterwards.
process.env.DATABASE_URL =
  'postgresql://postgres:postgres@127.0.0.1:15433/postgres?sslmode=disable';
process.env.DATABASE_POOL_MAX = '4';

import { Logger } from '@nestjs/common';
import {
  OrderProduct,
  OrderSide,
  OrderStatus,
  OrderType,
} from '@prisma/client';
import { ScripMasterService } from '../market/scrip-master.service';
import { PnlService } from '../pnl/pnl.service';
import { PrismaService } from '../prisma/prisma.service';
import { WalletService } from '../wallet/wallet.service';
import { ListingMovesService, MAX_LISTING_MOVES } from './listing-moves.service';
import { OrdersService } from './orders.service';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));
jest.mock('../common/market-hours', () => ({
  ...jest.requireActual('../common/market-hours'),
  isMarketOpen: () => true,
}));

const row = (
  token: string,
  symbol: string,
  name: string,
  exch_seg = 'NSE',
) => ({
  token,
  symbol,
  name,
  expiry: '',
  strike: '-1.000000',
  lotsize: '1',
  instrumenttype: '',
  exch_seg,
  tick_size: '5.000000',
});

const BEFORE = [
  row('13522', 'NECCLTD-EQ', 'NECCLTD'),
  row('2885', 'RELIANCE-EQ', 'RELIANCE'),
];
// The warrants first: a lookup by name must still find the shares.
const AFTER = [
  row('13600', 'NECCLTD-W1', 'NECCLTD'),
  row('13533', 'NECCLTD-BE', 'NECCLTD'),
  row('2885', 'RELIANCE-EQ', 'RELIANCE'),
];

describe('ScripMasterService.movedTo', () => {
  const sm = new ScripMasterService();
  const load = (rows: ReturnType<typeof row>[]) =>
    (sm as any).indexInstruments(rows);

  it('is null before the master loads, and for a listed token', () => {
    expect(sm.movedTo('NSE', '13522', 'NECCLTD')).toBeNull();
    load(BEFORE);
    expect(sm.movedTo('NSE', '13522', 'NECCLTD')).toBeNull();
    expect(sm.movedTo('NSE', '2885', 'RELIANCE')).toBeNull();
  });

  it('finds the one share listing under the name once the token is gone', () => {
    load(AFTER);
    expect(sm.movedTo('NSE', '13522', 'NECCLTD')?.symbol).toBe('NECCLTD-BE');
    expect(sm.movedTo('NSE', '13522', 'neccltd')?.token).toBe('13533');
  });

  it('is null for suspended shares, two share listings, or F&O', () => {
    load([...AFTER, row('13700', 'NECCLTD-SM', 'NECCLTD')]);
    expect(sm.movedTo('NSE', '13522', 'NECCLTD')).toBeNull();
    load(AFTER.filter((r) => r.name !== 'NECCLTD'));
    expect(sm.movedTo('NSE', '13522', 'NECCLTD')).toBeNull();
    load(AFTER);
    expect(sm.movedTo('NFO', '13522', 'NECCLTD')).toBeNull();
  });

  it('follows the shares when their old token now lists another company', () => {
    load([...AFTER, row('13522', 'OTHERCO-EQ', 'OTHERCO')]);
    expect(sm.movedTo('NSE', '13522', 'NECCLTD')?.token).toBe('13533');
  });

  it('resolves a name to its share listing before its warrants', () => {
    load(AFTER);
    expect(sm.getInstrument('NECCLTD', 'NSE')?.symbol).toBe('NECCLTD-BE');
    expect(sm.getEquity('NECCLTD', 'NSE')?.symbol).toBe('NECCLTD-BE');
  });

  it('tells listeners about each load', () => {
    const seen: number[] = [];
    const stop = sm.onLoaded(() => seen.push(1));
    jest.spyOn(sm as any, 'loadRaw').mockResolvedValue(AFTER);
    return (sm as any)
      .load()
      .then(() => {
        stop();
        return (sm as any).load();
      })
      .then(() => expect(seen).toEqual([1]));
  });
});

describe('Moving holdings to their new listing (PGlite)', () => {
  let prisma: PrismaService;
  let sm: ScripMasterService;
  let orders: OrdersService;
  let pnl: PnlService;
  let moves: ListingMovesService;
  const watcher = { track: jest.fn(), untrack: jest.fn() };
  const ltp = new Map<string, number>();
  const users: Record<string, string> = {};
  let day = 0;

  /** A fill at its own time, so P&L replays the fills in order. */
  const place = async (input: Record<string, any>) => {
    const order = await orders.place({
      exchange: 'NSE',
      product: OrderProduct.DELIVERY,
      ...input,
    } as any);
    day += 1;
    const at = new Date(Date.UTC(2026, 10, day, 5));
    await prisma.order.update({
      where: { id: order.id },
      data: {
        createdAt: at,
        ...(order.status === OrderStatus.FILLED ? { filledAt: at } : {}),
      },
    });
    return order;
  };
  const positionsOf = (who: string) =>
    prisma.position.findMany({
      where: { userId: users[who] },
      orderBy: { symboltoken: 'asc' },
    });

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    prisma = new PrismaService();
    await prisma.$connect();
    // A rerun on the same in-memory database starts from nothing.
    const old = { user: { displayName: { startsWith: 'moves-' } } };
    await prisma.order.deleteMany({ where: old });
    await prisma.position.deleteMany({ where: old });
    await prisma.wallet.deleteMany({ where: old });
    await prisma.user.deleteMany({
      where: { displayName: { startsWith: 'moves-' } },
    });
    for (const who of ['A', 'B', 'D', 'E']) {
      const u = await prisma.user.create({
        data: { displayName: `moves-${who}` },
      });
      users[who] = u.id;
    }
    sm = new ScripMasterService();
    (sm as any).indexInstruments(BEFORE);
    const smartapi = {
      getLtp: async ({ symboltoken }: { symboltoken: string }) => ({
        ltp: ltp.get(symboltoken) ?? 0,
      }),
      getMultiQuote: async () => [],
    };
    orders = new OrdersService(
      prisma,
      sm,
      smartapi as any,
      new WalletService(prisma),
      { notifyOrderFilled: async () => undefined } as any,
      { tradingHalted: () => false } as any,
      { evaluate: async () => undefined } as any,
      { getCachedHolidayDates: () => [] } as any,
    );
    pnl = new PnlService(prisma);
    moves = new ListingMovesService(prisma, sm, orders, watcher as any);
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('builds the books on NECCLTD-EQ', async () => {
    const buy = OrderSide.BUY;
    const sell = OrderSide.SELL;
    ltp.set('13522', 30);
    await place({ userId: users.A, symbol: 'NECCLTD', side: buy, quantity: 100 });
    ltp.set('13522', 32);
    await place({ userId: users.A, symbol: 'NECCLTD', side: sell, quantity: 50 });
    ltp.set('13522', 28.49);
    await place({ userId: users.A, symbol: 'NECCLTD', side: buy, quantity: 1950 });
    await place({
      userId: users.A,
      symbol: 'NECCLTD',
      side: sell,
      quantity: 500,
      type: OrderType.STOP_LOSS,
      triggerPrice: 25,
    });
    await place({
      userId: users.A,
      symbol: 'NECCLTD',
      side: sell,
      quantity: 300,
      type: OrderType.LIMIT,
      limitPrice: 35,
    });
    await place({
      userId: users.A,
      symbol: 'NECCLTD',
      side: buy,
      quantity: 100,
      type: OrderType.LIMIT,
      limitPrice: 20,
    });
    await place({ userId: users.B, symbol: 'NECCLTD', side: buy, quantity: 100 });
    await place({
      userId: users.D,
      symbol: 'NECCLTD',
      side: buy,
      quantity: 10,
      type: OrderType.LIMIT,
      limitPrice: 20,
    });
    ltp.set('2885', 1500);
    await place({ userId: users.E, symbol: 'RELIANCE', side: buy, quantity: 5 });

    const [a] = await positionsOf('A');
    expect(a).toMatchObject({
      symboltoken: '13522',
      tradingsymbol: 'NECCLTD-EQ',
      quantity: 2000,
      reservedQty: 800,
    });
  });

  let before: { realizedGrossP: bigint; chargesP: bigint; avgPriceP: bigint };

  it('moves the holding, its history and its pending orders', async () => {
    const report0 = await pnl.allTime(users.A, {
      prices: new Map([['NSE:13522', 2600n]]),
    });
    const [a0] = await positionsOf('A');
    before = {
      realizedGrossP: report0.realizedGrossP,
      chargesP: report0.chargesP,
      avgPriceP: a0.avgPriceP,
    };

    // NSE moves NECCLTD to BE, as Angel's master shows the next morning.
    (sm as any).indexInstruments(AFTER);
    ltp.set('13533', 26);
    // B buys the new listing before the move runs: two rows, kept apart.
    await place({ userId: users.B, symbol: 'NECCLTD', side: OrderSide.BUY, quantity: 10 });

    const report = await moves.run();
    expect(report).toEqual({ listings: 1, positions: 1, orders: 4, kept: 1 });

    const [a] = await positionsOf('A');
    expect(a).toMatchObject({
      symboltoken: '13533',
      tradingsymbol: 'NECCLTD-BE',
      symbol: 'NECCLTD',
      quantity: 2000,
      reservedQty: 800,
      avgPriceP: before.avgPriceP,
    });
    const aOrders = await prisma.order.findMany({
      where: { userId: users.A },
      orderBy: { createdAt: 'asc' },
    });
    expect(aOrders.every((o) => o.symboltoken === '13533')).toBe(true);
    // Fills keep what they traded as; pending orders trade on the new one.
    expect(
      aOrders.map((o) => [o.status, o.tradingsymbol]),
    ).toEqual([
      [OrderStatus.FILLED, 'NECCLTD-EQ'],
      [OrderStatus.FILLED, 'NECCLTD-EQ'],
      [OrderStatus.FILLED, 'NECCLTD-EQ'],
      [OrderStatus.PENDING, 'NECCLTD-BE'],
      [OrderStatus.PENDING, 'NECCLTD-BE'],
      [OrderStatus.PENDING, 'NECCLTD-BE'],
    ]);

    // B holds both: nothing of B's moved.
    expect(
      (await positionsOf('B')).map((p) => [p.symboltoken, p.quantity]),
    ).toEqual([
      ['13522', 100],
      ['13533', 10],
    ]);
    // D had only a pending buy: it moved.
    const [d] = await prisma.order.findMany({ where: { userId: users.D } });
    expect(d).toMatchObject({ symboltoken: '13533', status: OrderStatus.PENDING });
    // E's RELIANCE is untouched.
    const [e] = await positionsOf('E');
    expect(e.symboltoken).toBe('2885');

    // The watcher follows the four moved orders to the new token.
    const movedIds = [...aOrders.slice(3).map((o) => o.id), d.id].sort();
    expect(watcher.untrack.mock.calls.map((c) => c[0]).sort()).toEqual(movedIds);
    expect(
      watcher.track.mock.calls.every((c) => c[0].symboltoken === '13533'),
    ).toBe(true);
    expect(watcher.track).toHaveBeenCalledTimes(4);
  });

  it('keeps the P&L history whole', async () => {
    const report = await pnl.allTime(users.A, {
      prices: new Map([['NSE:13533', 2600n]]),
    });
    expect(report.realizedGrossP).toBe(before.realizedGrossP);
    expect(report.chargesP).toBe(before.chargesP);
    expect(report.positions.map((p) => [p.key, p.reconciled])).toEqual([
      ['NSE|13533|DELIVERY', true],
    ]);
  });

  it('sells the moved holding by name at the new listing price', async () => {
    const sale = await place({
      userId: users.A,
      symbol: 'NECCLTD',
      side: OrderSide.SELL,
      quantity: 1000,
    });
    expect(sale).toMatchObject({
      status: OrderStatus.FILLED,
      symboltoken: '13533',
      tradingsymbol: 'NECCLTD-BE',
      fillPriceP: 2600n,
    });
    const [a] = await positionsOf('A');
    expect(a).toMatchObject({ quantity: 1000, reservedQty: 800 });
    const report = await pnl.allTime(users.A, {
      prices: new Map([['NSE:13533', 2600n]]),
    });
    expect(report.positions.every((p) => p.reconciled)).toBe(true);
    expect(report.realizedGrossP).toBe(
      before.realizedGrossP + (2600n - before.avgPriceP) * 1000n,
    );
  });

  it('does nothing more on the next load', async () => {
    watcher.track.mockClear();
    const report = await moves.run();
    expect(report).toEqual({ listings: 1, positions: 0, orders: 0, kept: 1 });
    expect(watcher.track).not.toHaveBeenCalled();
  });

  it('moves nothing when too many listings look moved', async () => {
    const many = Array.from({ length: MAX_LISTING_MOVES + 1 }, () => ({
      exchange: 'NSE',
      token: 'x',
      name: 'X',
      to: { symbol: 'X-BE' },
    }));
    jest.spyOn(moves as any, 'findMoves').mockResolvedValueOnce(many);
    const error = jest
      .spyOn(Logger.prototype, 'error')
      .mockImplementation(() => undefined);
    const spy = jest.spyOn(orders, 'moveToListing');
    expect(await moves.run()).toEqual({
      listings: 0,
      positions: 0,
      orders: 0,
      kept: 0,
    });
    expect(spy).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
  });
});
