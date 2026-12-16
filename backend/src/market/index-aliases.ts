/**
 * The index names the StockVirtue app asks for, and where each one is in
 * Angel One's scrip master.
 *
 * The app (mobile/lib/features/home/indices_universe.dart) asks
 * /market/quotes, /market/quote, /market/snapshot, /market/candles and the
 * tick socket for indices by its own short names ("NIFTYIT", "BSEMIDCAP",
 * "SENSEX50"), and matches the quotes it gets back by their `symbol`. Angel
 * files most of these indices under other names ("NIFTY IT", "S&P BSE
 * MIDCAP", "S&P BSE SENSEX 50"), so 29 of the app's 38 names found nothing
 * and the app showed those indices with no price and no chart.
 *
 * ScripMasterService.getInstrument() resolves an aliased name to Angel's
 * index row and answers under the name the app sent, so installed apps work
 * without an update. An alias never hides another listing: it applies only
 * when the name finds nothing else, or finds that same index row.
 *
 * `angel` is Angel's index row: its `name` (matched first) and its token
 * (the exchange's index code, used if Angel renames the index), as in
 * Angel's public scrip master of 6 Nov 2026. `angel: null` means the app's
 * name is already Angel's (NIFTY, SENSEX, ...): nothing to alias.
 */

export type IndexExchange = 'NSE' | 'BSE';

export interface AppIndex {
  /** The name the app sends and expects back, e.g. "NIFTYIT". */
  symbol: string;
  exchange: IndexExchange;
  /** The app's display name, e.g. "Nifty IT". */
  label: string;
  angel: { name: string; token: string | null } | null;
}

// One index per line, in the app's order: this is a table.
// prettier-ignore
export const APP_INDICES: readonly AppIndex[] = [
  // Broad market
  { symbol: 'NIFTY', exchange: 'NSE', label: 'Nifty 50', angel: null },
  { symbol: 'BANKNIFTY', exchange: 'NSE', label: 'Nifty Bank', angel: null },
  { symbol: 'SENSEX', exchange: 'BSE', label: 'BSE Sensex', angel: null },
  { symbol: 'FINNIFTY', exchange: 'NSE', label: 'Nifty Financial', angel: null },
  { symbol: 'NIFTYNXT50', exchange: 'NSE', label: 'Nifty Next 50', angel: null },
  { symbol: 'MIDCPNIFTY', exchange: 'NSE', label: 'Nifty Midcap Select', angel: null },
  { symbol: 'NIFTY100', exchange: 'NSE', label: 'Nifty 100', angel: { name: 'NIFTY 100', token: '99926012' } },
  { symbol: 'NIFTY200', exchange: 'NSE', label: 'Nifty 200', angel: { name: 'NIFTY 200', token: '99926033' } },
  { symbol: 'NIFTY500', exchange: 'NSE', label: 'Nifty 500', angel: { name: 'NIFTY 500', token: '99926004' } },
  { symbol: 'NIFTYMIDCAP100', exchange: 'NSE', label: 'Nifty Midcap 100', angel: { name: 'NIFTY MIDCAP 100', token: '99926011' } },
  { symbol: 'NIFTYMIDCAP150', exchange: 'NSE', label: 'Nifty Midcap 150', angel: { name: 'NIFTY MIDCAP 150', token: '99926060' } },
  { symbol: 'NIFTYSMLCAP100', exchange: 'NSE', label: 'Nifty Smallcap 100', angel: { name: 'NIFTY SMLCAP 100', token: '99926032' } },
  { symbol: 'NIFTYSMLCAP250', exchange: 'NSE', label: 'Nifty Smallcap 250', angel: { name: 'NIFTY SMLCAP 250', token: '99926062' } },
  // Frozen at Angel (FROZEN_INDEX_ROWS below), so these four find nothing.
  // Installed apps still ask for them: the API says they aren't available.
  { symbol: 'BSE100', exchange: 'BSE', label: 'BSE 100', angel: { name: 'S&P BSE 100', token: '99919002' } },
  { symbol: 'BSE500', exchange: 'BSE', label: 'BSE 500', angel: { name: 'S&P BSE 500', token: '99919004' } },
  { symbol: 'BSEMIDCAP', exchange: 'BSE', label: 'BSE Midcap', angel: { name: 'S&P BSE MIDCAP', token: '99919016' } },
  { symbol: 'BSESMLCAP', exchange: 'BSE', label: 'BSE Smallcap', angel: { name: 'S&P BSE SMALLCAP', token: '99919017' } },
  // Sectoral
  { symbol: 'NIFTYAUTO', exchange: 'NSE', label: 'Nifty Auto', angel: { name: 'NIFTY AUTO', token: '99926029' } },
  { symbol: 'NIFTYIT', exchange: 'NSE', label: 'Nifty IT', angel: { name: 'NIFTY IT', token: '99926008' } },
  { symbol: 'NIFTYPHARMA', exchange: 'NSE', label: 'Nifty Pharma', angel: { name: 'NIFTY PHARMA', token: '99926023' } },
  { symbol: 'NIFTYFMCG', exchange: 'NSE', label: 'Nifty FMCG', angel: { name: 'NIFTY FMCG', token: '99926021' } },
  { symbol: 'NIFTYMETAL', exchange: 'NSE', label: 'Nifty Metal', angel: { name: 'NIFTY METAL', token: '99926030' } },
  { symbol: 'NIFTYREALTY', exchange: 'NSE', label: 'Nifty Realty', angel: { name: 'NIFTY REALTY', token: '99926018' } },
  { symbol: 'NIFTYENERGY', exchange: 'NSE', label: 'Nifty Energy', angel: { name: 'NIFTY ENERGY', token: '99926020' } },
  { symbol: 'NIFTYMEDIA', exchange: 'NSE', label: 'Nifty Media', angel: { name: 'NIFTY MEDIA', token: '99926031' } },
  { symbol: 'NIFTYPSUBANK', exchange: 'NSE', label: 'Nifty PSU Bank', angel: { name: 'NIFTY PSU BANK', token: '99926025' } },
  { symbol: 'NIFTYPVTBANK', exchange: 'NSE', label: 'Nifty Private Bank', angel: { name: 'NIFTY PVT BANK', token: '99926047' } },
  // Not in Angel's file at all (6 Nov 2026). Listed under NSE's short names,
  // so they resolve by themselves if Angel adds them; until then the API
  // says they aren't available (unavailableIndex below).
  { symbol: 'NIFTYHEALTHCARE', exchange: 'NSE', label: 'Nifty Healthcare', angel: { name: 'NIFTY HEALTHCARE', token: null } },
  { symbol: 'NIFTYCONSUMERDURABLES', exchange: 'NSE', label: 'Nifty Consumer Durables', angel: { name: 'NIFTY CONSR DURBL', token: null } },
  { symbol: 'NIFTYOILGAS', exchange: 'NSE', label: 'Nifty Oil & Gas', angel: { name: 'NIFTY OIL AND GAS', token: null } },
  { symbol: 'BANKEX', exchange: 'BSE', label: 'BSE Bankex', angel: null },
  // Strategy
  { symbol: 'NIFTYCPSE', exchange: 'NSE', label: 'Nifty CPSE', angel: { name: 'NIFTY CPSE', token: '99926041' } },
  { symbol: 'NIFTYPSE', exchange: 'NSE', label: 'Nifty PSE', angel: { name: 'NIFTY PSE', token: '99926024' } },
  { symbol: 'NIFTYMNC', exchange: 'NSE', label: 'Nifty MNC', angel: { name: 'NIFTY MNC', token: '99926022' } },
  { symbol: 'NIFTYCOMMODITIES', exchange: 'NSE', label: 'Nifty Commodities', angel: { name: 'NIFTY COMMODITIES', token: '99926035' } },
  { symbol: 'NIFTYINFRA', exchange: 'NSE', label: 'Nifty Infrastructure', angel: { name: 'NIFTY INFRA', token: '99926019' } },
  { symbol: 'NIFTYSERVSECTOR', exchange: 'NSE', label: 'Nifty Services', angel: { name: 'NIFTY SERV SECTOR', token: '99926026' } },
  // Angel's row is "SNSX50"; its BFO options are named SENSEX50, like the app.
  { symbol: 'SENSEX50', exchange: 'BSE', label: 'BSE Sensex 50', angel: { name: 'S&P BSE SENSEX 50', token: '99919082' } },
];

/** The app's names that Angel files under another name. */
export const INDEX_ALIASES: readonly (AppIndex & {
  angel: NonNullable<AppIndex['angel']>;
})[] = APP_INDICES.filter(
  (i): i is AppIndex & { angel: NonNullable<AppIndex['angel']> } =>
    i.angel !== null,
);

/**
 * Index rows Angel still lists but has stopped pricing: the price it sends
 * doesn't move, even in market hours, and there is no open, high, low or
 * chart. (On 16 Dec 2026 BSE Midcap stayed at 44,828.77, down 3.64%, from
 * before the open on.) ScripMasterService leaves them out, so nothing finds
 * them: lists, search, charts, watchlists. Take a row off this list if its
 * price comes back.
 */
const FROZEN_INDEX_ROWS: ReadonlySet<string> = new Set([
  'BSE:99919002', // S&P BSE 100
  'BSE:99919004', // S&P BSE 500
  'BSE:99919016', // S&P BSE MIDCAP
  'BSE:99919017', // S&P BSE SMALLCAP
]);

/** Whether an exchange's token is an index Angel has stopped pricing. */
export function isFrozenIndex(exchange: string, token: string): boolean {
  return FROZEN_INDEX_ROWS.has(`${exchange}:${token}`);
}

/** Why an index the app lists has no price or chart. */
export const INDEX_NOT_AVAILABLE = 'Not available from our data provider';

const BY_KEY = new Map<string, AppIndex>(
  APP_INDICES.map((i) => [`${i.exchange}:${i.symbol}`, i]),
);

/** The app's entry for this name on this exchange, if the app lists it. */
export function appIndex(symbol: string, exchange: string): AppIndex | null {
  return (
    BY_KEY.get(`${exchange.toUpperCase()}:${symbol.trim().toUpperCase()}`) ??
    null
  );
}

/**
 * The answer for an index the app lists that the scrip master can't
 * resolve (Angel has no row for it, or has stopped pricing it): call it once
 * getInstrument() came back null. Null for every other name, which keeps its
 * usual not-found answer.
 */
export function unavailableIndex(
  symbol: string,
  exchange: string,
): {
  symbol: string;
  exchange: IndexExchange;
  name: string;
  reason: string;
} | null {
  const entry = appIndex(symbol, exchange);
  return entry
    ? {
        symbol: entry.symbol,
        exchange: entry.exchange,
        name: entry.label,
        reason: INDEX_NOT_AVAILABLE,
      }
    : null;
}
