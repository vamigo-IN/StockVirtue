/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-assignment, @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-unsafe-return, @typescript-eslint/no-unsafe-argument */
import {
  OrderProduct,
  OrderSide,
  OrderStatus,
  OrderType,
} from '@prisma/client';
import { OrdersService } from './orders.service';
import {
  productLabel,
  stopLimitProblem,
  stopSideProblem,
  wrongProductProblem,
} from './stop-loss-rules';

jest.mock('../notifications/notifications.service', () => ({
  NotificationsService: class {},
}));
jest.mock('../achievements/achievements.service', () => ({
  AchievementsService: class {},
}));

describe('stop-loss rules', () => {
  it('a sell stop sits below the price now, a buy stop above it', () => {
    expect(stopSideProblem(OrderSide.SELL, 95, 100)).toBeNull();
    expect(stopSideProblem(OrderSide.SELL, 100, 100)).toContain(
      'must be below the price now (₹100.00)',
    );
    expect(stopSideProblem(OrderSide.SELL, 1_305, 1_300)).toContain(
      '(₹1,300.00). To sell when the price rises, place a Limit order.',
    );
    expect(stopSideProblem(OrderSide.BUY, 105, 100)).toBeNull();
    expect(stopSideProblem(OrderSide.BUY, 99.5, 100)).toContain(
      'must be above the price now (₹100.00)',
    );
  });

  it('with no current price, the trigger is not judged', () => {
    expect(stopSideProblem(OrderSide.SELL, 105, null)).toBeNull();
    expect(stopSideProblem(OrderSide.SELL, 105, undefined)).toBeNull();
    expect(stopSideProblem(OrderSide.BUY, 95, 0)).toBeNull();
  });

  it('a stop-loss limit is no better than its trigger', () => {
    expect(stopLimitProblem(OrderSide.SELL, 95, 94.5)).toBeNull();
    expect(stopLimitProblem(OrderSide.SELL, 95, 95)).toBeNull();
    expect(stopLimitProblem(OrderSide.SELL, 95, 96)).toBe(
      'For a sell stop-loss limit, the limit price must be at or below the trigger (₹95.00).',
    );
    expect(stopLimitProblem(OrderSide.BUY, 105, 105.5)).toBeNull();
    expect(stopLimitProblem(OrderSide.BUY, 105, 104)).toContain(
      'at or above the trigger (₹105.00)',
    );
  });

  it('names products the way the app does', () => {
    expect(productLabel(OrderProduct.DELIVERY, true)).toBe('Delivery (CNC)');
    expect(productLabel(OrderProduct.DELIVERY, false)).toBe(
      'Carry forward (NRML)',
    );
    expect(productLabel(OrderProduct.INTRADAY, true)).toBe('Intraday (MIS)');
  });

  it('a sell under the other product says where the holding is', () => {
    expect(
      wrongProductProblem(
        OrderProduct.DELIVERY,
        [OrderProduct.INTRADAY],
        'RELIANCE',
        true,
      ),
    ).toBe(
      'You hold RELIANCE under Intraday (MIS), not Delivery (CNC). Choose Intraday (MIS) to sell it.',
    );
    expect(
      wrongProductProblem(
        OrderProduct.DELIVERY,
        [OrderProduct.DELIVERY],
        'RELIANCE',
        true,
      ),
    ).toBeNull();
    // Held nowhere: the engine's own refusal stands.
    expect(
      wrongProductProblem(OrderProduct.DELIVERY, [], 'RELIANCE', true),
    ).toBeNull();
  });
});

// ── Through the order service ────────────────────────────────────────────

type Row = Record<string, any>;

const RELIANCE = {
  token: '2885',
  symbol: 'RELIANCE-EQ',
  name: 'RELIANCE',
  exchange: 'NSE',
  instrumentType: '',
  lotSize: 1,
  rawLotSize: 1,
  tickSize: 0.05,
  isEquity: true,
  expiry: null,
  strike: null,
};

/** Placement past every check: the fake stops it at the transaction. */
class Placed extends Error {}

function setup(
  opts: {
    ltp?: number | null;
    positions?: Row[];
    runTransactions?: boolean;
  } = {},
) {
  const positions = opts.positions ?? [];
  const orders: Row[] = [];
  const prisma = {
    position: {
      findUnique: async ({ where }: Row) => {
        const k = where.userId_symboltoken_exchange_product;
        return (
          positions.find(
            (p) =>
              p.userId === k.userId &&
              p.symboltoken === k.symboltoken &&
              p.exchange === k.exchange &&
              p.product === k.product,
          ) ?? null
        );
      },
    },
    order: {
      findUnique: async ({ where }: Row) =>
        orders.find((o) => o.id === where.id) ?? null,
    },
    $queryRaw: async () => [],
    // Placement is stopped here once its checks have passed. modify()
    // checks a moved stop inside its transaction, before touching money.
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
      if (!opts.runTransactions) throw new Placed();
      return fn(prisma);
    },
  };
  const ltp = opts.ltp === undefined ? 1_300 : opts.ltp;
  const service = new OrdersService(
    prisma as any,
    { getInstrument: () => RELIANCE } as any,
    {} as any,
    { getForUpdate: async () => ({}) } as any,
    {} as any,
    { tradingHalted: () => false } as any,
    {} as any,
    { getCachedHolidayDates: () => new Set<string>() } as any,
    {
      price: () => (ltp === null ? null : { ltp, at: Date.now() }),
    } as any,
  );
  return { service, orders };
}

const held = (product: OrderProduct, quantity = 10): Row => ({
  userId: 'u1',
  symboltoken: '2885',
  exchange: 'NSE',
  product,
  quantity,
  reservedQty: 0,
});

const sellStop = (over: Row = {}) => ({
  userId: 'u1',
  symbol: 'RELIANCE',
  exchange: 'NSE' as const,
  side: OrderSide.SELL,
  quantity: 10,
  type: OrderType.STOP_LOSS,
  product: OrderProduct.DELIVERY,
  triggerPrice: 1_250,
  ...over,
});

describe('stop-loss orders in the engine', () => {
  beforeEach(() => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'queueMicrotask'] });
    // Tue 20 Oct 2026, 11:00 IST: the market is open.
    jest.setSystemTime(new Date('2026-10-20T05:30:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('takes a sell stop below the price', async () => {
    const { service } = setup({ positions: [held(OrderProduct.DELIVERY)] });
    await expect(service.place(sellStop())).rejects.toBeInstanceOf(Placed);
  });

  it('refuses a sell stop at or above the price (it would fire at once)', async () => {
    const { service } = setup({ positions: [held(OrderProduct.DELIVERY)] });
    await expect(
      service.place(sellStop({ triggerPrice: 1_310 })),
    ).rejects.toThrow('must be below the price now (₹1,300.00)');
    await expect(
      service.place(sellStop({ triggerPrice: 1_300 })),
    ).rejects.toThrow('must be below the price now');
  });

  it('refuses a buy stop at or below the price', async () => {
    const { service } = setup();
    await expect(
      service.place(sellStop({ side: OrderSide.BUY, triggerPrice: 1_250 })),
    ).rejects.toThrow('must be above the price now (₹1,300.00)');
    await expect(
      service.place(sellStop({ side: OrderSide.BUY, triggerPrice: 1_350 })),
    ).rejects.toBeInstanceOf(Placed);
  });

  it('with the market shut (no live price) leaves the trigger to the app', async () => {
    const { service } = setup({
      ltp: null,
      positions: [held(OrderProduct.DELIVERY)],
    });
    await expect(
      service.place(sellStop({ triggerPrice: 1_310 })),
    ).rejects.toBeInstanceOf(Placed);
  });

  it('refuses a sell stop-loss limit whose limit is above its trigger', async () => {
    const { service } = setup({
      ltp: null,
      positions: [held(OrderProduct.DELIVERY)],
    });
    const slLimit = (limitPrice: number) =>
      sellStop({ type: OrderType.STOP_LOSS_LIMIT, limitPrice });
    await expect(service.place(slLimit(1_260))).rejects.toThrow(
      'the limit price must be at or below the trigger (₹1,250.00)',
    );
    await expect(service.place(slLimit(1_245))).rejects.toBeInstanceOf(Placed);
  });

  it('a sell under the wrong product says where the shares are', async () => {
    const { service } = setup({ positions: [held(OrderProduct.INTRADAY)] });
    await expect(service.place(sellStop())).rejects.toThrow(
      'You hold RELIANCE under Intraday (MIS), not Delivery (CNC). Choose Intraday (MIS) to sell it.',
    );
    // The same for a market sell.
    await expect(
      service.place(sellStop({ type: OrderType.MARKET })),
    ).rejects.toThrow('Choose Intraday (MIS) to sell it.');
    // Under the right one it goes ahead.
    await expect(
      service.place(sellStop({ product: OrderProduct.INTRADAY })),
    ).rejects.toBeInstanceOf(Placed);
  });

  it('held under neither: the engine refuses it as before', async () => {
    const { service } = setup();
    await expect(service.place(sellStop())).rejects.toBeInstanceOf(Placed);
  });

  it('a stop moved to the wrong side is refused', async () => {
    const { service, orders } = setup({
      positions: [held(OrderProduct.DELIVERY)],
      runTransactions: true,
    });
    orders.push({
      id: 'o1',
      userId: 'u1',
      status: OrderStatus.PENDING,
      type: OrderType.STOP_LOSS,
      side: OrderSide.SELL,
      exchange: 'NSE',
      symboltoken: '2885',
      quantity: 10,
      shortIntent: false,
      limitPriceP: null,
      triggerPriceP: 125_000n,
    });
    await expect(
      service.modify('u1', 'o1', { triggerPrice: 1_320 }),
    ).rejects.toThrow('must be below the price now (₹1,300.00)');
  });
});
