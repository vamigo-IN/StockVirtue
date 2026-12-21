import axios from 'axios';
import { NSE_ORIGINS } from '../market/exchange-calendar';

/**
 * NSE's corporate actions list (corporate-actions.parse.ts reads it):
 * nseindia.in first, then the old address, which redirects. NSE asks for a
 * session cookie at times, so the list's own page is asked first and the
 * cookies it sets are sent back, as a browser does (holidays.service.ts).
 */
export const NSE_CORPORATE_ACTIONS_PAGE =
  '/companies-listing/corporate-filings-actions';
const PATH = '/api/corporates-corporateActions?index=equities';
const TIMEOUT_MS = 20_000;
const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/130.0 Safari/537.36';

/** "2026-12-18" → "18-12-2026", as NSE asks for dates. */
export const nseQueryDate = (ymd: string): string =>
  ymd.split('-').reverse().join('-');

/** The rows of NSE's list with an ex-date in [from, to] ("YYYY-MM-DD"). */
export async function fetchNseCorporateActions(
  from: string,
  to: string,
): Promise<unknown[]> {
  const failures: string[] = [];
  for (const origin of NSE_ORIGINS) {
    try {
      return await fetchFrom(origin, from, to);
    } catch (err) {
      failures.push(`${new URL(origin).hostname}: ${(err as Error).message}`);
    }
  }
  throw new Error(failures.join('; '));
}

async function fetchFrom(
  origin: string,
  from: string,
  to: string,
): Promise<unknown[]> {
  const http = axios.create({
    timeout: TIMEOUT_MS,
    maxRedirects: 3,
    validateStatus: () => true,
    headers: { 'User-Agent': UA, 'Accept-Language': 'en-IN,en;q=0.9' },
  });
  const pageUrl = `${origin}${NSE_CORPORATE_ACTIONS_PAGE}`;
  const page = await http
    .get(pageUrl, { headers: { Accept: 'text/html,application/xhtml+xml' } })
    .catch(() => null);
  const setCookie = page?.headers['set-cookie'];
  const cookie = (Array.isArray(setCookie) ? setCookie : [])
    .map((c) => c.split(';')[0])
    .filter(Boolean)
    .join('; ');
  const res = await http.get<unknown>(
    `${origin}${PATH}&from_date=${nseQueryDate(from)}&to_date=${nseQueryDate(to)}`,
    {
      headers: {
        Accept: 'application/json, text/plain, */*',
        Referer: pageUrl,
        ...(cookie ? { Cookie: cookie } : {}),
      },
    },
  );
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `HTTP ${res.status}: NSE refused the request (it blocks many cloud servers)`,
    );
  }
  if (res.status !== 200) throw new Error(`HTTP ${res.status}`);
  let data: unknown = res.data;
  if (typeof data === 'string') {
    try {
      data = JSON.parse(data);
    } catch {
      throw new Error('the answer was a web page, not the list (a bot check?)');
    }
  }
  if (!Array.isArray(data)) throw new Error('the answer was not a list');
  return data as unknown[];
}
