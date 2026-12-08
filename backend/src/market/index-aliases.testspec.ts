/**
 * LOCAL TEST HELPER (never staged): the app's indices in a small scrip
 * master, for the N1 index-name specs. Every row below is copied verbatim,
 * in the file's own order, from Angel One's public OpenAPIScripMaster.json
 * of 6 Nov 2026 (P/n1/tools/gen-testspec-rows.cjs). The name ends in
 * "spec.ts" so tsconfig.build.json leaves it out of the build; it isn't
 * ".spec.ts", so jest doesn't run it as a suite.
 *
 * It holds the index row of each of the app's 38 index names that Angel
 * has (35), the six F&O indices' share-typed code rows, and look-alikes:
 * NSE "HEALTHCARE" is a security, not the Nifty Healthcare index; BSE
 * 544268 "METAL" is a security, not the S&P BSE METAL index.
 */
import { RawScripMasterEntry } from './scrip-master.types';
import { loadedScripMaster } from './scrip-master.testspec';

// prettier-ignore
export const APP_INDEX_ROWS: readonly RawScripMasterEntry[] = [
  { token: '99926000', symbol: 'Nifty 50', name: 'NIFTY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926004', symbol: 'Nifty 500', name: 'NIFTY 500', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926008', symbol: 'Nifty IT', name: 'NIFTY IT', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926009', symbol: 'Nifty Bank', name: 'BANKNIFTY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926011', symbol: 'NIFTY MIDCAP 100', name: 'NIFTY MIDCAP 100', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926012', symbol: 'Nifty 100', name: 'NIFTY 100', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926013', symbol: 'Nifty Next 50', name: 'NIFTYNXT50', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926017', symbol: 'India VIX', name: 'INDIA VIX', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926018', symbol: 'Nifty Realty', name: 'NIFTY REALTY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926019', symbol: 'Nifty Infra', name: 'NIFTY INFRA', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926020', symbol: 'Nifty Energy', name: 'NIFTY ENERGY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926021', symbol: 'Nifty FMCG', name: 'NIFTY FMCG', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926022', symbol: 'Nifty MNC', name: 'NIFTY MNC', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926023', symbol: 'Nifty Pharma', name: 'NIFTY PHARMA', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926024', symbol: 'Nifty PSE', name: 'NIFTY PSE', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926025', symbol: 'Nifty PSU Bank', name: 'NIFTY PSU BANK', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926026', symbol: 'Nifty Serv Sector', name: 'NIFTY SERV SECTOR', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926029', symbol: 'Nifty Auto', name: 'NIFTY AUTO', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926030', symbol: 'Nifty Metal', name: 'NIFTY METAL', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926031', symbol: 'Nifty Media', name: 'NIFTY MEDIA', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926032', symbol: 'NIFTY SMLCAP 100', name: 'NIFTY SMLCAP 100', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926033', symbol: 'Nifty 200', name: 'NIFTY 200', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926035', symbol: 'Nifty Commodities', name: 'NIFTY COMMODITIES', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926037', symbol: 'Nifty Fin Service', name: 'FINNIFTY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926041', symbol: 'Nifty CPSE', name: 'NIFTY CPSE', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926047', symbol: 'Nifty Pvt Bank', name: 'NIFTY PVT BANK', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926060', symbol: 'NIFTY MIDCAP 150', name: 'NIFTY MIDCAP 150', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926062', symbol: 'NIFTY SMLCAP 250', name: 'NIFTY SMLCAP 250', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99926074', symbol: 'NIFTY MID SELECT', name: 'MIDCPNIFTY', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '10576', symbol: 'NIFTYBEES-EQ', name: 'NIFTYBEES', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '1.000000' },
  { token: '26000', symbol: 'NIFTY', name: 'NIFTY', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '2885', symbol: 'RELIANCE-EQ', name: 'RELIANCE', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '10.000000' },
  { token: '26013', symbol: 'NIFTYNXT50', name: 'NIFTYNXT50', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '26074', symbol: 'MIDCPNIFTY', name: 'MIDCPNIFTY', expiry: '', strike: '-1.000000', lotsize: '-1', instrumenttype: '', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '26009', symbol: 'BANKNIFTY', name: 'BANKNIFTY', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '760986', symbol: 'HEALTHCARE-EQ', name: 'HEALTHCARE', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '1.000000' },
  { token: '26037', symbol: 'FINNIFTY', name: 'FINNIFTY', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'NSE', tick_size: '0.000000' },
  { token: '99919000', symbol: 'SENSEX', name: 'SENSEX', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919002', symbol: 'BSE100', name: 'S&P BSE 100', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919004', symbol: 'BSE500', name: 'S&P BSE 500', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919012', symbol: 'BANKEX', name: 'BANKEX', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919014', symbol: 'METAL', name: 'S&P BSE METAL', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919016', symbol: 'MIDCAP', name: 'S&P BSE MIDCAP', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919017', symbol: 'SMLCAP', name: 'S&P BSE SMALLCAP', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '99919082', symbol: 'SNSX50', name: 'S&P BSE SENSEX 50', expiry: '', strike: '0.000000', lotsize: '1', instrumenttype: 'AMXIDX', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '12', symbol: 'BANKEX', name: 'BANKEX', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'BSE', tick_size: '0.000000' },
  { token: '500325', symbol: 'RELIANCE', name: 'RELIANCE', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'BSE', tick_size: '5.000000' },
  { token: '544268', symbol: 'METAL', name: 'METAL', expiry: '', strike: '-1.000000', lotsize: '1', instrumenttype: '', exch_seg: 'BSE', tick_size: '1.000000' },
  { token: '1100722', symbol: 'SENSEX5026NOV25500PE', name: 'SENSEX50', expiry: '26NOV2026', strike: '2550000.000000', lotsize: '75', instrumenttype: 'OPTIDX', exch_seg: 'BFO', tick_size: '5.000000' },
];

/** The index row each direct (unaliased) app name charts from. */
export const DIRECT_INDEX_TOKENS: Readonly<Record<string, string>> = {
  'NSE:NIFTY': '99926000',
  'NSE:BANKNIFTY': '99926009',
  'BSE:SENSEX': '99919000',
  'NSE:FINNIFTY': '99926037',
  'NSE:NIFTYNXT50': '99926013',
  'NSE:MIDCPNIFTY': '99926074',
  'BSE:BANKEX': '99919012',
};

/** The three indices of the app that Angel has no row for. */
export const MISSING = ['NIFTYHEALTHCARE', 'NIFTYCONSUMERDURABLES', 'NIFTYOILGAS'];

/** A ScripMasterService loaded with APP_INDEX_ROWS (or `rows`), offline. */
export function appIndexScripMaster(
  rows: readonly RawScripMasterEntry[] = APP_INDEX_ROWS,
) {
  return loadedScripMaster(rows);
}
