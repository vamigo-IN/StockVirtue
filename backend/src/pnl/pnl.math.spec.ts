import { computeFees, feeSegmentFor } from '../common/fees';
import { valuePosition } from '../common/valuation';
import {
  computePnl,
  fillPnls,
  PnlFill,
  positionKey,
  priceKey,
  replayPosition,
  StoredPosition,
  unrealizedPnlP,
} from './pnl.math';

const R = 100n; // paise per rupee
const rupees = (r: number) => BigInt(Math.round(r * 100));
const T0 = Date.UTC(2026, 11, 1, 4, 0); // Tue 1 Dec 2026, 09:30 IST
const at = (minutes: number) => new Date(T0 + minutes * 60_000);

interface Contract {
  exchange: string;
  symboltoken: string;
  symbol: string;
  tradingsymbol: string;
}
const RELIANCE: Contract = {
  exchange: 'NSE',
  symboltoken: '2885',
  symbol: 'RELIANCE',
  tradingsymbol: 'RELIANCE-EQ',
};
const NIFTY_FUT: Contract = {
  exchange: 'NFO',
  symboltoken: '35001',
  symbol: 'NIFTY',
  tradingsymbol: 'NIFTY29DEC26FUT',
};
const NIFTY_CE: Contract = {
  exchange: 'NFO',
  symboltoken: '40001',
  symbol: 'NIFTY',
  tradingsymbol: 'NIFTY29DEC2626000CE',
};
const GOLDM: Contract = {
  exchange: 'MCX',
  symboltoken: '575011',
  symbol: 'GOLDM',
  tradingsymbol: 'GOLDM04DEC26FUT',
};

let seq = 0;
/** A fill charged exactly as the engine charges it (computeFees). */
function fill(
  c: Contract,
  side: 'BUY' | 'SELL',
  quantity: number,
  price: number,
  minute: number,
  product = 'DELIVERY',
  over: Partial<PnlFill> = {},
): PnlFill {
  const fillPriceP = rupees(price);
  const feesP = computeFees({
    side,
    exchange: c.exchange,
    notionalP: fillPriceP * BigInt(quantity),
    intraday: product === 'INTRADAY',
    segment: feeSegmentFor(c.exchange, c.tradingsymbol),
  }).total;
  return {
    id: `f${++seq}`,
    side,
    quantity,
    fillPriceP,
    feesP,
    filledAt: at(minute),
    product,
    ...c,
    ...over,
  };
}

const sumFees = (fills: PnlFill[]) => fills.reduce((s, f) => s + f.feesP, 0n);

describe('replay: the order engine’s weighted-average cost', () => {
  it('closes part of a long at the weighted average, keeps the rest open', () => {
    const { effects, state } = replayPosition([
      fill(RELIANCE, 'BUY', 10, 100, 0),
      fill(RELIANCE, 'BUY', 10, 110, 1),
      fill(RELIANCE, 'SELL', 15, 120, 2),
    ]);
    expect(effects[2]).toMatchObject({
      closedQty: 15,
      direction: 'long',
      entryPriceP: rupees(105),
      grossP: rupees(225),
    });
    expect(state).toEqual({ quantity: 5, avgPriceP: rupees(105) });
  });

  it('rounds the average down to whole paise, like the engine', () => {
    const { effects } = replayPosition([
      fill(RELIANCE, 'BUY', 1, 100.01, 0),
      fill(RELIANCE, 'BUY', 2, 100.02, 1),
      fill(RELIANCE, 'SELL', 3, 100.03, 2),
    ]);
    expect(effects[2].entryPriceP).toBe(10001n); // 30005 / 3, rounded down
    expect(effects[2].grossP).toBe(6n);
  });

  it('a short (legacy) books (entry − exit) × qty when covered, in parts', () => {
    const { effects, state } = replayPosition([
      fill(NIFTY_FUT, 'SELL', 75, 200, 0),
      fill(NIFTY_FUT, 'SELL', 75, 210, 1),
      fill(NIFTY_FUT, 'BUY', 75, 190, 2),
    ]);
    expect(effects[2]).toMatchObject({
      direction: 'short',
      closedQty: 75,
      entryPriceP: rupees(205),
      grossP: rupees(15 * 75),
    });
    expect(state).toEqual({ quantity: -75, avgPriceP: rupees(205) });
  });

  it('reverses: a flat position starts a fresh average; a fill through zero opens the rest at its price', () => {
    const { effects, state } = replayPosition([
      fill(RELIANCE, 'BUY', 10, 100, 0),
      fill(RELIANCE, 'SELL', 10, 110, 1),
      fill(RELIANCE, 'BUY', 10, 200, 2),
      fill(RELIANCE, 'SELL', 15, 190, 3), // closes 10, opens a short of 5
      fill(RELIANCE, 'BUY', 5, 180, 4),
    ]);
    expect(effects.map((e) => e.grossP)).toEqual([
      0n,
      rupees(100),
      0n,
      rupees(-100),
      rupees(50), // the short of 5 at 190, covered at 180
    ]);
    expect(effects[3]).toMatchObject({ closedQty: 10, quantityAfter: -5 });
    expect(state.quantity).toBe(0);
  });

  it('matches what the engine books: gross − the closing fill’s charges', () => {
    const buy = fill(RELIANCE, 'BUY', 10, 1300, 0);
    const sell = fill(RELIANCE, 'SELL', 10, 1424, 1);
    const [, close] = replayPosition([buy, sell]).effects;
    // orders.service.ts: realized = (fill − avg) × qty − feesP
    expect(close.grossP - sell.feesP).toBe(
      (sell.fillPriceP - buy.fillPriceP) * 10n - sell.feesP,
    );
  });
});

describe('every instrument type, charges once', () => {
  it('equity intraday round trip: gross, then both legs’ charges, then net', () => {
    const fills = [
      fill(RELIANCE, 'BUY', 10, 1300, 0, 'INTRADAY'),
      fill(RELIANCE, 'SELL', 10, 1310, 60, 'INTRADAY'),
    ];
    const r = computePnl({ fills });
    expect(r.realizedGrossP).toBe(rupees(100));
    expect(r.chargesP).toBe(sumFees(fills));
    expect(r.chargesP > 0n).toBe(true);
    expect(r.realizedNetP).toBe(rupees(100) - sumFees(fills));
    expect(r.unrealizedP).toBe(0n);
    expect(r.netP).toBe(r.realizedNetP);
  });

  it('equity delivery and intraday on the same stock are separate positions', () => {
    const fills = [
      fill(RELIANCE, 'BUY', 10, 1300, 0, 'DELIVERY'),
      fill(RELIANCE, 'BUY', 10, 1290, 1, 'INTRADAY'),
      fill(RELIANCE, 'SELL', 10, 1295, 2, 'INTRADAY'),
    ];
    const r = computePnl({ fills });
    const byKey = new Map(r.positions.map((p) => [p.product, p]));
    expect(byKey.get('INTRADAY')!.realizedGrossP).toBe(rupees(50));
    expect(byKey.get('DELIVERY')!.realizedGrossP).toBe(0n);
    expect(byKey.get('DELIVERY')!.quantity).toBe(10);
    // Charges stay with the fills' own position, never shared.
    expect(byKey.get('DELIVERY')!.chargesP).toBe(fills[0].feesP);
    expect(byKey.get('INTRADAY')!.chargesP).toBe(
      fills[1].feesP + fills[2].feesP,
    );
  });

  it('index futures: P&L on the whole lot quantity', () => {
    const fills = [
      fill(NIFTY_FUT, 'BUY', 75, 25_000, 0),
      fill(NIFTY_FUT, 'SELL', 75, 25_100, 30),
    ];
    const r = computePnl({ fills });
    expect(r.realizedGrossP).toBe(100n * R * 75n); // ₹7,500 on one lot
    expect(r.realizedNetP).toBe(100n * R * 75n - sumFees(fills));
  });

  it('options: premium in, premium out, flat brokerage on each leg', () => {
    const fills = [
      fill(NIFTY_CE, 'BUY', 75, 100, 0),
      fill(NIFTY_CE, 'SELL', 75, 80, 30),
    ];
    const r = computePnl({ fills });
    expect(r.realizedGrossP).toBe(rupees(-1_500));
    expect(r.chargesP).toBe(sumFees(fills));
    expect(r.realizedNetP).toBe(rupees(-1_500) - sumFees(fills));
  });

  it('MCX by the unit: one unit is the quoted quantity', () => {
    const fills = [
      fill(GOLDM, 'BUY', 2, 160_000, 0),
      fill(GOLDM, 'SELL', 2, 161_000, 30),
    ];
    const r = computePnl({ fills });
    expect(r.realizedGrossP).toBe(1_000n * R * 2n);
    expect(r.chargesP).toBe(sumFees(fills));
  });

  it('a covered short counts its charges once, like a long', () => {
    const fills = [
      fill(NIFTY_FUT, 'SELL', 75, 200, 0),
      fill(NIFTY_FUT, 'BUY', 75, 190, 1),
    ];
    const r = computePnl({ fills });
    expect(r.realizedGrossP).toBe(rupees(750));
    expect(r.realizedNetP).toBe(rupees(750) - sumFees(fills));
  });

  it('the parts always add up, and per fill they add up to the total', () => {
    const fills = [
      fill(RELIANCE, 'BUY', 10, 1300, 0),
      fill(RELIANCE, 'SELL', 4, 1350, 1),
      fill(NIFTY_FUT, 'BUY', 150, 25_000, 2),
      fill(NIFTY_FUT, 'SELL', 75, 24_900, 3),
      fill(GOLDM, 'BUY', 3, 160_000, 4),
      fill(GOLDM, 'SELL', 1, 162_000, 5),
    ];
    const prices = new Map([
      [priceKey(RELIANCE), rupees(1_400)],
      [priceKey(NIFTY_FUT), rupees(25_050)],
      [priceKey(GOLDM), rupees(159_000)],
    ]);
    const r = computePnl({ fills, prices });
    expect(r.chargesP).toBe(sumFees(fills));
    expect(r.realizedNetP).toBe(r.realizedGrossP - r.chargesP);
    expect(r.netP).toBe(r.realizedNetP + r.unrealizedP);
    const sum = (k: 'realizedGrossP' | 'chargesP' | 'unrealizedP') =>
      r.positions.reduce((s, p) => s + p[k], 0n);
    expect(sum('realizedGrossP')).toBe(r.realizedGrossP);
    expect(sum('chargesP')).toBe(r.chargesP);
    expect(sum('unrealizedP')).toBe(r.unrealizedP);
    // Trade history: each fill's own P&L adds up to the same totals.
    const perFill = [...fillPnls(fills).values()];
    expect(perFill.reduce((s, f) => s + f.realizedNetP, 0n)).toBe(
      r.realizedNetP,
    );
    expect(perFill.reduce((s, f) => s + f.chargesP, 0n)).toBe(r.chargesP);
    // Unrealised: RELIANCE 6 @ 1300 → 1400, NIFTY 75 @ 25000 → 25050,
    // GOLDM 2 @ 160000 → 159000.
    expect(r.unrealizedP).toBe(rupees(600) + rupees(50 * 75) + rupees(-2_000));
    expect(r.realizedPositions).toBe(3);
  });
});

describe('unrealised: one formula for every side', () => {
  it('is (last − average) × signed quantity, gross', () => {
    expect(unrealizedPnlP(10, rupees(100), rupees(110))).toBe(rupees(100));
    expect(unrealizedPnlP(-5, rupees(200), rupees(180))).toBe(rupees(100));
    expect(unrealizedPnlP(-5, rupees(200), rupees(220))).toBe(rupees(-100));
    expect(unrealizedPnlP(3, rupees(50), null)).toBe(0n);
  });

  it('agrees with the portfolio valuation for cash, margined and short', () => {
    const cases = [
      { quantity: 10, avgPriceP: rupees(100), marginP: 0n, leveraged: false },
      {
        quantity: 75,
        avgPriceP: rupees(26_000),
        marginP: rupees(234_000),
        leveraged: true,
      },
      { quantity: -5, avgPriceP: rupees(200), marginP: 0n, leveraged: false },
    ];
    for (const p of cases) {
      for (const ltp of [rupees(90), rupees(26_100), null]) {
        expect(unrealizedPnlP(p.quantity, p.avgPriceP, ltp)).toBe(
          valuePosition(p, ltp).unrealizedP,
        );
      }
    }
  });
});

describe('windows', () => {
  const day = { start: at(60).getTime(), end: at(60 * 8).getTime() };

  it('counts only closes and charges inside; earlier fills still set the average', () => {
    const before = fill(RELIANCE, 'BUY', 10, 100, 0);
    const earlySell = fill(RELIANCE, 'SELL', 4, 120, 30); // before the window
    const inside = [
      fill(RELIANCE, 'SELL', 4, 90, 120),
      fill(RELIANCE, 'BUY', 2, 95, 180),
    ];
    const after = fill(RELIANCE, 'SELL', 4, 200, 60 * 9); // after it
    const r = computePnl({
      fills: [before, earlySell, ...inside, after],
      window: day,
    });
    expect(r.realizedGrossP).toBe(rupees(-40)); // 4 × (90 − 100)
    expect(r.chargesP).toBe(sumFees(inside));
    expect(r.fills).toBe(2);
    // Open at the window's end: 4 left, then 2 more at 95.
    expect(r.positions[0]).toMatchObject({
      quantity: 4,
      avgPriceP: rupees(97.5),
      closedQuantity: 4,
    });
  });

  it('a window with no closes still carries its opening charges', () => {
    const buy = fill(RELIANCE, 'BUY', 10, 100, 120);
    const r = computePnl({ fills: [buy], window: day });
    expect(r.realizedGrossP).toBe(0n);
    expect(r.chargesP).toBe(buy.feesP);
    expect(r.realizedNetP).toBe(-buy.feesP);
    expect(r.realizedPositions).toBe(0);
  });

  it('a day and the days around it add up to all time', () => {
    const fills = [
      fill(RELIANCE, 'BUY', 10, 100, 0),
      fill(RELIANCE, 'SELL', 5, 110, 120),
      fill(RELIANCE, 'SELL', 5, 120, 60 * 10),
    ];
    const all = computePnl({ fills });
    const parts = [
      { start: null, end: day.start },
      day,
      { start: day.end, end: null },
    ].map((window) => computePnl({ fills, window }));
    expect(parts.reduce((s, p) => s + p.realizedGrossP, 0n)).toBe(
      all.realizedGrossP,
    );
    expect(parts.reduce((s, p) => s + p.chargesP, 0n)).toBe(all.chargesP);
  });
});

describe('stored positions (all time)', () => {
  const stored = (over: Partial<StoredPosition>): StoredPosition => ({
    ...RELIANCE,
    product: 'DELIVERY',
    quantity: 0,
    avgPriceP: 0n,
    realizedPnLP: 0n,
    ...over,
  });

  it('values the open quantity from the stored row and reconciles with it', () => {
    const buy = fill(RELIANCE, 'BUY', 10, 100, 0);
    const sell = fill(RELIANCE, 'SELL', 4, 120, 1);
    const booked = rupees(80) - sell.feesP;
    const r = computePnl({
      fills: [buy, sell],
      positions: [
        stored({ quantity: 6, avgPriceP: rupees(100), realizedPnLP: booked }),
      ],
      prices: new Map([[priceKey(RELIANCE), rupees(130)]]),
    });
    expect(r.positions[0]).toMatchObject({
      reconciled: true,
      realizedGrossP: rupees(80),
      unrealizedP: rupees(180),
      ltpP: rupees(130),
    });
    expect(r.chargesP).toBe(buy.feesP + sell.feesP);
  });

  it('rebuilds gross from the stored row when its opening fills are missing', () => {
    // A legacy row created without an opening order, then sold.
    const sell = fill(GOLDM, 'SELL', 10, 161_000, 1);
    const booked = 1_000n * R * 10n - sell.feesP;
    const r = computePnl({
      fills: [sell],
      positions: [
        {
          ...GOLDM,
          product: 'DELIVERY',
          quantity: 0,
          avgPriceP: rupees(160_000),
          realizedPnLP: booked,
        },
      ],
    });
    expect(r.positions[0].reconciled).toBe(false);
    // The engine's booked figure plus the charge it deducted: no double count.
    expect(r.realizedGrossP).toBe(1_000n * R * 10n);
    expect(r.chargesP).toBe(sell.feesP);
    expect(r.realizedNetP).toBe(booked);
  });

  it('keeps a stored row that has no fills at all', () => {
    const r = computePnl({
      fills: [],
      positions: [stored({ quantity: 0, realizedPnLP: rupees(500) })],
    });
    expect(r.realizedGrossP).toBe(rupees(500));
    expect(r.chargesP).toBe(0n);
  });

  it('skips flat rows that never did anything', () => {
    const r = computePnl({ fills: [], positions: [stored({})] });
    expect(r.positions).toHaveLength(0);
    expect(r.netP).toBe(0n);
  });

  it('counts winners by net, after their own charges', () => {
    const fills = [
      fill(RELIANCE, 'BUY', 1, 100, 0),
      fill(RELIANCE, 'SELL', 1, 100.05, 1), // + ₹0.05 gross, less than charges
      fill(GOLDM, 'BUY', 1, 160_000, 2),
      fill(GOLDM, 'SELL', 1, 161_000, 3),
    ];
    const r = computePnl({ fills });
    expect(r.realizedPositions).toBe(2);
    expect(r.winningPositions).toBe(1);
  });
});

it('keys positions like the engine: exchange, token, product', () => {
  expect(positionKey({ ...RELIANCE, product: 'INTRADAY' })).toBe(
    'NSE|2885|INTRADAY',
  );
  expect(priceKey(RELIANCE)).toBe('NSE:2885');
});
