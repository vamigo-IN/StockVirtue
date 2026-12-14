/**
 * Starting charts for the admin console's chart cards: pick one, then
 * change its numbers and words. Made-up prices, like every lesson chart.
 */
import type { ChartSpec } from './academy-chart';

/** The same made-up numbers every time (xorshift). */
function random(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s >>>= 0;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}

/**
 * Candles whose closes run through `anchors` ([candle, price] pairs), with
 * a little noise; volumes too when `volume` is set.
 */
export function madeUpCandles(
  anchors: [number, number][],
  count: number,
  seed: number,
  volume = false,
): number[][] {
  const r = random(seed);
  const out: number[][] = [];
  const money = (v: number) => Math.round(v * 100) / 100;
  let prev = anchors[0][1];
  for (let i = 0; i < count; i++) {
    let k = 0;
    while (k < anchors.length - 2 && i > anchors[k + 1][0]) k++;
    const [x0, y0] = anchors[k];
    const [x1, y1] = anchors[k + 1];
    const t = x1 === x0 ? 0 : Math.min(1, Math.max(0, (i - x0) / (x1 - x0)));
    const close = (y0 + (y1 - y0) * t) * (1 + (r() - 0.5) * 0.012);
    const open = prev * (1 + (r() - 0.5) * 0.004);
    const high = Math.max(open, close) * (1 + r() * 0.006);
    const low = Math.min(open, close) * (1 - r() * 0.006);
    const row = [money(open), money(high), money(low), money(close)];
    if (volume) row.push(Math.round(80_000 + r() * 90_000));
    out.push(row);
    prev = close;
  }
  return out;
}

export interface ChartTemplate {
  name: string;
  spec: ChartSpec;
}

export const CHART_TEMPLATES: ChartTemplate[] = [
  {
    name: 'Candles, a moving average and volume',
    spec: {
      type: 'candles',
      candles: madeUpCandles([[0, 400], [15, 432], [22, 420], [39, 468]], 40, 3, true),
      overlays: [{ kind: 'sma', period: 10 }],
      panel: { kind: 'volume' },
      unit: '₹',
    },
  },
  {
    name: 'Support and resistance',
    spec: {
      type: 'candles',
      candles: madeUpCandles(
        [[0, 452], [6, 478], [12, 452], [19, 478], [26, 451], [33, 477], [39, 466]],
        40,
        8,
      ),
      levels: [
        { y: 450, label: 'Support ₹450', tone: 'up', dash: true },
        { y: 480, label: 'Resistance ₹480', tone: 'down', dash: true },
      ],
      marks: [{ at: 12, label: 'Buyers step in', tone: 'up', place: 'below' }],
      unit: '₹',
    },
  },
  {
    name: 'A trend line under rising lows',
    spec: {
      type: 'candles',
      candles: madeUpCandles([[0, 200], [8, 214], [12, 207], [20, 224], [25, 216], [34, 236], [39, 232]], 40, 5),
      lines: [{ from: [0, 198], to: [39, 228], label: 'Trend line', tone: 'accent' }],
      unit: '₹',
    },
  },
  {
    name: 'RSI under the candles',
    spec: {
      type: 'candles',
      candles: madeUpCandles([[0, 1200], [18, 1320], [30, 1230], [44, 1170], [59, 1290]], 60, 9),
      panel: { kind: 'rsi', period: 14 },
      unit: '₹',
    },
  },
  {
    name: 'MACD under the candles',
    spec: {
      type: 'candles',
      candles: madeUpCandles([[0, 210], [25, 180], [40, 205], [59, 232]], 60, 4),
      overlays: [
        { kind: 'ema', period: 12 },
        { kind: 'ema', period: 26 },
      ],
      panel: { kind: 'macd', fast: 12, slow: 26, signal: 9 },
      unit: '₹',
    },
  },
  {
    name: 'Line chart: two series',
    spec: {
      type: 'line',
      series: [
        { label: 'Steady company', values: [100, 103, 105, 104, 108, 111, 113, 112, 116, 119, 121, 124] },
        { label: 'Cyclical company', values: [100, 112, 96, 118, 92, 110, 124, 99, 117, 131, 108, 126], dash: true },
      ],
      xLabels: [
        [0, 'Jan'],
        [3, 'Apr'],
        [6, 'Jul'],
        [9, 'Oct'],
        [11, 'Dec'],
      ],
      unit: '₹',
    },
  },
  {
    name: 'Bar chart',
    spec: {
      type: 'bars',
      bars: [
        { label: 'Large cap', value: 12 },
        { label: 'Mid cap', value: 18 },
        { label: 'Small cap', value: 26, tone: 'amber' },
      ],
      unit: '%',
      yTitle: 'Typical yearly swing',
    },
  },
  {
    name: 'Profit or loss at expiry (x–y)',
    spec: {
      type: 'xy',
      series: [
        {
          label: 'Buy a call: strike ₹100, premium ₹5',
          tone: 'up',
          points: [
            [80, -5],
            [100, -5],
            [130, 25],
          ],
        },
      ],
      marks: [{ at: 105, y: 0, label: 'Break-even ₹105', tone: 'accent' }],
      unit: '₹',
      xUnit: '₹',
      xTitle: 'Share price at expiry',
      yTitle: 'Profit or loss',
    },
  },
];

/**
 * A chart as the editor shows it: one key per line, one candle (or series,
 * level, note…) per line, so long charts stay easy to read and change.
 */
export function chartJson(spec: ChartSpec): string {
  const lines = Object.entries(spec).map(([key, value]) => {
    if (Array.isArray(value) && value.length > 1) {
      const rows = value.map((row) => `    ${JSON.stringify(row)}`).join(',\n');
      return `  ${JSON.stringify(key)}: [\n${rows}\n  ]`;
    }
    return `  ${JSON.stringify(key)}: ${JSON.stringify(value)}`;
  });
  return `{\n${lines.join(',\n')}\n}`;
}
