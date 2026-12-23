import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import axios from 'axios';
import { normalizedLotSize } from '../common/contract-specs';
import { Exchange, isExchange } from '../common/exchange';
import { INDEX_ALIASES, isFrozenIndex } from './index-aliases';
import { Instrument, RawScripMasterEntry } from './scrip-master.types';

const SCRIP_MASTER_URL =
  'https://margincalculator.angelbroking.com/OpenAPI_File/files/OpenAPIScripMaster.json';
const CACHE_DIR = path.resolve(process.cwd(), '.cache');
const CACHE_FILE = path.join(CACHE_DIR, 'scrip-master.json');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
// Angel republishes the scrip master each morning before the pre-open; pull
// it at 08:40 IST (03:10 UTC) so new listings, fresh F&O series and rolled
// MCX contracts become tradeable without a restart.
const DAILY_REFRESH_UTC = { hour: 3, minute: 10 };
const REFRESH_RETRY_MS = 20 * 60 * 1000;
// NSE's share series: the regular market (EQ), trade-for-trade (BE, BZ) and
// the SME boards (SM, ST). A company's warrants (W1), partly paid shares (D1)
// and bonds (N1…) can sit under its name too, at other prices.
const NSE_SHARE_SERIES = /-(EQ|BE|BZ|SM|ST)$/;
// NSE currency pairs have a monthly futures series ("USDINR26DECFUT", the
// contract brokers quote as USD/INR) and weekly ones ("USDINR26D24FUT",
// "USDINR27101FUT": the year, a month code 1-9/O/N/D, then the day), which
// trade thinly and often not at all.
const MONTHLY_CURRENCY_FUTURE =
  /\d{2}(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)FUT$/;

@Injectable()
export class ScripMasterService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ScripMasterService.name);
  private refreshTimer: NodeJS.Timeout | null = null;

  private instruments: Instrument[] = [];
  private byToken = new Map<string, Instrument>();
  private equityBySymbol = new Map<string, Instrument>();
  private equityByName = new Map<string, Instrument[]>();
  // F&O lookups
  private optionsByUnderlying = new Map<string, Instrument[]>();
  private futuresByUnderlying = new Map<string, Instrument[]>();
  private bySymbolExchange = new Map<string, Instrument>();
  // Indices (AMXIDX etc.) — separate from equities but searchable.
  private indices: Instrument[] = [];
  // Share-typed index-code rows ("EX:token") → the index row they stand for.
  private indexTwins = new Map<string, Instrument>();
  // The app's own index names ("EX:NIFTYIT", index-aliases.ts) → Angel's
  // index row, carrying the app's name.
  private indexAliases = new Map<string, Instrument>();
  private loadedAt: Date | null = null;
  private readonly loadListeners = new Set<() => void>();

  async onModuleInit() {
    try {
      await this.load();
    } catch (err) {
      this.logger.error(
        `Scrip master init failed: ${(err as Error).message}`,
      );
    }
    this.scheduleDailyRefresh();
  }

  onModuleDestroy() {
    if (this.refreshTimer) clearTimeout(this.refreshTimer);
  }

  private scheduleDailyRefresh(delayOverrideMs?: number) {
    const now = new Date();
    const next = new Date(now);
    next.setUTCHours(DAILY_REFRESH_UTC.hour, DAILY_REFRESH_UTC.minute, 0, 0);
    if (next <= now) next.setUTCDate(next.getUTCDate() + 1);
    const delay = delayOverrideMs ?? next.getTime() - now.getTime();
    this.refreshTimer = setTimeout(() => {
      this.refresh()
        .then(() => this.scheduleDailyRefresh())
        .catch((err: unknown) => {
          this.logger.warn(
            `Daily scrip-master refresh failed, retrying: ${(err as Error).message}`,
          );
          this.scheduleDailyRefresh(REFRESH_RETRY_MS);
        });
    }, delay);
    this.refreshTimer.unref?.();
  }

  isReady(): boolean {
    return this.instruments.length > 0;
  }

  stats() {
    return {
      ready: this.isReady(),
      total: this.instruments.length,
      equities: this.equityBySymbol.size,
      indices: this.indices.length,
      indexTwins: this.indexTwins.size,
      indexAliases: this.indexAliases.size,
      optionUnderlyings: this.optionsByUnderlying.size,
      futureUnderlyings: this.futuresByUnderlying.size,
      loadedAt: this.loadedAt?.toISOString() ?? null,
    };
  }

  /** Generic resolver — works for equities AND F&O symbols. */
  getInstrument(symbolOrTrading: string, exchange: Exchange): Instrument | null {
    const upper = symbolOrTrading.toUpperCase();
    const found =
      this.bySymbolExchange.get(`${exchange}:${upper}`) ??
      this.equityBySymbol.get(`${exchange}:${upper}`) ??
      this.equityBySymbol.get(`${exchange}:${upper}-EQ`) ??
      this.byName(exchange, upper) ??
      null;
    // The app's own index names ("NIFTYIT" for Angel's "NIFTY IT"): the
    // index row, under the name the app asked for (index-aliases.ts). Never
    // in place of another listing that carries the name.
    const alias = this.indexAliases.get(`${exchange}:${upper}`);
    if (alias && (!found || found.token === alias.token)) return alias;
    return found;
  }

  getByToken(exchange: Exchange, token: string): Instrument | null {
    return this.byToken.get(`${exchange}:${token}`) ?? null;
  }

  /**
   * Where a company's shares trade on an exchange today: the rows under its
   * name (an NSE symbol such as "NECCLTD") in a share series; BSE lists one
   * row a scrip. NSE moves stocks between series (EQ to BE for
   * trade-for-trade, and back), which renames the listing and can renumber
   * its token, so this finds the shares once the listing a position was
   * opened under is gone.
   */
  sharesOf(exchange: Exchange, name: string): Instrument[] {
    const rows =
      this.equityByName.get(`${exchange}:${name.toUpperCase()}`) ?? [];
    return exchange === 'NSE'
      ? rows.filter((i) => NSE_SHARE_SERIES.test(i.symbol.toUpperCase()))
      : rows;
  }

  /**
   * The listing a holding's shares moved to, once the holding's own listing
   * (its token) no longer lists them: the one share-series row under its
   * name (sharesOf) with another token. NSE moves stocks between series (EQ
   * to BE for trade-for-trade, an SME board to EQ), which renames the
   * listing and can renumber its token: NECCLTD-EQ 13522 became NECCLTD-BE
   * 13533 in Dec 2026. Null while the own token still lists those shares,
   * when they trade nowhere (suspended, delisted), when they trade under
   * more than one listing (ambiguous), or before the master has loaded.
   */
  movedTo(exchange: string, token: string, name: string): Instrument | null {
    if ((exchange !== 'NSE' && exchange !== 'BSE') || !this.isReady()) {
      return null;
    }
    const own = this.getByToken(exchange, token);
    if (own?.isEquity && own.name.toUpperCase() === name.toUpperCase()) {
      return null;
    }
    const shares = this.sharesOf(exchange, name).filter(
      (i) => i.token !== token,
    );
    return shares.length === 1 ? shares[0] : null;
  }

  /**
   * Calls [listener] after every load of the scrip master: at start-up and
   * after each refresh. Returns a function that removes it.
   */
  onLoaded(listener: () => void): () => void {
    this.loadListeners.add(listener);
    return () => this.loadListeners.delete(listener);
  }

  /**
   * A company's listing by its name: a share series first, so a stock NSE
   * has moved out of EQ resolves to its shares (NECCLTD-BE), not to its
   * warrants or bonds listed under the same name.
   */
  private byName(exchange: Exchange, name: string): Instrument | undefined {
    return (
      this.sharesOf(exchange, name)[0] ??
      this.equityByName.get(`${exchange}:${name.toUpperCase()}`)?.[0]
    );
  }

  /**
   * The index row that a share-typed index-code row stands for, else null.
   *
   * Angel lists each F&O index twice on NSE and BSE: the index row
   * (instrumenttype AMXIDX: NSE 99926000, symbol "Nifty 50", name "NIFTY")
   * and a row with an empty instrumenttype carrying the exchange's own index
   * code (NSE 26000, symbol and name "NIFTY"). The short name resolves to
   * the second one. Quotes and ticks answer for both tokens, but SmartAPI's
   * historical API has candles only for the index row, so candle requests
   * ask for it (MarketService.getCandles).
   */
  indexTwin(inst: Instrument): Instrument | null {
    return this.indexTwins.get(`${inst.exchange}:${inst.token}`) ?? null;
  }

  /// True when the underlying has at least one live (unexpired) option
  /// contract on any F&O segment — i.e. an option chain can actually be
  /// shown. Only ~200 stocks are in NSE's F&O list, so most equities don't.
  hasLiveOptions(underlying: string): boolean {
    return this.hasLive(this.optionsByUnderlying, underlying);
  }

  /// True when the underlying has at least one live futures contract.
  hasLiveFutures(underlying: string): boolean {
    return this.hasLive(this.futuresByUnderlying, underlying);
  }

  private hasLive(index: Map<string, Instrument[]>, underlying: string) {
    const list = index.get(underlying.toUpperCase());
    if (!list || list.length === 0) return false;
    // Yesterday cutoff — an expiry-day contract still counts.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    return list.some(
      (i) => !i.expiry || parseExpiryToMs(i.expiry) >= cutoff,
    );
  }

  /** Returns the set of available expiries for an option-bearing underlying. */
  getExpiries(underlying: string): string[] {
    const list = this.optionsByUnderlying.get(underlying.toUpperCase()) ?? [];
    const set = new Set<string>();
    // Skip series that have already expired (the master can still carry them
    // until its next daily refresh) — an expiry-day series still counts.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    for (const inst of list) {
      if (inst.expiry && parseExpiryToMs(inst.expiry) >= cutoff) {
        set.add(inst.expiry);
      }
    }
    return Array.from(set).sort(
      (a, b) => parseExpiryToMs(a) - parseExpiryToMs(b),
    );
  }

  /**
   * Front-month (nearest non-expired) future contract for an underlying,
   * optionally constrained to an exchange (e.g. 'MCX' for commodities).
   * On CDS that is the nearest monthly contract: a currency pair's weekly
   * futures are skipped (MONTHLY_CURRENCY_FUTURE) while it has monthly ones.
   * Falls back to the whole list's first entry if none look unexpired
   * (keeps the commodities screen populated over weekends / holidays).
   */
  getNearestFuture(
    underlying: string,
    exchange?: Exchange,
    /// Roll to the next series when the nearest one expires within this many
    /// days — the way a broker's commodity watchlist moves traders off a
    /// contract that's about to be cash-settled. 0 = never roll.
    rollWithinDays = 0,
  ): Instrument | null {
    const list = this.futuresByUnderlying.get(underlying.toUpperCase()) ?? [];
    const onExchange = exchange
      ? list.filter((i) => i.exchange === exchange)
      : list;
    const monthly =
      exchange === 'CDS'
        ? onExchange.filter((i) =>
            MONTHLY_CURRENCY_FUTURE.test(i.symbol.toUpperCase()),
          )
        : [];
    const scoped = monthly.length > 0 ? monthly : onExchange;
    if (scoped.length === 0) return null;
    // Yesterday cutoff so an expiry-day contract still counts as tradeable.
    const cutoff = Date.now() - 24 * 60 * 60 * 1000;
    const live = scoped
      .filter((i) => i.expiry && parseExpiryToMs(i.expiry) >= cutoff)
      .sort((a, b) => parseExpiryToMs(a.expiry!) - parseExpiryToMs(b.expiry!));
    if (rollWithinDays > 0 && live.length > 1) {
      const rollBefore = Date.now() + rollWithinDays * 24 * 60 * 60 * 1000;
      if (parseExpiryToMs(live[0].expiry!) < rollBefore) return live[1];
    }
    return live[0] ?? scoped[0];
  }

  /**
   * Returns the option chain at a specific expiry as an array of strikes,
   * each carrying optional `call` (CE) and `put` (PE) instruments.
   */
  getOptionChain(
    underlying: string,
    expiry: string,
  ): { strike: number; call: Instrument | null; put: Instrument | null }[] {
    const list = this.optionsByUnderlying.get(underlying.toUpperCase()) ?? [];
    const byStrike = new Map<
      number,
      { strike: number; call: Instrument | null; put: Instrument | null }
    >();
    for (const inst of list) {
      if (inst.expiry !== expiry || inst.strike === null) continue;
      let entry = byStrike.get(inst.strike);
      if (!entry) {
        entry = { strike: inst.strike, call: null, put: null };
        byStrike.set(inst.strike, entry);
      }
      const isCall = inst.symbol.toUpperCase().endsWith('CE');
      if (isCall) entry.call = inst;
      else entry.put = inst;
    }
    return Array.from(byStrike.values()).sort((a, b) => a.strike - b.strike);
  }

  getEquity(symbol: string, exchange: Exchange = 'NSE'): Instrument | null {
    const upper = symbol.toUpperCase();
    return (
      this.equityBySymbol.get(`${exchange}:${upper}`) ??
      this.equityBySymbol.get(`${exchange}:${upper}-EQ`) ??
      this.byName(exchange, upper) ??
      null
    );
  }

  searchEquities(
    query: string,
    exchange: Exchange = 'NSE',
    limit = 20,
  ): Instrument[] {
    const q = query.trim().toUpperCase();
    if (!q) return [];

    const prefix: Instrument[] = [];
    const contains: Instrument[] = [];
    for (const inst of this.equityBySymbol.values()) {
      if (inst.exchange !== exchange) continue;
      const name = inst.name.toUpperCase();
      const sym = inst.symbol.toUpperCase();
      if (name.startsWith(q) || sym.startsWith(q)) {
        prefix.push(inst);
      } else if (name.includes(q) || sym.includes(q)) {
        contains.push(inst);
      }
    }
    prefix.sort((a, b) => a.name.length - b.name.length);
    return [...prefix, ...contains].slice(0, limit);
  }

  /**
   * Like {@link searchEquities} but also returns matching indices (NIFTY 50,
   * BANKNIFTY, etc.). Indices are not tradeable spot but are the underlying
   * for F&O, so users need to discover them to find option chains.
   */
  searchInstruments(
    query: string,
    exchange: Exchange = 'NSE',
    limit = 20,
  ): Instrument[] {
    const q = query.trim().toUpperCase();
    if (!q) return [];

    const prefix: Instrument[] = [];
    const contains: Instrument[] = [];
    const sources: Iterable<Instrument>[] = [
      this.equityBySymbol.values(),
      this.indices,
    ];
    for (const source of sources) {
      for (const inst of source) {
        if (inst.exchange !== exchange) continue;
        const name = inst.name.toUpperCase();
        const sym = inst.symbol.toUpperCase();
        if (name.startsWith(q) || sym.startsWith(q)) {
          prefix.push(inst);
        } else if (name.includes(q) || sym.includes(q)) {
          contains.push(inst);
        }
      }
    }
    prefix.sort((a, b) => a.name.length - b.name.length);
    return [...prefix, ...contains].slice(0, limit);
  }

  async refresh() {
    await this.downloadFresh();
    await this.load();
    return this.stats();
  }

  private async load() {
    const raw = await this.loadRaw();
    this.indexInstruments(raw);
    this.loadedAt = new Date();
    this.logger.log(
      `Loaded ${this.instruments.length} instruments ` +
        `(${this.equityBySymbol.size} equities, ` +
        `${this.optionsByUnderlying.size} option underlyings, ` +
        `${this.futuresByUnderlying.size} future underlyings, ` +
        `${this.indexTwins.size} index code rows, ` +
        `${this.indexAliases.size} of ${INDEX_ALIASES.length} app index aliases)`,
    );
    for (const listener of this.loadListeners) {
      try {
        listener();
      } catch (err) {
        this.logger.warn(
          `Scrip master load listener failed: ${(err as Error).message}`,
        );
      }
    }
  }

  private async loadRaw(): Promise<RawScripMasterEntry[]> {
    const cached = await this.tryLoadCache();
    if (cached) {
      this.logger.log('Using cached scrip master');
      return cached;
    }
    return this.downloadFresh();
  }

  private async tryLoadCache(): Promise<RawScripMasterEntry[] | null> {
    try {
      const stat = await fs.stat(CACHE_FILE);
      if (Date.now() - stat.mtimeMs > CACHE_TTL_MS) {
        this.logger.log('Cached scrip master is stale — re-downloading');
        return null;
      }
      const body = await fs.readFile(CACHE_FILE, 'utf-8');
      return JSON.parse(body) as RawScripMasterEntry[];
    } catch {
      return null;
    }
  }

  private async downloadFresh(): Promise<RawScripMasterEntry[]> {
    this.logger.log(`Downloading scrip master from ${SCRIP_MASTER_URL}`);
    const start = Date.now();
    const { data } = await axios.get<RawScripMasterEntry[]>(SCRIP_MASTER_URL, {
      timeout: 60000,
      responseType: 'json',
      maxContentLength: 100 * 1024 * 1024,
      maxBodyLength: 100 * 1024 * 1024,
    });
    await fs.mkdir(CACHE_DIR, { recursive: true });
    await fs.writeFile(CACHE_FILE, JSON.stringify(data));
    this.logger.log(
      `Downloaded ${data.length} instruments in ${Date.now() - start}ms`,
    );
    return data;
  }

  private indexInstruments(raw: RawScripMasterEntry[]) {
    const instruments: Instrument[] = [];
    const byToken = new Map<string, Instrument>();
    const equityBySymbol = new Map<string, Instrument>();
    const equityByName = new Map<string, Instrument[]>();
    const optionsByUnderlying = new Map<string, Instrument[]>();
    const futuresByUnderlying = new Map<string, Instrument[]>();
    const bySymbolExchange = new Map<string, Instrument>();
    const indices: Instrument[] = [];

    for (const r of raw) {
      if (!isExchange(r.exch_seg)) continue;
      const exchange = r.exch_seg;
      if (isFrozenIndex(exchange, r.token)) continue;
      const isEquity =
        r.instrumenttype === '' && (exchange === 'NSE' || exchange === 'BSE');
      const isOption = r.instrumenttype.startsWith('OPT');
      const isFuture = r.instrumenttype.startsWith('FUT');
      // Strike in the scrip master is stored as paise (e.g., 2450000 = ₹24500).
      const strikeRaw = parseFloat(r.strike);
      const strike =
        Number.isFinite(strikeRaw) && strikeRaw > 0 ? strikeRaw / 100 : null;
      const rawLotSize = parseInt(r.lotsize, 10) || 1;
      const inst: Instrument = {
        token: r.token,
        symbol: r.symbol,
        name: r.name,
        exchange,
        instrumentType: r.instrumenttype,
        // MCX lots are re-expressed in quotation units so price × quantity
        // is the real contract value (GOLD: 1 kg lot = 100 × 10 g).
        lotSize: normalizedLotSize(exchange, r.name, rawLotSize),
        rawLotSize,
        tickSize: parseFloat(r.tick_size) || 0.05,
        expiry: r.expiry || null,
        strike,
        isEquity,
      };
      instruments.push(inst);
      byToken.set(`${exchange}:${inst.token}`, inst);
      bySymbolExchange.set(
        `${exchange}:${inst.symbol.toUpperCase()}`,
        inst,
      );
      // Also index the friendly `name` field so callers can resolve indices
      // (Angel One ships them with `symbol: "Nifty 50"` and `name: "NIFTY"`,
      // and we standardise on the short name everywhere on the client).
      const isIndex =
        (r.instrumenttype === 'AMXIDX' || r.instrumenttype === 'INDEX') &&
        (exchange === 'NSE' || exchange === 'BSE');
      if (isIndex && inst.symbol.toUpperCase() !== inst.name.toUpperCase()) {
        const nameKey = `${exchange}:${inst.name.toUpperCase()}`;
        // Don't clobber an existing entry (e.g. an equity sharing the name).
        if (!bySymbolExchange.has(nameKey)) {
          bySymbolExchange.set(nameKey, inst);
        }
      }
      if (isEquity) {
        const symKey = `${exchange}:${inst.symbol.toUpperCase()}`;
        const nameKey = `${exchange}:${inst.name.toUpperCase()}`;
        equityBySymbol.set(symKey, inst);
        const list = equityByName.get(nameKey) ?? [];
        list.push(inst);
        equityByName.set(nameKey, list);
      } else if (isOption) {
        const key = inst.name.toUpperCase();
        const list = optionsByUnderlying.get(key) ?? [];
        list.push(inst);
        optionsByUnderlying.set(key, list);
      } else if (isFuture) {
        const key = inst.name.toUpperCase();
        const list = futuresByUnderlying.get(key) ?? [];
        list.push(inst);
        futuresByUnderlying.set(key, list);
      } else if (
        // Indices: AMXIDX (NSE-style) and other index codes on NSE/BSE.
        (r.instrumenttype === 'AMXIDX' || r.instrumenttype === 'INDEX') &&
        (exchange === 'NSE' || exchange === 'BSE')
      ) {
        indices.push(inst);
      }
    }

    // A share-typed row whose symbol and name are both an index's name on
    // the same exchange is that index's code row (see indexTwin). Matching
    // the index NAME, not its symbol, leaves real listings alone: BSE 544268
    // "METAL" is a security, while the BSE Metal index is named
    // "S&P BSE METAL".
    const indexByName = new Map<string, Instrument>();
    for (const inst of indices) {
      indexByName.set(`${inst.exchange}:${inst.name.toUpperCase()}`, inst);
    }
    const indexTwins = new Map<string, Instrument>();
    for (const inst of instruments) {
      if (!inst.isEquity) continue;
      const symbol = inst.symbol.toUpperCase();
      if (symbol !== inst.name.toUpperCase()) continue;
      const index = indexByName.get(`${inst.exchange}:${symbol}`);
      if (index) indexTwins.set(`${inst.exchange}:${inst.token}`, index);
    }

    // The app's index names: Angel's index row by its name, else by its
    // token (the exchange's index code) if Angel renamed it. A copy, so the
    // answers carry the app's name and Angel's row stays as it is.
    const indexAliases = new Map<string, Instrument>();
    for (const a of INDEX_ALIASES) {
      const byCode = a.angel.token
        ? byToken.get(`${a.exchange}:${a.angel.token}`)
        : undefined;
      const row =
        indexByName.get(`${a.exchange}:${a.angel.name.toUpperCase()}`) ??
        (byCode && indices.includes(byCode) ? byCode : undefined);
      if (row) {
        indexAliases.set(`${a.exchange}:${a.symbol}`, {
          ...row,
          name: a.symbol,
        });
      }
    }

    this.instruments = instruments;
    this.byToken = byToken;
    this.equityBySymbol = equityBySymbol;
    this.equityByName = equityByName;
    this.optionsByUnderlying = optionsByUnderlying;
    this.futuresByUnderlying = futuresByUnderlying;
    this.bySymbolExchange = bySymbolExchange;
    this.indices = indices;
    this.indexTwins = indexTwins;
    this.indexAliases = indexAliases;
  }
}

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

// Angel One uses DDMMMYYYY (e.g., "30JAN2025"); parse to ms-epoch for sorting.
function parseExpiryToMs(expiry: string): number {
  const m = /^(\d{1,2})([A-Z]{3})(\d{4})$/.exec(expiry);
  if (!m) return Number.MAX_SAFE_INTEGER;
  const day = parseInt(m[1], 10);
  const mon = MONTHS[m[2]];
  const year = parseInt(m[3], 10);
  if (mon === undefined) return Number.MAX_SAFE_INTEGER;
  return Date.UTC(year, mon, day);
}
