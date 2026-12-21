import { Injectable, Logger, Optional } from '@nestjs/common';
import { segmentOf } from '../common/market-calendar';
import { PriceBasis } from '../corporate-actions/price-basis';
import { HolidaysService } from '../market/holidays.service';
import { isFrozenIndex } from '../market/index-aliases';
import { LivePricesService } from '../smartapi/live-prices.service';
import { inBrokerLane } from '../smartapi/smartapi.rate-limiter';
import { SmartApiService } from '../smartapi/smartapi.service';

/** An instrument's price and the close before it, in rupees. */
export interface WidgetPrice {
  ltp: number;
  close: number;
}

interface Kept extends WidgetPrice {
  at: number;
}

export interface Listing {
  exchange: string;
  token: string;
}

/** While its market is open, a price the broker gave serves this long. */
const KEEP_MS = 5 * 60_000;
/** Requests that come within this time share one broker call. */
const GATHER_MS = 200;
/** After a broker call that failed, none for this long. */
const PAUSE_MS = 30_000;
/** Instruments in one broker call. */
const BATCH = 50;
/** Prices kept at once (the longest kept dropped first). */
const KEPT_MAX = 5_000;

export const listingKey = (l: Listing) => `${l.exchange}:${l.token}`;

/**
 * Prices for home-screen widgets, which thousands of phones ask for in the
 * background. They cost the broker's hourly limit next to nothing, however
 * many phones ask: the live feed's price first, then one the broker gave in
 * the last KEEP_MS (after the close, the closing price until the next
 * opening), and only then a call to the broker, shared by everyone asking at
 * that moment and paid from the website's share, never the app's. When that
 * fails, the last price known, however old.
 *
 * Every instrument a widget shows counts as asked for (noteAsked), so the
 * live feed streams it from its next refresh (PriceFeedService, a minute)
 * when there's room: phones look every minute while the market is open, and
 * those looks are then served from the feed, fresh, with no broker call.
 */
@Injectable()
export class WidgetPricesService {
  private readonly logger = new Logger(WidgetPricesService.name);
  private readonly kept = new Map<string, Kept>();
  private wanted = new Map<string, Listing>();
  private asking: Promise<void> | null = null;
  private pausedUntil = 0;

  constructor(
    private readonly smartapi: SmartApiService,
    private readonly live: LivePricesService,
    private readonly holidays: HolidaysService,
    @Optional() private readonly basis?: PriceBasis,
  ) {}

  /** By `exchange:token`; an instrument without any price is left out. */
  async prices(
    listings: readonly Listing[],
    now = Date.now(),
  ): Promise<Map<string, WidgetPrice>> {
    // An index the broker stopped pricing has no price, not a stuck one.
    const priced = listings.filter((l) => !isFrozenIndex(l.exchange, l.token));
    for (const l of priced) this.live.noteAsked(l.exchange, l.token, now);
    const missing = priced.filter((l) => !this.current(l, now));
    if (missing.length > 0 && now >= this.pausedUntil) await this.ask(missing);
    const out = new Map<string, WidgetPrice>();
    for (const l of priced) {
      const p = this.kept.get(listingKey(l));
      if (!p) continue;
      const { ltp, close } = p;
      // Kept from before a split today: in today's shares.
      out.set(
        listingKey(l),
        this.basis?.quote(l.exchange, l.token, { ltp, close }) ?? {
          ltp,
          close,
        },
      );
    }
    return out;
  }

  /** Whether what is kept for [l] is its price now (the feed's is kept). */
  private current(l: Listing, now: number): boolean {
    const live = this.live.price(l.exchange, l.token, now);
    if (live?.close) {
      this.keep(listingKey(l), { ltp: live.ltp, close: live.close, at: now });
      return true;
    }
    const kept = this.kept.get(listingKey(l));
    if (!kept) return false;
    const segment = segmentOf(l.exchange);
    const cal = this.holidays.calendar();
    const open = cal.currentWindow(now, segment);
    return open
      ? kept.at >= open.start && now - kept.at < KEEP_MS
      : kept.at >= cal.lastClose(now, segment);
  }

  private ask(listings: readonly Listing[]): Promise<void> {
    for (const l of listings) this.wanted.set(listingKey(l), l);
    this.asking ??= new Promise<void>((resolve) => {
      setTimeout(() => {
        const all = [...this.wanted.values()];
        this.wanted = new Map();
        this.asking = null;
        void this.fetch(all).then(resolve);
      }, GATHER_MS);
    });
    return this.asking;
  }

  /** Never throws: what the broker can't answer keeps its last price. */
  private async fetch(listings: readonly Listing[]): Promise<void> {
    for (let i = 0; i < listings.length; i += BATCH) {
      const tokens: Record<string, string[]> = {};
      for (const l of listings.slice(i, i + BATCH)) {
        (tokens[l.exchange] ??= []).push(l.token);
      }
      try {
        const { value } = await inBrokerLane('website', () =>
          this.smartapi.getMultiQuote(tokens, 'OHLC'),
        );
        const at = Date.now();
        for (const q of value) {
          if (!(q.ltp > 0) || !(q.close > 0)) continue;
          this.keep(`${q.exchange}:${q.symbolToken}`, {
            ltp: q.ltp,
            close: q.close,
            at,
          });
        }
      } catch (err) {
        this.pausedUntil = Date.now() + PAUSE_MS;
        this.logger.debug(`Widget prices: ${(err as Error).message}`);
        return;
      }
    }
  }

  private keep(key: string, price: Kept): void {
    this.kept.delete(key); // re-inserted last: the newest
    this.kept.set(key, price);
    if (this.kept.size > KEPT_MAX) {
      const oldest = this.kept.keys().next();
      if (!oldest.done) this.kept.delete(oldest.value);
    }
  }
}
