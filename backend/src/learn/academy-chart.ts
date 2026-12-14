/**
 * Charts in Trading Academy lessons (owner, 14 Dec 2026: "a complete lesson
 * with graph representation and proper chart lessons in both app and
 * website").
 *
 * A chart card stores a small description of its chart (ChartSpec): the
 * candles or values, the indicators to draw, price levels, trend lines and
 * notes. Every save checks it (parseChart). When a lesson is served, the
 * description is worked out into a ChartScene: indicators computed, every
 * layer placed, the axes ticked. The website draws a scene as SVG
 * (academy-chart-svg.ts) and the app with its own painter
 * (mobile/lib/features/academy/widgets/lesson_chart.dart). Neither does any
 * maths of its own, so both always show the same chart.
 *
 * Lesson charts are illustrative: made-up prices that show one idea.
 */
import type { ContentProblem } from './academy-content';

export const CHART_TYPES = ['candles', 'line', 'bars', 'xy'] as const;
export type ChartType = (typeof CHART_TYPES)[number];

/** Colour roles; each surface (site, app, admin) maps them to its colours. */
export const CHART_TONES = [
  'up',
  'down',
  'accent',
  'blue',
  'amber',
  'purple',
  'muted',
] as const;
export type ChartTone = (typeof CHART_TONES)[number];

/** '₹' goes before a value, '%' after it. */
export const CHART_UNITS = ['', '₹', '%'] as const;
export type ChartUnit = (typeof CHART_UNITS)[number];

export const CHART_LIMITS = {
  candles: { min: 5, max: 120 },
  points: { min: 2, max: 120 },
  series: 4,
  bars: { min: 2, max: 12 },
  overlays: 3,
  levels: 6,
  zones: 4,
  lines: 6,
  marks: 10,
  spans: 4,
  xLabels: 24,
  /** Labels drawn on the chart (levels, notes, series, bars). */
  label: 40,
  /** Axis titles. */
  title: 40,
  /** Words under the x axis. */
  xLabel: 20,
  period: { min: 2, max: 60 },
} as const;

export interface ChartSeries {
  label: string;
  tone?: ChartTone;
  /** A line chart: one value per point. */
  values?: number[];
  /** An x–y chart: [x, y] points, x rising. */
  points?: [number, number][];
  dash?: boolean;
  /** Shade the area under the line. */
  area?: boolean;
}

export interface ChartBar {
  label: string;
  value: number;
  tone?: ChartTone;
}

export type ChartOverlay =
  | { kind: 'sma' | 'ema'; period: number; tone?: ChartTone }
  | { kind: 'bollinger'; period: number; mult: number; tone?: ChartTone };

export type ChartPanel =
  | { kind: 'volume' }
  | { kind: 'rsi'; period: number }
  | { kind: 'macd'; fast: number; slow: number; signal: number };

export interface ChartLevel {
  y: number;
  label?: string;
  tone?: ChartTone;
  dash?: boolean;
}

export interface ChartZone {
  from: number;
  to: number;
  label?: string;
  tone?: ChartTone;
}

/** A straight line from one point to another: [x, y] (x: the candle's number from 0). */
export interface ChartLine {
  from: [number, number];
  to: [number, number];
  label?: string;
  tone?: ChartTone;
  dash?: boolean;
}

/** A note on one candle or point (x: its number from 0, or the x value). */
export interface ChartMark {
  at: number;
  /** Where it points; by default the candle's high (above) or low (below). */
  y?: number;
  label: string;
  tone?: ChartTone;
  place?: 'above' | 'below';
}

/** A stretch of the chart, shaded: candles from..to (or x values). */
export interface ChartSpan {
  from: number;
  to: number;
  label?: string;
  tone?: ChartTone;
}

/** A chart as the admin console stores it. */
export interface ChartSpec {
  type: ChartType;
  /** Candles: [open, high, low, close] or [open, high, low, close, volume]. */
  candles?: number[][];
  series?: ChartSeries[];
  bars?: ChartBar[];
  overlays?: ChartOverlay[];
  panel?: ChartPanel;
  levels?: ChartLevel[];
  zones?: ChartZone[];
  lines?: ChartLine[];
  marks?: ChartMark[];
  spans?: ChartSpan[];
  /** Words under the x axis: [x, "label"]. */
  xLabels?: [number, string][];
  /** The y values' unit. */
  unit?: ChartUnit;
  /** An x–y chart's x values' unit. */
  xUnit?: ChartUnit;
  xTitle?: string;
  yTitle?: string;
}

// ── The scene: what the website and the app draw ─────────────────────────

export interface ChartTick {
  at: number;
  label: string;
}

export interface ChartLegendItem {
  label: string;
  tone: ChartTone;
  dash?: boolean;
}

export type SceneLayer =
  /** x = the candle's number. */
  | { t: 'candles'; o: number[]; h: number[]; l: number[]; c: number[] }
  /** Without xs, x = the value's number. Nulls are gaps (an indicator warming up). */
  | {
      t: 'line';
      tone: ChartTone;
      ys: (number | null)[];
      xs?: number[];
      dash?: boolean;
      area?: boolean;
      /** Thinner than a price line (indicators). */
      thin?: boolean;
    }
  /** x = the bar's number; each bar from `base` to its value. */
  | {
      t: 'bars';
      ys: (number | null)[];
      tones: ChartTone[];
      base: number;
      /** Printed over each bar (bar charts). */
      labels?: string[];
    }
  /** Shading between two lines (Bollinger Bands). */
  | {
      t: 'band';
      tone: ChartTone;
      hi: (number | null)[];
      lo: (number | null)[];
    }
  | {
      t: 'hline';
      y: number;
      tone: ChartTone;
      dash?: boolean;
      label?: string;
      /** Its words go at the line's left end (the right end is busier). */
      labelAt?: 'start';
    }
  | { t: 'zone'; y1: number; y2: number; tone: ChartTone; label?: string }
  | { t: 'vspan'; x1: number; x2: number; tone: ChartTone; label?: string }
  | {
      t: 'seg';
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      tone: ChartTone;
      dash?: boolean;
      label?: string;
    }
  | {
      t: 'mark';
      x: number;
      y: number;
      tone: ChartTone;
      label: string;
      place: 'above' | 'below';
    };

export interface ScenePanel {
  /** Share of the chart's height (the price panel 3, an indicator 1). */
  weight: number;
  /** Named at the panel's top left ("RSI (14)"). */
  title?: string;
  legend: ChartLegendItem[];
  y: { min: number; max: number; ticks: ChartTick[] };
  layers: SceneLayer[];
}

/** A chart worked out for drawing; the same for the website and the app. */
export interface ChartScene {
  v: 1;
  type: ChartType;
  /**
   * Candle, line and bar charts place things by number (0 to slots − 1),
   * each in a slot of its own; x–y charts by value (null here).
   */
  slots: number | null;
  x: { min: number; max: number; ticks: ChartTick[]; title?: string };
  yTitle?: string;
  panels: ScenePanel[];
  /** Says what the chart shows, for screen readers and old apps. */
  alt: string;
}

// ── Checking what the admin console sent ─────────────────────────────────

type Raw = Record<string, unknown>;

function isRecord(value: unknown): value is Raw {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

const finite = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

function str(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function tone(v: unknown): ChartTone | undefined {
  return (CHART_TONES as readonly string[]).includes(v as string)
    ? (v as ChartTone)
    : undefined;
}

/**
 * A chart card's chart from the editor (JSON text or an object), checked.
 * `field` is where problems point ("cards.2.chart"); `at` names the card
 * in messages ("Card 3"). Null with problems when it can't be used.
 */
export function parseChart(
  raw: unknown,
  field: string,
  at: string,
): { spec: ChartSpec | null; problems: ContentProblem[] } {
  const problems: ContentProblem[] = [];
  const say = (message: string, sub = '') =>
    problems.push({ field: sub ? `${field}.${sub}` : field, message });
  let value = raw;
  if (typeof raw === 'string') {
    if (!raw.trim()) {
      say(`${at}: the chart is empty. Pick a starting chart or paste one.`);
      return { spec: null, problems };
    }
    try {
      value = JSON.parse(raw);
    } catch (err) {
      const why = err instanceof Error ? err.message : '';
      say(`${at}: the chart isn’t valid JSON (${why.slice(0, 120)}).`);
      return { spec: null, problems };
    }
  }
  if (!isRecord(value)) {
    say(`${at}: the chart must be a JSON object, like {"type": "candles", …}.`);
    return { spec: null, problems };
  }
  const c = value;
  const type = (CHART_TYPES as readonly string[]).includes(c.type as string)
    ? (c.type as ChartType)
    : null;
  if (!type) {
    say(`${at}: "type" must be one of ${CHART_TYPES.join(', ')}.`, 'type');
    return { spec: null, problems };
  }
  const spec: ChartSpec = { type };
  const L = CHART_LIMITS;
  const label = (v: unknown, what: string, sub: string, required: boolean) => {
    const s = str(v);
    if (!s && required) say(`${at}: ${what} needs a label.`, sub);
    if (s.length > L.label) {
      say(`${at}: ${what}’s label is over ${L.label} characters.`, sub);
    }
    return s.slice(0, L.label);
  };
  const list = (key: string, max: number): unknown[] => {
    const v = c[key];
    if (v === undefined || v === null) return [];
    if (!Array.isArray(v)) {
      say(`${at}: "${key}" must be a list ([…]).`, key);
      return [];
    }
    if (v.length > max) say(`${at}: at most ${max} ${key}.`, key);
    return v.slice(0, max);
  };

  // How many slots (candles, points, bars) a slot chart has; x–y: its range.
  let slots = 0;
  let xRange: [number, number] | null = null;

  if (type === 'candles') {
    const rows = list('candles', L.candles.max);
    if (rows.length < L.candles.min) {
      say(`${at}: a candle chart needs ${L.candles.min}–${L.candles.max} candles.`, 'candles');
    }
    const candles: number[][] = [];
    let withVolume = 0;
    rows.forEach((row, k) => {
      const n = `candle ${k + 1}`;
      if (!Array.isArray(row) || (row.length !== 4 && row.length !== 5) || !row.every(finite)) {
        say(`${at}: ${n} must be [open, high, low, close] or [open, high, low, close, volume].`, `candles.${k}`);
        return;
      }
      const [o, h, l, cl, v] = row as number[];
      if (Math.min(o, h, l, cl) <= 0) say(`${at}: ${n} has a price at or below zero.`, `candles.${k}`);
      if (h < Math.max(o, cl)) say(`${at}: ${n}’s high is below its open or close.`, `candles.${k}`);
      if (l > Math.min(o, cl)) say(`${at}: ${n}’s low is above its open or close.`, `candles.${k}`);
      if (row.length === 5) {
        withVolume++;
        if (v < 0) say(`${at}: ${n}’s volume is below zero.`, `candles.${k}`);
      }
      candles.push(row as number[]);
    });
    if (withVolume && withVolume !== candles.length) {
      say(`${at}: give every candle a volume, or none.`, 'candles');
    }
    spec.candles = candles;
    slots = candles.length;
  } else if (type === 'line' || type === 'xy') {
    const rows = list('series', L.series);
    if (!rows.length) say(`${at}: add at least one series.`, 'series');
    const series: ChartSeries[] = [];
    rows.forEach((row, k) => {
      const s = isRecord(row) ? row : {};
      const what = `series ${k + 1}`;
      const out: ChartSeries = {
        label: label(s.label, what, `series.${k}.label`, rows.length > 1),
      };
      const t = tone(s.tone);
      if (t) out.tone = t;
      if (s.dash === true) out.dash = true;
      if (s.area === true) out.area = true;
      if (type === 'line') {
        const values = Array.isArray(s.values) ? s.values : [];
        if (!values.every(finite) || values.length < L.points.min || values.length > L.points.max) {
          say(`${at}: ${what} needs ${L.points.min}–${L.points.max} numbers in "values".`, `series.${k}.values`);
        } else {
          out.values = values as number[];
        }
      } else {
        const points = Array.isArray(s.points) ? s.points : [];
        const ok =
          points.length >= L.points.min &&
          points.length <= L.points.max &&
          points.every((p) => Array.isArray(p) && p.length === 2 && p.every(finite));
        if (!ok) {
          say(`${at}: ${what} needs ${L.points.min}–${L.points.max} [x, y] pairs in "points".`, `series.${k}.points`);
        } else {
          const pts = points as [number, number][];
          if (pts.some((p, i) => i > 0 && p[0] <= pts[i - 1][0])) {
            say(`${at}: ${what}’s x values must rise from point to point.`, `series.${k}.points`);
          }
          out.points = pts;
        }
      }
      series.push(out);
    });
    if (type === 'line') {
      const lengths = new Set(series.map((s) => s.values?.length ?? 0));
      if (lengths.size > 1) say(`${at}: every series needs the same number of values.`, 'series');
      slots = series[0]?.values?.length ?? 0;
    } else {
      const xs = series.flatMap((s) => (s.points ?? []).map((p) => p[0]));
      if (xs.length) xRange = [Math.min(...xs), Math.max(...xs)];
    }
    spec.series = series;
  } else {
    const rows = list('bars', L.bars.max);
    if (rows.length < L.bars.min) {
      say(`${at}: a bar chart needs ${L.bars.min}–${L.bars.max} bars.`, 'bars');
    }
    spec.bars = rows.map((row, k) => {
      const b = isRecord(row) ? row : {};
      const what = `bar ${k + 1}`;
      const out: ChartBar = {
        label: label(b.label, what, `bars.${k}.label`, true),
        value: finite(b.value) ? b.value : 0,
      };
      if (!finite(b.value)) say(`${at}: ${what} needs a number in "value".`, `bars.${k}.value`);
      const t = tone(b.tone);
      if (t) out.tone = t;
      return out;
    });
    slots = spec.bars.length;
  }

  const slotChart = type !== 'xy';
  /** An x position: a slot's number (it may sit between two) or an x value. */
  const xOk = (x: number) =>
    slotChart
      ? x >= -0.5 && x <= slots - 0.5
      : !xRange || (x >= xRange[0] && x <= xRange[1]);
  const xWhere = slotChart
    ? `from 0 to ${Math.max(0, slots - 1)} (the ${type === 'bars' ? 'bar' : type === 'candles' ? 'candle' : 'point'}’s number, counting from 0)`
    : 'inside the chart’s x values';

  // Indicators: candle and line charts only.
  const priced = type === 'candles' || type === 'line';
  const overlays = list('overlays', L.overlays);
  if (overlays.length && !priced) say(`${at}: only candle and line charts take "overlays".`, 'overlays');
  if (priced && overlays.length) {
    spec.overlays = [];
    overlays.forEach((row, k) => {
      const o = isRecord(row) ? row : {};
      const period = o.period;
      const periodOk =
        Number.isInteger(period) &&
        (period as number) >= L.period.min &&
        (period as number) <= L.period.max &&
        (period as number) < slots;
      if (!periodOk) {
        say(`${at}: overlay ${k + 1} needs a whole-number "period" from ${L.period.min} to ${Math.min(L.period.max, Math.max(L.period.min, slots - 1))}.`, `overlays.${k}.period`);
        return;
      }
      const t = tone(o.tone);
      if (o.kind === 'sma' || o.kind === 'ema') {
        spec.overlays!.push({ kind: o.kind, period: period as number, ...(t ? { tone: t } : {}) });
      } else if (o.kind === 'bollinger') {
        const mult = finite(o.mult) ? o.mult : 2;
        if (mult < 1 || mult > 3) {
          say(`${at}: overlay ${k + 1}’s "mult" must be from 1 to 3.`, `overlays.${k}.mult`);
          return;
        }
        spec.overlays!.push({ kind: 'bollinger', period: period as number, mult, ...(t ? { tone: t } : {}) });
      } else {
        say(`${at}: overlay ${k + 1}’s "kind" must be sma, ema or bollinger.`, `overlays.${k}.kind`);
      }
    });
  }

  if (c.panel !== undefined && c.panel !== null) {
    const p = isRecord(c.panel) ? c.panel : {};
    const int = (v: unknown, lo: number, hi: number) =>
      Number.isInteger(v) && (v as number) >= lo && (v as number) <= hi;
    if (!priced) {
      say(`${at}: only candle and line charts take a "panel".`, 'panel');
    } else if (p.kind === 'volume') {
      const hasVolume = type === 'candles' && (spec.candles ?? []).some((r) => r.length === 5);
      if (!hasVolume) say(`${at}: a volume panel needs a volume on every candle.`, 'panel');
      else spec.panel = { kind: 'volume' };
    } else if (p.kind === 'rsi') {
      const period = p.period ?? 14;
      if (!int(period, 2, 30) || (period as number) >= slots) {
        say(`${at}: the RSI panel’s "period" must be a whole number from 2 to 30, under the number of points.`, 'panel.period');
      } else spec.panel = { kind: 'rsi', period: period as number };
    } else if (p.kind === 'macd') {
      const fast = p.fast ?? 12;
      const slow = p.slow ?? 26;
      const signal = p.signal ?? 9;
      const ok =
        int(fast, 2, 60) &&
        int(slow, 3, 60) &&
        int(signal, 2, 30) &&
        (fast as number) < (slow as number) &&
        (slow as number) + (signal as number) <= slots;
      if (!ok) {
        say(`${at}: the MACD panel needs whole numbers with fast < slow, and slow + signal at most the number of points (${slots}).`, 'panel');
      } else {
        spec.panel = { kind: 'macd', fast: fast as number, slow: slow as number, signal: signal as number };
      }
    } else {
      say(`${at}: the panel’s "kind" must be volume, rsi or macd.`, 'panel.kind');
    }
  }

  const levels = list('levels', L.levels);
  if (levels.length) {
    spec.levels = [];
    levels.forEach((row, k) => {
      const v = isRecord(row) ? row : {};
      if (!finite(v.y)) {
        say(`${at}: level ${k + 1} needs a number in "y".`, `levels.${k}.y`);
        return;
      }
      const out: ChartLevel = { y: v.y };
      const s = label(v.label, `level ${k + 1}`, `levels.${k}.label`, false);
      if (s) out.label = s;
      const t = tone(v.tone);
      if (t) out.tone = t;
      if (v.dash === true) out.dash = true;
      spec.levels!.push(out);
    });
  }

  const zones = list('zones', L.zones);
  if (zones.length) {
    spec.zones = [];
    zones.forEach((row, k) => {
      const v = isRecord(row) ? row : {};
      if (!finite(v.from) || !finite(v.to) || v.from === v.to) {
        say(`${at}: zone ${k + 1} needs two different numbers in "from" and "to".`, `zones.${k}`);
        return;
      }
      const out: ChartZone = { from: v.from, to: v.to };
      const s = label(v.label, `zone ${k + 1}`, `zones.${k}.label`, false);
      if (s) out.label = s;
      const t = tone(v.tone);
      if (t) out.tone = t;
      spec.zones!.push(out);
    });
  }

  const point = (v: unknown): [number, number] | null =>
    Array.isArray(v) && v.length === 2 && v.every(finite) ? [v[0], v[1]] : null;
  const lines = list('lines', L.lines);
  if (lines.length) {
    if (type === 'bars') say(`${at}: a bar chart takes no "lines".`, 'lines');
    else {
      spec.lines = [];
      lines.forEach((row, k) => {
        const v = isRecord(row) ? row : {};
        const from = point(v.from);
        const to = point(v.to);
        if (!from || !to || !xOk(from[0]) || !xOk(to[0])) {
          say(`${at}: line ${k + 1} needs "from" and "to" as [x, y], x ${xWhere}.`, `lines.${k}`);
          return;
        }
        const out: ChartLine = { from, to };
        const s = label(v.label, `line ${k + 1}`, `lines.${k}.label`, false);
        if (s) out.label = s;
        const t = tone(v.tone);
        if (t) out.tone = t;
        if (v.dash === true) out.dash = true;
        spec.lines!.push(out);
      });
    }
  }

  const marks = list('marks', L.marks);
  if (marks.length) {
    spec.marks = [];
    marks.forEach((row, k) => {
      const v = isRecord(row) ? row : {};
      const what = `note ${k + 1}`;
      const atOk = finite(v.at) && xOk(v.at) && (!slotChart || Number.isInteger(v.at));
      if (!atOk) {
        say(`${at}: ${what} needs "at", ${xWhere}.`, `marks.${k}.at`);
        return;
      }
      if (v.y !== undefined && !finite(v.y)) {
        say(`${at}: ${what}’s "y" must be a number.`, `marks.${k}.y`);
        return;
      }
      const out: ChartMark = {
        at: v.at as number,
        label: label(v.label, what, `marks.${k}.label`, true),
      };
      if (finite(v.y)) out.y = v.y;
      const t = tone(v.tone);
      if (t) out.tone = t;
      if (v.place === 'below') out.place = 'below';
      spec.marks!.push(out);
    });
  }

  const spans = list('spans', L.spans);
  if (spans.length) {
    spec.spans = [];
    spans.forEach((row, k) => {
      const v = isRecord(row) ? row : {};
      if (!finite(v.from) || !finite(v.to) || v.from > v.to || !xOk(v.from) || !xOk(v.to)) {
        say(`${at}: stretch ${k + 1} needs "from" ≤ "to", ${xWhere}.`, `spans.${k}`);
        return;
      }
      const out: ChartSpan = { from: v.from, to: v.to };
      const s = label(v.label, `stretch ${k + 1}`, `spans.${k}.label`, false);
      if (s) out.label = s;
      const t = tone(v.tone);
      if (t) out.tone = t;
      spec.spans!.push(out);
    });
  }

  const xLabels = list('xLabels', L.xLabels);
  if (xLabels.length) {
    if (type === 'bars') say(`${at}: a bar chart’s words under the bars are its labels; leave out "xLabels".`, 'xLabels');
    else {
      spec.xLabels = [];
      xLabels.forEach((row, k) => {
        const ok =
          Array.isArray(row) &&
          row.length === 2 &&
          finite(row[0]) &&
          xOk(row[0]) &&
          typeof row[1] === 'string' &&
          row[1].trim().length > 0 &&
          row[1].trim().length <= L.xLabel;
        if (!ok) {
          say(`${at}: x label ${k + 1} must be [x, "words"] (up to ${L.xLabel} characters), x ${xWhere}.`, `xLabels.${k}`);
          return;
        }
        spec.xLabels!.push([row[0] as number, (row[1] as string).trim()]);
      });
    }
  }

  for (const key of ['unit', 'xUnit'] as const) {
    const u = c[key];
    if (u === undefined || u === null || u === '') continue;
    if (!(CHART_UNITS as readonly string[]).includes(u as string)) {
      say(`${at}: "${key}" must be "₹", "%" or "".`, key);
    } else if (key === 'xUnit' && type !== 'xy') {
      say(`${at}: only an x–y chart takes "xUnit".`, key);
    } else spec[key] = u as ChartUnit;
  }
  for (const key of ['xTitle', 'yTitle'] as const) {
    const s = str(c[key]);
    if (!s) continue;
    if (s.length > L.title) say(`${at}: "${key}" is over ${L.title} characters.`, key);
    spec[key] = s.slice(0, L.title);
  }

  return { spec: problems.length ? null : spec, problems };
}

/**
 * A chart read back from the database: saves are checked, so this only
 * guards against a hand-edited row (null: the card shows as text).
 */
export function storedChart(raw: unknown): ChartSpec | null {
  const { spec } = parseChart(raw, 'chart', 'Chart');
  return spec;
}

// ── Indicators ───────────────────────────────────────────────────────────

type Series = (number | null)[];

export function sma(values: readonly number[], period: number): Series {
  const out: Series = new Array<number | null>(values.length).fill(null);
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i];
    if (i >= period) sum -= values[i - period];
    if (i >= period - 1) out[i] = sum / period;
  }
  return out;
}

/** Exponential average, started from the simple average of the first `period` values. */
export function ema(
  values: readonly (number | null)[],
  period: number,
): Series {
  const out: Series = new Array<number | null>(values.length).fill(null);
  const k = 2 / (period + 1);
  let prev: number | null = null;
  let seed: number[] = [];
  for (let i = 0; i < values.length; i++) {
    const v = values[i];
    if (v === null) continue;
    if (prev === null) {
      seed.push(v);
      if (seed.length === period) {
        prev = seed.reduce((a, b) => a + b, 0) / period;
        out[i] = prev;
        seed = [];
      }
      continue;
    }
    prev = v * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder's relative strength index, 0–100. */
export function rsi(closes: readonly number[], period: number): Series {
  const out: Series = new Array<number | null>(closes.length).fill(null);
  if (closes.length <= period) return out;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const d = closes[i] - closes[i - 1];
    if (d > 0) gain += d;
    else loss -= d;
  }
  gain /= period;
  loss /= period;
  const value = () => (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
  out[period] = value();
  for (let i = period + 1; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    gain = (gain * (period - 1) + Math.max(d, 0)) / period;
    loss = (loss * (period - 1) + Math.max(-d, 0)) / period;
    out[i] = value();
  }
  return out;
}

export function macd(
  closes: readonly number[],
  fast: number,
  slow: number,
  signal: number,
): { line: Series; signal: Series; hist: Series } {
  const f = ema(closes, fast);
  const s = ema(closes, slow);
  const line: Series = closes.map((_, i) =>
    f[i] === null || s[i] === null ? null : f[i]! - s[i]!,
  );
  const sig = ema(line, signal);
  const hist: Series = line.map((v, i) =>
    v === null || sig[i] === null ? null : v - sig[i]!,
  );
  return { line, signal: sig, hist };
}

export function bollinger(
  values: readonly number[],
  period: number,
  mult: number,
): { mid: Series; hi: Series; lo: Series } {
  const mid = sma(values, period);
  const hi: Series = new Array<number | null>(values.length).fill(null);
  const lo: Series = new Array<number | null>(values.length).fill(null);
  for (let i = period - 1; i < values.length; i++) {
    const m = mid[i]!;
    let sq = 0;
    for (let j = i - period + 1; j <= i; j++) sq += (values[j] - m) ** 2;
    const sd = Math.sqrt(sq / period);
    hi[i] = m + mult * sd;
    lo[i] = m - mult * sd;
  }
  return { mid, hi, lo };
}

// ── Working a chart out ──────────────────────────────────────────────────

/** Rounds for sending: enough for drawing, small on the wire. */
function round(v: number): number {
  const a = Math.abs(v);
  const places = a >= 1000 ? 1 : a >= 1 ? 2 : 4;
  const f = 10 ** places;
  return Math.round(v * f) / f;
}

const roundAll = (s: Series): Series => s.map((v) => (v === null ? null : round(v)));

/**
 * 1, 2, 2.5 or 5 × a power of ten, near `raw`. 2.5 only where it stays a
 * whole number (25, 250, …): ticks at ₹102.50, ₹105.00 read badly.
 */
function niceStep(raw: number): number {
  if (!(raw > 0)) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const f = raw / p;
  const m =
    f < 1.5 ? 1 : f < 2.25 ? 2 : f < 3.5 ? (p >= 10 ? 2.5 : f < 2.75 ? 2 : 5) : f < 7.5 ? 5 : 10;
  return m * p;
}

/** Decimal places `step` needs (0, 1 or 2). */
function stepPlaces(step: number): number {
  if (!(step > 0)) return 0;
  for (let p = 0; p < 2; p++) {
    const s = step * 10 ** p;
    if (Math.abs(s - Math.round(s)) < 1e-6 * Math.max(1, s)) return p;
  }
  return 2;
}

/**
 * Formats a value for an axis or a label: Indian digit grouping, the unit,
 * a true minus sign, and as many decimals as `step` needs.
 */
export function formatValue(v: number, unit: ChartUnit = '', step = 1): string {
  let places = stepPlaces(step);
  // Rupees show paise in pairs: ₹102.50, never ₹102.5.
  if (unit === '₹' && places === 1) places = 2;
  const text = Math.abs(v).toLocaleString('en-IN', {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });
  const sign = v < 0 && text.replace(/[0.,]/g, '') !== '' ? '−' : '';
  return unit === '%' ? `${sign}${text}%` : `${sign}${unit}${text}`;
}

/** A padded range over `values` with about `count` round ticks. */
function axis(
  values: number[],
  unit: ChartUnit,
  opts: { count?: number; pad?: number; zero?: boolean } = {},
): { min: number; max: number; ticks: ChartTick[] } {
  let lo = Math.min(...values);
  let hi = Math.max(...values);
  if (opts.zero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = 0;
    hi = 1;
  }
  if (hi === lo) {
    const d = Math.abs(hi) * 0.05 || 1;
    lo -= d;
    hi += d;
  }
  const pad = (hi - lo) * (opts.pad ?? 0.08);
  let min = opts.zero && lo === 0 ? 0 : lo - pad;
  let max = opts.zero && hi === 0 ? 0 : hi + pad;
  const step = niceStep((max - min) / ((opts.count ?? 5) - 1));
  const ticks: ChartTick[] = [];
  for (let t = Math.ceil(min / step) * step; t <= max + step * 1e-9; t += step) {
    const at = Math.abs(t) < step * 1e-9 ? 0 : round(t);
    ticks.push({ at, label: formatValue(at, unit, step) });
  }
  min = round(min);
  max = round(max);
  return { min, max, ticks };
}

/** Colours for several series, in turn. */
const TONE_ORDER: ChartTone[] = ['accent', 'blue', 'amber', 'purple'];
/**
 * Colours for indicators drawn over the price: never green or red (the
 * candles' colours) nor the price line's own accent.
 */
const OVERLAY_TONES: ChartTone[] = ['blue', 'amber', 'purple'];

const overlayName = (o: ChartOverlay) =>
  o.kind === 'bollinger'
    ? `Bollinger Bands (${o.period}, ${o.mult})`
    : `${o.kind.toUpperCase()} ${o.period}`;

const panelName = (p: ChartPanel) =>
  p.kind === 'volume'
    ? 'Volume'
    : p.kind === 'rsi'
      ? `RSI (${p.period})`
      : `MACD (${p.fast}, ${p.slow}, ${p.signal})`;

function joinWords(words: string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1]}`;
}

/** A checked chart, worked out for drawing. */
export function chartScene(spec: ChartSpec): ChartScene {
  const unit = spec.unit ?? '';
  const main: SceneLayer[] = [];
  const legend: ChartLegendItem[] = [];
  /** Every y the price panel must show. */
  const ys: number[] = [];
  const panels: ScenePanel[] = [];
  let slots: number | null = null;
  /** The values indicators read: closes, or the first series. */
  let closes: number[] = [];
  /** The y a note points at by default. */
  let noteY: (at: number, place: 'above' | 'below') => number = () => 0;
  const altParts: string[] = [];

  // Background first: shaded zones and stretches.
  for (const z of spec.zones ?? []) {
    main.push({
      t: 'zone',
      y1: Math.min(z.from, z.to),
      y2: Math.max(z.from, z.to),
      tone: z.tone ?? 'muted',
      ...(z.label ? { label: z.label } : {}),
    });
    ys.push(z.from, z.to);
  }

  if (spec.type === 'candles') {
    const candles = spec.candles ?? [];
    slots = candles.length;
    closes = candles.map((r) => r[3]);
    noteY = (at, place) => (place === 'above' ? candles[at][1] : candles[at][2]);
    for (const r of candles) ys.push(r[1], r[2]);
    altParts.push(`Illustrative candlestick chart of ${candles.length} sessions`);
  } else if (spec.type === 'line') {
    const first = spec.series?.[0]?.values ?? [];
    slots = first.length;
    closes = first;
    noteY = (at) => first[at];
    for (const s of spec.series ?? []) ys.push(...(s.values ?? []));
    const named = (spec.series ?? []).map((s) => s.label).filter(Boolean);
    altParts.push(`Illustrative line chart${named.length ? ` of ${joinWords(named)}` : ''}`);
  } else if (spec.type === 'bars') {
    slots = spec.bars?.length ?? 0;
  } else {
    const first = spec.series?.[0]?.points ?? [];
    noteY = (at) => interpolate(first, at);
    for (const s of spec.series ?? []) ys.push(...(s.points ?? []).map((p) => p[1]));
    const named = (spec.series ?? []).map((s) => s.label).filter(Boolean);
    altParts.push(
      `Chart of ${spec.yTitle || 'value'} against ${spec.xTitle || 'x'}${named.length ? `: ${joinWords(named)}` : ''}`,
    );
  }

  for (const s of spec.spans ?? []) {
    const half = slots === null ? 0 : 0.5;
    main.push({
      t: 'vspan',
      x1: s.from - half,
      x2: s.to + half,
      tone: s.tone ?? 'muted',
      ...(s.label ? { label: s.label } : {}),
    });
  }

  // Bollinger Bands shade behind the price.
  const overlays = spec.overlays ?? [];
  let toneAt = 0;
  const nextTone = () => OVERLAY_TONES[toneAt++ % OVERLAY_TONES.length];
  const overlayLines: SceneLayer[] = [];
  for (const o of overlays) {
    const t = o.tone ?? nextTone();
    if (o.kind === 'bollinger') {
      const b = bollinger(closes, o.period, o.mult);
      main.push({ t: 'band', tone: t, hi: roundAll(b.hi), lo: roundAll(b.lo) });
      overlayLines.push(
        { t: 'line', tone: t, ys: roundAll(b.hi), thin: true },
        { t: 'line', tone: t, ys: roundAll(b.mid), thin: true, dash: true },
        { t: 'line', tone: t, ys: roundAll(b.lo), thin: true },
      );
      for (const v of [...b.hi, ...b.lo]) if (v !== null) ys.push(v);
    } else {
      const line = o.kind === 'sma' ? sma(closes, o.period) : ema(closes, o.period);
      overlayLines.push({ t: 'line', tone: t, ys: roundAll(line), thin: true });
      for (const v of line) if (v !== null) ys.push(v);
    }
    legend.push({ label: overlayName(o), tone: t });
  }
  if (overlays.length) altParts.push(`with ${joinWords(overlays.map(overlayName))}`);

  for (const l of spec.levels ?? []) ys.push(l.y);
  for (const l of spec.lines ?? []) ys.push(l.from[1], l.to[1]);

  // The data itself.
  if (spec.type === 'candles') {
    const candles = spec.candles ?? [];
    main.push({
      t: 'candles',
      o: candles.map((r) => r[0]),
      h: candles.map((r) => r[1]),
      l: candles.map((r) => r[2]),
      c: candles.map((r) => r[3]),
    });
  } else if (spec.type === 'bars') {
    const bars = spec.bars ?? [];
    const a = axis(bars.map((b) => b.value), unit, { zero: true, pad: 0.12 });
    const step = a.ticks.length > 1 ? a.ticks[1].at - a.ticks[0].at : 1;
    main.push({
      t: 'bars',
      ys: bars.map((b) => b.value),
      tones: bars.map((b) => b.tone ?? (b.value < 0 ? 'down' : 'accent')),
      base: 0,
      labels: bars.map((b) => formatValue(b.value, unit, Math.min(step, decimalsStep(b.value)))),
    });
    altParts.push(
      `Bar chart${spec.yTitle ? ` of ${spec.yTitle}` : ''}: ${bars
        .map((b) => `${b.label} ${formatValue(b.value, unit, decimalsStep(b.value))}`)
        .join('; ')}`,
    );
    ys.push(...bars.map((b) => b.value), 0);
  } else {
    const multi = (spec.series ?? []).length > 1;
    (spec.series ?? []).forEach((s, k) => {
      const t = s.tone ?? (k === 0 && !multi ? 'accent' : TONE_ORDER[k % TONE_ORDER.length]);
      if (spec.type === 'line') {
        main.push({
          t: 'line',
          tone: t,
          ys: (s.values ?? []).map(round),
          ...(s.dash ? { dash: true } : {}),
          ...(s.area ? { area: true } : {}),
        });
      } else {
        const pts = s.points ?? [];
        main.push({
          t: 'line',
          tone: t,
          xs: pts.map((p) => round(p[0])),
          ys: pts.map((p) => round(p[1])),
          ...(s.dash ? { dash: true } : {}),
          ...(s.area ? { area: true } : {}),
        });
      }
      if (s.label) legend.push({ label: s.label, tone: t, ...(s.dash ? { dash: true } : {}) });
    });
  }
  main.push(...overlayLines);

  for (const l of spec.levels ?? []) {
    main.push({
      t: 'hline',
      y: l.y,
      tone: l.tone ?? 'muted',
      ...(l.dash ? { dash: true } : {}),
      ...(l.label ? { label: l.label } : {}),
    });
  }
  const levelWords = (spec.levels ?? [])
    .filter((l) => l.label)
    .map((l) => {
      const value = formatValue(l.y, unit, decimalsStep(l.y));
      // "Support ₹450" already says where it is.
      return l.label!.includes(value) ? l.label! : `${l.label} at ${value}`;
    });
  if (levelWords.length) altParts.push(`levels: ${joinWords(levelWords)}`);

  for (const l of spec.lines ?? []) {
    main.push({
      t: 'seg',
      x1: l.from[0],
      y1: l.from[1],
      x2: l.to[0],
      y2: l.to[1],
      tone: l.tone ?? 'accent',
      ...(l.dash ? { dash: true } : {}),
      ...(l.label ? { label: l.label } : {}),
    });
  }
  const lineWords = (spec.lines ?? []).map((l) => l.label).filter((s): s is string => !!s);
  if (lineWords.length) altParts.push(`lines: ${joinWords(lineWords)}`);

  // A note's marker and words sit above (or below) the point it marks: the
  // axis keeps room for them, so they're never cut off at the edge.
  const dataLo = Math.min(...ys);
  const dataHi = Math.max(...ys);
  const room = Number.isFinite(dataHi - dataLo) ? (dataHi - dataLo) * 0.14 : 0;
  for (const m of spec.marks ?? []) {
    const place = m.place ?? 'above';
    const y = m.y ?? noteY(m.at, place);
    main.push({
      t: 'mark',
      x: m.at,
      y: round(y),
      tone: m.tone ?? 'muted',
      label: m.label,
      place,
    });
    ys.push(y, place === 'above' ? y + room : y - room);
  }
  const noteWords = (spec.marks ?? []).map((m) => m.label);
  if (noteWords.length) altParts.push(`notes: ${joinWords(noteWords)}`);

  const yAxis = axis(ys.length ? ys : [0, 1], unit, {
    zero: spec.type === 'bars',
    pad: spec.type === 'bars' ? 0.14 : 0.08,
  });
  // A zero line when the values cross it (profit and loss).
  if ((spec.type === 'xy' || spec.type === 'line' || spec.type === 'bars') && yAxis.min < 0 && yAxis.max > 0) {
    const at = main.findIndex((l) => l.t !== 'zone' && l.t !== 'vspan');
    main.splice(at < 0 ? main.length : at, 0, { t: 'hline', y: 0, tone: 'muted' });
  }
  placeLevelLabels(main, spec, yAxis, slots);
  panels.push({ weight: 3, legend, y: yAxis, layers: main });

  // The indicator panel underneath.
  const panel = spec.panel;
  if (panel) {
    altParts.push(`below it, ${panelName(panel)}`);
    if (panel.kind === 'volume') {
      const candles = spec.candles ?? [];
      const vols = candles.map((r) => r[4] ?? 0);
      const top = Math.max(...vols, 1) * 1.15;
      panels.push({
        weight: 1,
        title: 'Volume',
        legend: [],
        y: { min: 0, max: round(top), ticks: [] },
        layers: [
          {
            t: 'bars',
            ys: vols.map((v) => Math.round(v)),
            tones: candles.map((r) => (r[3] >= r[0] ? 'up' : 'down')),
            base: 0,
          },
        ],
      });
    } else if (panel.kind === 'rsi') {
      panels.push({
        weight: 1,
        title: panelName(panel),
        legend: [],
        y: {
          min: 0,
          max: 100,
          ticks: [
            { at: 30, label: '30' },
            { at: 70, label: '70' },
          ],
        },
        layers: [
          { t: 'zone', y1: 30, y2: 70, tone: 'muted' },
          { t: 'hline', y: 70, tone: 'down', dash: true },
          { t: 'hline', y: 30, tone: 'up', dash: true },
          { t: 'line', tone: 'purple', ys: roundAll(rsi(closes, panel.period)) },
        ],
      });
    } else {
      const m = macd(closes, panel.fast, panel.slow, panel.signal);
      const vals = [...m.line, ...m.signal, ...m.hist].filter((v): v is number => v !== null);
      const a = axis(vals.length ? vals : [-1, 1], '', { count: 3, pad: 0.12, zero: true });
      panels.push({
        weight: 1.2,
        title: panelName(panel),
        legend: [
          { label: 'MACD', tone: 'blue' },
          { label: 'Signal', tone: 'amber' },
        ],
        y: a,
        layers: [
          { t: 'hline', y: 0, tone: 'muted' },
          {
            t: 'bars',
            ys: roundAll(m.hist),
            tones: m.hist.map((v) => ((v ?? 0) >= 0 ? 'up' : 'down')),
            base: 0,
          },
          { t: 'line', tone: 'blue', ys: roundAll(m.line), thin: true },
          { t: 'line', tone: 'amber', ys: roundAll(m.signal), thin: true },
        ],
      });
    }
  }

  // The x axis.
  let x: ChartScene['x'];
  if (slots !== null) {
    const ticks: ChartTick[] =
      spec.type === 'bars'
        ? (spec.bars ?? []).map((b, i) => ({ at: i, label: b.label }))
        : (spec.xLabels ?? []).map(([at, label]) => ({ at, label }));
    x = { min: -0.5, max: slots - 0.5, ticks };
  } else {
    const xs = (spec.series ?? []).flatMap((s) => (s.points ?? []).map((p) => p[0]));
    const lo = Math.min(...xs);
    const hi = Math.max(...xs);
    const step = niceStep((hi - lo) / 5);
    const ticks: ChartTick[] = spec.xLabels?.length
      ? spec.xLabels.map(([at, label]) => ({ at, label }))
      : [];
    if (!ticks.length) {
      for (let t = Math.ceil(lo / step) * step; t <= hi + step * 1e-9; t += step) {
        ticks.push({ at: round(t), label: formatValue(round(t), spec.xUnit ?? '', step) });
      }
    }
    x = { min: lo, max: hi, ticks };
  }
  if (spec.xTitle) x.title = spec.xTitle;

  return {
    v: 1,
    type: spec.type,
    slots,
    x,
    ...(spec.yTitle ? { yTitle: spec.yTitle } : {}),
    panels,
    alt: `${altParts.join('; ')}.`,
  };
}

/**
 * Puts a level's words at the left end of its line when the right end is
 * busier: counts the candles (or line points) the words would sit on at
 * each end, at the narrow size, where they take the most room.
 */
function placeLevelLabels(
  layers: SceneLayer[],
  spec: ChartSpec,
  y: { min: number; max: number },
  slots: number | null,
): void {
  if (slots === null || slots < 4) return;
  const h = (y.max - y.min || 1) * 0.1; // about one line of words
  let spans: [number, number][];
  if (spec.type === 'candles') {
    spans = (spec.candles ?? []).map((r) => [r[2], r[1]]);
  } else if (spec.type === 'line') {
    spans = Array.from({ length: slots }, (_, i): [number, number] => {
      const vals = (spec.series ?? [])
        .map((s) => s.values?.[i])
        .filter((v): v is number => typeof v === 'number');
      return vals.length ? [Math.min(...vals), Math.max(...vals)] : [Infinity, -Infinity];
    });
  } else return;
  const busy = (from: number, to: number, lo: number, hi: number) => {
    let count = 0;
    for (let i = from; i < to; i++) {
      const [a, b] = spans[i] ?? [Infinity, -Infinity];
      if (a <= hi && b >= lo) count++;
    }
    return count;
  };
  for (const layer of layers) {
    if (layer.t !== 'hline' || !layer.label) continue;
    // 12 px words on about 320 px of plot (the narrow chart).
    const k = Math.min(slots, Math.ceil(((layer.label.length * 12 * 0.56 + 8) / 320) * slots));
    // Words sit above the line, or under it when there's no room on top.
    const above = layer.y + h <= y.max;
    const lo = above ? layer.y : layer.y - h;
    const hi = above ? layer.y + h : layer.y;
    if (busy(0, k, lo, hi) < busy(slots - k, slots, lo, hi)) layer.labelAt = 'start';
  }
}

/** The step formatValue needs to show `v` as written (whole or with decimals). */
function decimalsStep(v: number): number {
  if (Number.isInteger(v)) return 1;
  return Number.isInteger(v * 10) ? 0.1 : 0.01;
}

/** y on a polyline at x (clamped to its ends). */
function interpolate(points: [number, number][], x: number): number {
  if (!points.length) return 0;
  if (x <= points[0][0]) return points[0][1];
  for (let i = 1; i < points.length; i++) {
    const [x1, y1] = points[i];
    const [x0, y0] = points[i - 1];
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0 || 1);
  }
  return points[points.length - 1][1];
}
