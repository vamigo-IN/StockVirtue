import { Injectable } from '@nestjs/common';

/** Why orders on a stock wait, and what to tell the person. */
export interface ActionHold {
  /** The company's symbol (the scrip master's name). */
  symbol: string;
  message: string;
}

/** A company whose orders wait: its symbol, and its listings' tokens. */
export interface HoldFor extends ActionHold {
  /** `exchange:token` of each listing. */
  listings: readonly string[];
}

const NAMED_EXCHANGES: ReadonlySet<string> = new Set(['NSE', 'BSE']);

/**
 * The stocks whose orders wait for a split or bonus (owner, 18 Dec 2026).
 * On the morning of a split the price falls to a fraction, so an order at
 * the old price, or a stop-loss not yet adjusted, would fill at once. So from
 * the start of the ex-date until the holdings and orders on it are adjusted
 * and the market opens, new orders on that stock are refused and its pending
 * ones don't fill (the order engine and the limit watcher ask here).
 *
 * CorporateActionsService keeps it; it holds no state of its own beyond that,
 * so a restart starts empty and fills within seconds of booting.
 */
@Injectable()
export class CorporateActionHolds {
  private byListing = new Map<string, ActionHold>();
  private byName = new Map<string, ActionHold>();

  replace(holds: readonly HoldFor[]): void {
    const byListing = new Map<string, ActionHold>();
    const byName = new Map<string, ActionHold>();
    for (const h of holds) {
      const hold = { symbol: h.symbol, message: h.message };
      for (const key of h.listings) byListing.set(key, hold);
      for (const exchange of NAMED_EXCHANGES) {
        byName.set(`${exchange}:${h.symbol.toUpperCase()}`, hold);
      }
    }
    this.byListing = byListing;
    this.byName = byName;
  }

  /** The hold on a listing (by token, or the company's name), or null. */
  of(exchange: string, token: string, name?: string | null): ActionHold | null {
    if (this.byListing.size === 0 && this.byName.size === 0) return null;
    return (
      this.byListing.get(`${exchange}:${token}`) ??
      (name
        ? this.byName.get(`${exchange}:${name.toUpperCase()}`)
        : undefined) ??
      null
    );
  }

  get size(): number {
    return this.byName.size;
  }
}
