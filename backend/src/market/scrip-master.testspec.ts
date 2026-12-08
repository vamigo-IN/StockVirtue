/**
 * LOCAL TEST HELPER (never staged): a small scrip master copied from Angel
 * One's public OpenAPIScripMaster.json of 6 Nov 2026, for the index-twin
 * specs. The name ends in "spec.ts" so tsconfig.build.json leaves it out of
 * the build; it isn't ".spec.ts", so jest doesn't run it as a suite.
 *
 * Angel lists each F&O index twice on NSE and BSE: the index row
 * (instrumenttype AMXIDX) and a share-typed row (instrumenttype "") with the
 * exchange's own index code. Both are below, in the file's own order (index
 * rows first), with the rows that look alike but are not twins.
 */
import { ScripMasterService } from './scrip-master.service';
import { RawScripMasterEntry } from './scrip-master.types';

function row(
  token: string,
  symbol: string,
  name: string,
  instrumenttype: string,
  exch_seg: string,
  more: Partial<RawScripMasterEntry> = {},
): RawScripMasterEntry {
  const index = instrumenttype === 'AMXIDX';
  return {
    token,
    symbol,
    name,
    expiry: '',
    strike: index ? '0.000000' : '-1.000000',
    lotsize: '1',
    instrumenttype,
    exch_seg,
    tick_size: index ? '0.000000' : '5.000000',
    ...more,
  };
}

export const RAW_ROWS: readonly RawScripMasterEntry[] = [
  // Index rows (AMXIDX).
  row('99926000', 'Nifty 50', 'NIFTY', 'AMXIDX', 'NSE'),
  row('99926008', 'Nifty IT', 'NIFTY IT', 'AMXIDX', 'NSE'),
  row('99926009', 'Nifty Bank', 'BANKNIFTY', 'AMXIDX', 'NSE'),
  row('99926013', 'Nifty Next 50', 'NIFTYNXT50', 'AMXIDX', 'NSE'),
  row('99926017', 'India VIX', 'INDIA VIX', 'AMXIDX', 'NSE'),
  row('99926037', 'Nifty Fin Service', 'FINNIFTY', 'AMXIDX', 'NSE'),
  row('99926074', 'NIFTY MID SELECT', 'MIDCPNIFTY', 'AMXIDX', 'NSE'),
  row('99919000', 'SENSEX', 'SENSEX', 'AMXIDX', 'BSE'),
  row('99919012', 'BANKEX', 'BANKEX', 'AMXIDX', 'BSE'),
  row('99919014', 'METAL', 'S&P BSE METAL', 'AMXIDX', 'BSE'),
  // Shares.
  row('2885', 'RELIANCE-EQ', 'RELIANCE', '', 'NSE'),
  row('10576', 'NIFTYBEES-EQ', 'NIFTYBEES', '', 'NSE'),
  row('500325', 'RELIANCE', 'RELIANCE', '', 'BSE'),
  // A BSE security whose symbol is the Metal index's SYMBOL, not its name.
  row('544268', 'METAL', 'METAL', '', 'BSE'),
  // The share-typed index code rows ("twins").
  row('26000', 'NIFTY', 'NIFTY', '', 'NSE'),
  row('26013', 'NIFTYNXT50', 'NIFTYNXT50', '', 'NSE'),
  row('26074', 'MIDCPNIFTY', 'MIDCPNIFTY', '', 'NSE', { lotsize: '-1' }),
  row('26009', 'BANKNIFTY', 'BANKNIFTY', '', 'NSE'),
  row('26037', 'FINNIFTY', 'FINNIFTY', '', 'NSE'),
  row('12', 'BANKEX', 'BANKEX', '', 'BSE'),
  // BSE's code rows for Sensex and Sensex 50 carry other names: not twins.
  row('1', 'BSX', 'BSX', '', 'BSE'),
  row('47', 'SX50', 'SX50', '', 'BSE'),
  // A Nifty future, named after its underlying.
  row('57000', 'NIFTY24NOV26FUT', 'NIFTY', 'FUTIDX', 'NFO', {
    expiry: '24NOV2026',
    lotsize: '65',
  }),
];

/** The twins in RAW_ROWS: share-typed code row → its index row. */
export const TWINS: readonly {
  exchange: 'NSE' | 'BSE';
  symbol: string;
  code: string;
  index: string;
  indexSymbol: string;
}[] = [
  { exchange: 'NSE', symbol: 'NIFTY', code: '26000', index: '99926000', indexSymbol: 'Nifty 50' },
  { exchange: 'NSE', symbol: 'BANKNIFTY', code: '26009', index: '99926009', indexSymbol: 'Nifty Bank' },
  { exchange: 'NSE', symbol: 'FINNIFTY', code: '26037', index: '99926037', indexSymbol: 'Nifty Fin Service' },
  { exchange: 'NSE', symbol: 'MIDCPNIFTY', code: '26074', index: '99926074', indexSymbol: 'NIFTY MID SELECT' },
  { exchange: 'NSE', symbol: 'NIFTYNXT50', code: '26013', index: '99926013', indexSymbol: 'Nifty Next 50' },
  { exchange: 'BSE', symbol: 'BANKEX', code: '12', index: '99919012', indexSymbol: 'BANKEX' },
];

/** A ScripMasterService loaded with `rows` (default RAW_ROWS), offline. */
export function loadedScripMaster(
  rows: readonly RawScripMasterEntry[] = RAW_ROWS,
): ScripMasterService {
  const service = new ScripMasterService();
  (
    service as unknown as {
      indexInstruments(raw: RawScripMasterEntry[]): void;
    }
  ).indexInstruments([...rows]);
  return service;
}
