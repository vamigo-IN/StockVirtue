import { Injectable } from '@nestjs/common';

/** A listing whose shares split (or got a bonus) lately. */
export interface SplitBasis {
  /** `exchange:token` */
  listing: string;
  /** Its last price in the old shares, in rupees. */
  before: number;
  /** New price = old price × factor (a 1:5 split is 0.2). */
  factor: number;
  /** It is the ex-date now: the day's previous close can still be the old. */
  today: boolean;
}

/** A split or bonus already applied, for the candles from before it. */
export interface PastSplit {
  /** `exchange:token` */
  listing: string;
  /** "YYYY-MM-DD" (IST) */
  exDate: string;
  /** New price = old price × factor. */
  factor: number;
  /** The last price in the old shares, when it was taken. */
  before?: number;
}

/** One candle as the broker gives it: time, open, high, low, close, volume. */
type Candle = [string, number, number, number, number, number];

/** The parts of a quote or tick that are prices of the share. */
interface Priced {
  ltp: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
}

/** Equal to the paisa. */
const SAME = 0.006;

const paisa = (rupees: number) => Math.round(rupees * 100) / 100;

/** Nearer (as a ratio) to the old price than to the new one. */
function looksOld(
  price: number,
  b: { before: number; factor: number },
): boolean {
  if (!(price > 0)) return false;
  const old = Math.abs(Math.log(price / b.before));
  const fresh = Math.abs(Math.log(price / (b.before * b.factor)));
  return old < fresh;
}

/**
 * Share prices in the shares people hold (owner, 18 Dec 2026). The moment a
 * split is applied a holding has, say, five times the shares; but until the
 * stock first trades on the ex-date the broker still answers its last price,
 * in the old shares, and its previous close can stay the old one all day.
 * Multiplied together those would show a holding at five times its worth
 * overnight, and a fall of 80% on the day.
 *
 * So every price is put in the new shares where it enters the server (the
 * live feed, SmartApiWsService; the broker's quotes, SmartApiService). An
 * old price is known by its value: a stock that hasn't traded since answers
 * exactly its last price (`before`, stored the evening before); then its day
 * range is yesterday's too. On the ex-date the previous close is converted
 * when it is nearer the old price than the new one. A chart's candles from
 * before a split are converted too, until the broker has done it (candles).
 *
 * CorporateActionsService keeps the lists. With none, nothing is done.
 */
@Injectable()
export class PriceBasis {
  private byListing = new Map<string, SplitBasis>();
  /** Every split applied, by listing, oldest first. */
  private past = new Map<string, PastSplit[]>();

  replace(list: readonly SplitBasis[]): void {
    this.byListing = new Map(
      list
        .filter((b) => b.before > 0 && b.factor > 0 && b.factor !== 1)
        .map((b) => [b.listing, b]),
    );
  }

  get size(): number {
    return this.byListing.size;
  }

  /** One price on its own (a kept last price). */
  price(exchange: string, token: string, rupees: number): number {
    if (this.byListing.size === 0) return rupees;
    const b = this.byListing.get(`${exchange}:${token}`);
    return b && Math.abs(rupees - b.before) < SAME
      ? paisa(rupees * b.factor)
      : rupees;
  }

  /** A quote or tick, converted when it is in the old shares. */
  quote<T extends Priced>(exchange: string, token: string, q: T): T {
    if (this.byListing.size === 0) return q;
    const b = this.byListing.get(`${exchange}:${token}`);
    if (!b) return q;
    const untraded = Math.abs(q.ltp - b.before) < SAME;
    const oldClose =
      (untraded || b.today) && q.close !== undefined && looksOld(q.close, b);
    if (!untraded && !oldClose) return q;
    const out: T = { ...q };
    if (untraded) {
      out.ltp = paisa(q.ltp * b.factor);
      for (const k of ['open', 'high', 'low'] as const) {
        const v = q[k];
        if (v !== undefined && v > 0) out[k] = paisa(v * b.factor);
      }
    }
    if (oldClose) out.close = paisa(q.close! * b.factor);
    return out;
  }

  replacePast(list: readonly PastSplit[]): void {
    const past = new Map<string, PastSplit[]>();
    for (const s of list) {
      if (!(s.factor > 0) || s.factor === 1) continue;
      const own = past.get(s.listing);
      if (own) own.push(s);
      else past.set(s.listing, [s]);
    }
    for (const own of past.values()) {
      own.sort((a, b) => a.exDate.localeCompare(b.exDate));
    }
    this.past = past;
  }

  /**
   * A chart's candles in the new shares, so a split isn't drawn as a crash.
   * The broker converts its older candles itself, but not at once; the last
   * one before the split says whether it has: it is at the old price until
   * then.
   */
  candles<T extends Candle>(exchange: string, token: string, rows: T[]): T[] {
    const splits = this.past.get(`${exchange}:${token}`);
    if (!splits) return rows;
    let out = rows;
    for (const s of splits) {
      const first = out.findIndex((r) => r[0].slice(0, 10) >= s.exDate);
      const last = (first === -1 ? out.length : first) - 1;
      if (last < 0) continue; // all from after it
      const close = out[last][4];
      const old =
        s.before !== undefined
          ? looksOld(close, { before: s.before, factor: s.factor })
          : // Its last price wasn't taken: by the jump at the open.
            first !== -1 &&
            looksOld(close, {
              before: out[first][1] / s.factor,
              factor: s.factor,
            });
      if (!old) continue;
      out = out.map((r, i) =>
        i > last
          ? r
          : ([
              r[0],
              paisa(r[1] * s.factor),
              paisa(r[2] * s.factor),
              paisa(r[3] * s.factor),
              paisa(r[4] * s.factor),
              Math.round(r[5] / s.factor),
            ] as T),
      );
    }
    return out;
  }
}
