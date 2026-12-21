/**
 * Reading NSE's corporate actions list (owner, 18 Dec 2026): which rows are
 * dividends, splits and bonus issues, and their amounts and ratios.
 *
 *   GET https://www.nseindia.in/api/corporates-corporateActions
 *       ?index=equities&from_date=DD-MM-YYYY&to_date=DD-MM-YYYY
 *
 * answers a list of rows such as (seen 18 Dec 2026):
 *
 *   { symbol: 'BOSCHLTD', series: 'EQ', comp: 'Bosch Limited',
 *     isin: 'INE323A01026', faceVal: '2', exDate: '23-Dec-2026',
 *     recDate: '23-Dec-2026', subject: 'Face Value Split (Sub-Division) -
 *     From Rs 10/- Per Share To Rs 2/- Per Share' }
 *
 * with subjects like "Interim Dividend - Rs 1.25 Per Share", "Dividend -
 * Re 1 Per Share", "Bonus 1:1", "Buy Back", "Rights 51:290 @ Premium Rs
 * 73/-" and "Interest Payment" (government securities). Only cash
 * dividends, splits (and consolidations) and bonus issues of shares are
 * read; the rest (rights, buybacks, demergers, bond interest) is left out.
 */

export type CorporateActionKindName = 'DIVIDEND' | 'SPLIT' | 'BONUS';

/** One row of NSE's list, as it comes (every field a string, or missing). */
export interface NseCorporateActionRow {
  symbol?: unknown;
  series?: unknown;
  comp?: unknown;
  isin?: unknown;
  faceVal?: unknown;
  exDate?: unknown;
  recDate?: unknown;
  subject?: unknown;
}

/** A corporate action read from NSE's list, ready to store. */
export interface ParsedCorporateAction {
  /** NSE's symbol, upper case (the scrip master's name). */
  symbol: string;
  series: string;
  company: string;
  isin: string | null;
  kind: CorporateActionKindName;
  /** The ex-date, "YYYY-MM-DD". */
  exDate: string;
  recordDate: string | null;
  /** DIVIDEND: paise per share. */
  amountP: bigint | null;
  /** SPLIT and BONUS: shares after = shares before × num / den. */
  ratioNum: number | null;
  ratioDen: number | null;
  subject: string;
}

/** NSE's share series: main board, trade-for-trade, SME. */
export const SHARE_SERIES: ReadonlySet<string> = new Set([
  'EQ',
  'BE',
  'BZ',
  'SM',
  'ST',
]);

/** A ratio past this (either way) is taken to be a misread, not an action. */
export const MAX_RATIO = 100;
/** A dividend over this a share (₹10,000) is taken to be a misread. */
export const MAX_DIVIDEND_P = 1_000_000n;

const MONTHS: Record<string, string> = {
  jan: '01',
  feb: '02',
  mar: '03',
  apr: '04',
  may: '05',
  jun: '06',
  jul: '07',
  aug: '08',
  sep: '09',
  oct: '10',
  nov: '11',
  dec: '12',
};

/** "08-Dec-2026" → "2026-12-08"; null for "-", blanks and anything else. */
export function nseDate(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const m = /^\s*(\d{1,2})-([A-Za-z]{3})-(\d{4})\s*$/.exec(value);
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (!month) return null;
  const day = m[1].padStart(2, '0');
  const ymd = `${m[3]}-${month}-${day}`;
  // Reject impossible dates (31-Feb) by a round trip.
  const t = Date.parse(`${ymd}T00:00:00Z`);
  if (Number.isNaN(t) || new Date(t).toISOString().slice(0, 10) !== ymd) {
    return null;
  }
  return ymd;
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) [x, y] = [y, x % y];
  return x || 1;
}

/** num / den in lowest terms. */
export function reduced(
  num: number,
  den: number,
): { num: number; den: number } {
  const g = gcd(num, den);
  return { num: num / g, den: den / g };
}

/** "10", "2.50", "1,000" → a whole number of paise (₹ × 100), or null. */
function paiseOf(text: string): bigint | null {
  const clean = text.replace(/,/g, '');
  if (!/^\d+(\.\d{1,4})?$/.test(clean)) return null;
  const [whole, frac = ''] = clean.split('.');
  // Paise: two decimals; a third or fourth (rare) is rounded half up.
  const padded = (frac + '0000').slice(0, 4);
  let p = BigInt(whole) * 100n + BigInt(padded.slice(0, 2));
  if (Number(padded.slice(2)) >= 50) p += 1n;
  return p;
}

/** Hundredths (a face value of "2.5" → 250), for ratios of face values. */
function hundredthsOf(text: string): number | null {
  const p = paiseOf(text);
  return p !== null && p > 0n && p < 100_000_000n ? Number(p) : null;
}

// "Interim Dividend - Rs 1.25 Per Share", "Dividend - Re 1 Per Share",
// "Final Dividend - Rs. 10/- Per Share", "Special Dividend - Rs 5 Per Sh".
const DIVIDEND_RS =
  /dividend[^/]*?-\s*(?:rs|re|inr)\.?\s*([\d,]+(?:\.\d+)?)\s*(?:\/-)?\s*per\s*(?:equity\s*)?sh/gi;
// Older wording: "Dividend - 50%" (of the face value).
const DIVIDEND_PCT = /dividend[^/]*?-\s*([\d.]+)\s*%/gi;
// "Face Value Split (Sub-Division) - From Rs 10/- Per Share To Rs 2/- Per
// Share", and the same for a consolidation of the face value.
const FACE_VALUE_CHANGE =
  /(?:split|sub-?division|consolidation)[\s\S]*?from\s*(?:rs|re)\.?\s*([\d.]+)\s*(?:\/-)?\s*(?:per\s*share)?\s*to\s*(?:rs|re)\.?\s*([\d.]+)/i;
// "Bonus 1:1", "Bonus 3 : 2" — that many new shares for so many held.
const BONUS = /bonus\s*(\d{1,4})\s*:\s*(\d{1,4})/i;

/**
 * The actions in one subject: a subject can hold more than one ("Final
 * Dividend - Rs 8 Per Share/Special Dividend - Rs 2 Per Share", "Bonus 1:1
 * and Face Value Split…"). Dividends in one subject are added up.
 */
export function actionsInSubject(
  subject: string,
  faceValue: string | null,
): Array<
  | { kind: 'DIVIDEND'; amountP: bigint }
  | { kind: 'SPLIT' | 'BONUS'; num: number; den: number }
> {
  const out: Array<
    | { kind: 'DIVIDEND'; amountP: bigint }
    | { kind: 'SPLIT' | 'BONUS'; num: number; den: number }
  > = [];
  let dividendP = 0n;
  for (const m of subject.matchAll(DIVIDEND_RS)) {
    const p = paiseOf(m[1]);
    if (p !== null) dividendP += p;
  }
  if (dividendP === 0n && faceValue) {
    const fv = paiseOf(faceValue);
    for (const m of subject.matchAll(DIVIDEND_PCT)) {
      const pct = Number(m[1]);
      if (fv !== null && Number.isFinite(pct) && pct > 0) {
        // Face value × pct / 100, in paise, rounded half up.
        dividendP += (fv * BigInt(Math.round(pct * 100)) + 5_000n) / 10_000n;
      }
    }
  }
  if (dividendP > 0n && dividendP <= MAX_DIVIDEND_P) {
    out.push({ kind: 'DIVIDEND', amountP: dividendP });
  }
  const fvc = FACE_VALUE_CHANGE.exec(subject);
  if (fvc) {
    const from = hundredthsOf(fvc[1]);
    const to = hundredthsOf(fvc[2]);
    if (from !== null && to !== null && from !== to) {
      const r = reduced(from, to);
      if (r.num <= MAX_RATIO * r.den && r.den <= MAX_RATIO * r.num) {
        out.push({ kind: 'SPLIT', ...r });
      }
    }
  }
  const bonus = BONUS.exec(subject);
  if (bonus) {
    const fresh = Number(bonus[1]);
    const held = Number(bonus[2]);
    if (fresh > 0 && held > 0) {
      const r = reduced(fresh + held, held);
      if (r.num <= MAX_RATIO * r.den) out.push({ kind: 'BONUS', ...r });
    }
  }
  return out;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/**
 * Every dividend, split and bonus in NSE's list for shares (SHARE_SERIES),
 * one per company, kind and ex-date: two dividends of one company on one
 * ex-date (an interim and a special one, listed apart) become one with the
 * amounts added up. Rows that aren't shares, have no ex-date, or hold
 * nothing it reads are left out (see skippedRows for those).
 */
export function parseCorporateActions(rows: unknown): ParsedCorporateAction[] {
  if (!Array.isArray(rows)) return [];
  const byKey = new Map<string, ParsedCorporateAction>();
  for (const raw of rows as NseCorporateActionRow[]) {
    if (!raw || typeof raw !== 'object') continue;
    const symbol = text(raw.symbol).toUpperCase();
    const series = text(raw.series).toUpperCase();
    const subject = text(raw.subject).replace(/\s+/g, ' ');
    const exDate = nseDate(raw.exDate);
    if (!symbol || !SHARE_SERIES.has(series) || !subject || !exDate) continue;
    const faceValue = text(raw.faceVal) || null;
    for (const a of actionsInSubject(subject, faceValue)) {
      const key = `${symbol}|${a.kind}|${exDate}`;
      const prev = byKey.get(key);
      if (prev && a.kind === 'DIVIDEND' && prev.amountP !== null) {
        prev.amountP += a.amountP;
        if (!prev.subject.includes(subject)) {
          prev.subject = `${prev.subject} / ${subject}`.slice(0, 500);
        }
        continue;
      }
      if (prev) continue; // the same split or bonus listed twice
      byKey.set(key, {
        symbol,
        series,
        company: text(raw.comp).slice(0, 200) || symbol,
        isin: /^[A-Z0-9]{12}$/.test(text(raw.isin)) ? text(raw.isin) : null,
        kind: a.kind,
        exDate,
        recordDate: nseDate(raw.recDate),
        amountP: a.kind === 'DIVIDEND' ? a.amountP : null,
        ratioNum: a.kind === 'DIVIDEND' ? null : a.num,
        ratioDen: a.kind === 'DIVIDEND' ? null : a.den,
        subject: subject.slice(0, 500),
      });
    }
  }
  return [...byKey.values()].sort(
    (a, b) =>
      a.exDate.localeCompare(b.exDate) ||
      a.symbol.localeCompare(b.symbol) ||
      a.kind.localeCompare(b.kind),
  );
}

/**
 * Share rows in NSE's list that hold no dividend, split or bonus (a rights
 * issue, a buyback, a demerger): shown to the admins as "not applied".
 */
export function skippedRows(
  rows: unknown,
): Array<{ symbol: string; exDate: string; subject: string }> {
  if (!Array.isArray(rows)) return [];
  const out: Array<{ symbol: string; exDate: string; subject: string }> = [];
  for (const raw of rows as NseCorporateActionRow[]) {
    if (!raw || typeof raw !== 'object') continue;
    const symbol = text(raw.symbol).toUpperCase();
    const series = text(raw.series).toUpperCase();
    const subject = text(raw.subject).replace(/\s+/g, ' ');
    const exDate = nseDate(raw.exDate);
    if (!symbol || !SHARE_SERIES.has(series) || !subject || !exDate) continue;
    if (actionsInSubject(subject, text(raw.faceVal) || null).length > 0) {
      continue;
    }
    out.push({ symbol, exDate, subject: subject.slice(0, 200) });
  }
  return out;
}

/** "a split of 1 share into 5", "a 1:1 bonus", "₹6.50 a share". */
export function describeAction(a: {
  kind: CorporateActionKindName;
  amountP: bigint | null;
  ratioNum: number | null;
  ratioDen: number | null;
}): string {
  if (a.kind === 'DIVIDEND') {
    return `dividend of ${rupees(a.amountP ?? 0n)} a share`;
  }
  const num = a.ratioNum ?? 1;
  const den = a.ratioDen ?? 1;
  if (a.kind === 'BONUS') {
    // num / den = (fresh + held) / held
    return `${num - den}:${den} bonus (${num - den} free for every ${den} held)`;
  }
  return num > den
    ? `split: ${den === 1 ? '1 share' : `${den} shares`} into ${num}`
    : `consolidation: ${den} shares into ${num === 1 ? '1' : num}`;
}

/** ₹6.50, ₹1,234.00 */
export function rupees(paise: bigint): string {
  const neg = paise < 0n;
  const abs = neg ? -paise : paise;
  const whole = abs / 100n;
  const frac = (abs % 100n).toString().padStart(2, '0');
  const grouped = whole.toLocaleString('en-IN');
  return `${neg ? '−' : ''}₹${grouped}.${frac}`;
}
