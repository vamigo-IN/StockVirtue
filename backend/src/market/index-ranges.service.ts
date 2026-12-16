import { Injectable, Logger } from '@nestjs/common';
import {
  addDays,
  hhmm,
  istDate,
  istMinutes,
  segmentOf,
} from '../common/market-calendar';
import { isBrokerUnavailable } from '../smartapi/smartapi.breaker';
import { SmartApiService } from '../smartapi/smartapi.service';
import { HolidaysService } from './holidays.service';
import { Instrument } from './scrip-master.types';

/** A session's open, high and low. */
export interface DayRange {
  open: number;
  high: number;
  low: number;
}

/** What an index's daily candles say. */
interface History {
  /** The last completed session when they were read (IST date). */
  session: string;
  /** Read them again after this (ms). */
  until: number;
  /** That session's range; null when there is no candle for it. */
  day: DayRange | null;
  yearHigh: number | null;
  yearLow: number | null;
}

/** Candles change once a day; read again this often in case one came late. */
const KEEP_MS = 30 * 60_000;
/** A read that failed or came back empty is tried again after this. */
const RETRY_MS = 60_000;
/** The longest a quote waits for them. The next quote finds them ready. */
const WAIT_MS = 2_000;

/**
 * The numbers Angel One's quotes leave at 0 for an index, from its daily
 * candles: the 52-week high and low at any time, and the open, high and low
 * from the early morning until the market opens. The price and previous
 * close beside them are real, so the app showed ₹0.00 for all the rest. One
 * candle request per index every half hour (every minute while the broker
 * gives none), however many people have it open.
 *
 * null where Angel One has no candles either: the app shows a dash.
 */
@Injectable()
export class IndexRangesService {
  private readonly logger = new Logger(IndexRangesService.name);
  private readonly kept = new Map<string, History>();

  constructor(
    private readonly smartapi: SmartApiService,
    private readonly holidays: HolidaysService,
  ) {}

  /**
   * The open, high and low to show with an index's quote: the quote's own,
   * or the last session's when it has none and the market is shut. From the
   * pre-open on the price is today's, so an earlier day's range is never
   * shown beside it (the broker still sends Sensex's then): null instead.
   */
  async day(index: Instrument, quote: DayRange): Promise<DayRange | null> {
    const { kind } = this.holidays
      .calendar()
      .session(new Date(), index.exchange);
    if (kind === 'preOpen') return null;
    if (quote.open > 0 && quote.high > 0 && quote.low > 0) return quote;
    if (kind === 'open') return null;
    return (await this.history(index)).day;
  }

  /** The 52-week high and low, counting the day's range in `quote`. */
  async year(
    index: Instrument,
    quote: { high: number; low: number },
  ): Promise<{ yearHigh: number | null; yearLow: number | null }> {
    const { yearHigh, yearLow } = await this.history(index);
    if (yearHigh === null || yearLow === null) {
      return { yearHigh: null, yearLow: null };
    }
    const today = [quote.high, quote.low].filter((p) => p > 0);
    return {
      yearHigh: Math.max(yearHigh, ...today),
      yearLow: Math.min(yearLow, ...today),
    };
  }

  private async history(index: Instrument): Promise<History> {
    const now = Date.now();
    const session = istDate(
      this.holidays.calendar().lastClose(now, segmentOf(index.exchange)),
    );
    const key = `${index.exchange}:${index.token}`;
    const kept = this.kept.get(key);
    // What to show until a read succeeds: the 52-week range as last read,
    // but never an earlier session's open, high and low.
    const had: History =
      kept?.session === session
        ? kept
        : {
            session,
            until: 0,
            day: null,
            yearHigh: kept?.yearHigh ?? null,
            yearLow: kept?.yearLow ?? null,
          };
    if (now < had.until) return had;

    const read = this.read(index, session, now).then((h) => {
      const next = h ?? { ...had, until: now + RETRY_MS };
      this.kept.set(key, next);
      return next;
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<History>((resolve) => {
      timer = setTimeout(() => resolve(had), WAIT_MS);
    });
    return Promise.race([read, late]).finally(() => clearTimeout(timer));
  }

  /** A year of daily candles, or null when the broker gave none. */
  private async read(
    index: Instrument,
    session: string,
    now: number,
  ): Promise<History | null> {
    const today = istDate(now);
    try {
      const rows = await this.smartapi.getCandles({
        exchange: index.exchange,
        symboltoken: index.token,
        interval: 'ONE_DAY',
        fromdate: `${addDays(today, -365)} 00:00`,
        todate: `${today} ${hhmm(istMinutes(now))}`,
      });
      const days = rows.filter(([, o, h, l]) => o > 0 && h > 0 && l > 0);
      // The index has none, or the broker can't give them just now: either
      // way, not an answer to keep for half an hour.
      if (days.length === 0) return null;
      const last = days.find(([at]) => at.slice(0, 10) === session);
      return {
        session,
        until: now + KEEP_MS,
        day: last ? { open: last[1], high: last[2], low: last[3] } : null,
        yearHigh: Math.max(...days.map((r) => r[2])),
        yearLow: Math.min(...days.map((r) => r[3])),
      };
    } catch (err) {
      if (!isBrokerUnavailable(err)) {
        this.logger.warn(
          `daily candles for index ${index.exchange}:${index.token} ` +
            `failed: ${(err as Error).message}`,
        );
      }
      return null;
    }
  }
}
