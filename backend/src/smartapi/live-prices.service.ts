import { Injectable } from '@nestjs/common';

/** A price from the broker's live feed. Rupees. */
export interface LivePrice {
  ltp: number;
  /** From Quote / SnapQuote packets; the previous session's close for `close`. */
  open?: number;
  high?: number;
  low?: number;
  close?: number;
  /** When the packet arrived (ms epoch). */
  at: number;
}

/** What a feed packet carries that's worth keeping. */
export interface FeedPacket {
  ltp: number;
  open?: number;
  high?: number;
  low?: number;
  close?: number;
}

/**
 * With no feed data for this long, the feed as a whole is taken to have
 * stalled (or the market to be shut), and every price goes back to the
 * broker's REST quote. While the market is open, a feed streaming a few
 * hundred instruments delivers several packets a second.
 */
export const FEED_STALL_MS = 10_000;

/**
 * Exchanges whose feed prices aren't used. Currency (CDS) packets carry
 * prices in units of 1e-7 rupee, not paise; the parser scales them (see
 * ticks/tick-parser.ts), but that scale comes from the broker's forum, not
 * from a tested feed. Until it's confirmed, a currency contract is always
 * priced from the broker's REST quote, in rupees (the website already does;
 * market-snapshot.service.ts), and currency orders never fill from a socket
 * tick (LimitWatcherService polls the quote).
 */
const NOT_FROM_FEED = new Set(['CDS']);

/** Whether the store serves [exchange]'s prices (currency's it never does). */
export function servedFromFeed(exchange: string): boolean {
  return !NOT_FROM_FEED.has(exchange);
}

const IST_OFFSET_MS = 330 * 60_000;
/** The IST calendar day of an instant, as a day number. */
const istDay = (ms: number) => Math.floor((ms + IST_OFFSET_MS) / 86_400_000);

interface Entry extends LivePrice {
  /** The feed connection it arrived on (see feedOpened). */
  epoch: number;
}

/** How long an instrument stays "asked for" after its last quote request. */
export const ASKED_FOR_MS = 10 * 60_000;
/** Instruments whose asks are kept at once (least recently asked dropped). */
const ASKED_CAP = 2_000;

interface Ask {
  exchange: string;
  token: string;
  /** Requests while it's been asked for (it resets after ASKED_FOR_MS idle). */
  count: number;
  at: number;
}

/**
 * The latest price of every instrument the broker's live feed streams, kept
 * by the feed (SmartApiWsService) as packets arrive. Pricing that called the
 * broker's REST quote on every request (portfolio, hence the leaderboard and
 * rooms; watchlists; market orders) asks here first, and calls the broker
 * only for what the feed doesn't cover. That REST quote shares one hourly
 * limit across every user, and it's what ran out at peak.
 *
 * A price is handed out only while it's known to be current:
 * - the feed is connected;
 * - the instrument is still streaming (the feed forgets it on unsubscribe);
 * - the packet came on this connection, not one before a reconnect;
 * - the feed delivered something in the last FEED_STALL_MS, so a stalled
 *   stream (or the market being shut) sends callers back to REST;
 * - the packet came today (IST): a connection that lasts the night would
 *   otherwise serve yesterday's day range and close until a stock's first
 *   trade.
 * A price stays current between packets: an instrument that hasn't traded
 * since its last packet still has that last traded price. Currency
 * contracts are never served from here (NOT_FROM_FEED).
 */
@Injectable()
export class LivePricesService {
  private readonly prices = new Map<string, Entry>();
  /** Quote requests by `exchange:token`, least recently asked first. */
  private readonly asks = new Map<string, Ask>();
  private epoch = 0;
  private connected = false;
  private lastDataAt = 0;

  /** The feed (re)connected: what came before it is no longer trusted. */
  feedOpened(): void {
    this.epoch += 1;
    this.connected = true;
  }

  feedClosed(): void {
    this.connected = false;
  }

  /** A packet for [exchange]:[token]. */
  update(
    exchange: string,
    token: string,
    packet: FeedPacket,
    now = Date.now(),
  ): void {
    this.lastDataAt = now;
    if (!(packet.ltp > 0) || NOT_FROM_FEED.has(exchange)) return;
    this.prices.set(key(exchange, token), {
      ltp: packet.ltp,
      open: packet.open,
      high: packet.high,
      low: packet.low,
      close: packet.close,
      at: now,
      epoch: this.epoch,
    });
  }

  /** The feed stopped streaming [exchange]:[token]. */
  forget(exchange: string, token: string): void {
    this.prices.delete(key(exchange, token));
  }

  /** The current price of [exchange]:[token], or null to ask the broker. */
  price(exchange: string, token: string, now = Date.now()): LivePrice | null {
    if (!this.connected || now - this.lastDataAt > FEED_STALL_MS) return null;
    if (NOT_FROM_FEED.has(exchange)) return null;
    const e = this.prices.get(key(exchange, token));
    if (!e || e.epoch !== this.epoch || istDay(e.at) !== istDay(now)) {
      return null;
    }
    return {
      ltp: e.ltp,
      open: e.open,
      high: e.high,
      low: e.low,
      close: e.close,
      at: e.at,
    };
  }

  /**
   * A quote request for [exchange]:[token] (the app's market lists: indices,
   * movers, commodities), whether or not it was served from here. The price
   * feed streams the most-asked of these after held and watched instruments
   * (PriceFeedService), so they're served from here next time. Counted when
   * served too: else an instrument would drop off the feed once it's on it.
   */
  noteAsked(exchange: string, token: string, now = Date.now()): void {
    if (NOT_FROM_FEED.has(exchange)) return;
    const k = key(exchange, token);
    const ask = this.asks.get(k);
    this.asks.delete(k); // re-inserted last: the most recently asked
    if (ask && now - ask.at <= ASKED_FOR_MS) {
      ask.count += 1;
      ask.at = now;
      this.asks.set(k, ask);
    } else {
      this.asks.set(k, { exchange, token, count: 1, at: now });
    }
    if (this.asks.size > ASKED_CAP) {
      const oldest = this.asks.keys().next();
      if (!oldest.done) this.asks.delete(oldest.value);
    }
  }

  /** What was asked for in the last ASKED_FOR_MS, most-asked first. */
  mostAsked(now = Date.now()): { exchange: string; token: string }[] {
    const live: Ask[] = [];
    for (const [k, ask] of this.asks) {
      if (now - ask.at > ASKED_FOR_MS) this.asks.delete(k);
      else live.push(ask);
    }
    return live
      .sort((a, b) => b.count - a.count)
      .map(({ exchange, token }) => ({ exchange, token }));
  }

  stats(now = Date.now()) {
    return {
      connected: this.connected,
      current: this.connected && now - this.lastDataAt <= FEED_STALL_MS,
      prices: this.prices.size,
      lastDataAgoMs: this.lastDataAt ? now - this.lastDataAt : null,
      asked: this.asks.size,
    };
  }
}

function key(exchange: string, token: string): string {
  return `${exchange}:${token}`;
}
