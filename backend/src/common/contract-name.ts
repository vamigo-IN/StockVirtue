/**
 * Contract codes as people read them, for messages the server writes:
 * "NIFTY30DEC2526000CE" is "NIFTY 30 Dec 26000 CE". The app reads them by the
 * same rules (mobile/lib/widgets/fno_badge.dart).
 */

const MONTH_NAMES: Record<string, string> = {
  JAN: 'Jan',
  FEB: 'Feb',
  MAR: 'Mar',
  APR: 'Apr',
  MAY: 'May',
  JUN: 'Jun',
  JUL: 'Jul',
  AUG: 'Aug',
  SEP: 'Sep',
  OCT: 'Oct',
  NOV: 'Nov',
  DEC: 'Dec',
  // BSE's one-character month in a weekly contract: 1 to 9, then O, N, D.
  1: 'Jan',
  2: 'Feb',
  3: 'Mar',
  4: 'Apr',
  5: 'May',
  6: 'Jun',
  7: 'Jul',
  8: 'Aug',
  9: 'Sep',
  O: 'Oct',
  N: 'Nov',
  D: 'Dec',
};

// An underlying may hold digits (NIFTYNXT50, 360ONE), so the month is spelt
// out in each pattern for the name to end at the right place.
const NAME = '([A-Z0-9&-]+?)';
const DAY = '(0[1-9]|[12]\\d|3[01])';
const MONTH = '(JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)';
const KIND = '(?:(\\d+(?:\\.\\d+)?)(CE|PE)|FUT)';

/** NSE, MCX and CDS: NIFTY15DEC2627400PE, GOLDM04DEC26FUT. */
const DAY_FIRST = new RegExp(`^${NAME}${DAY}${MONTH}\\d{2}${KIND}$`);
/** BSE weekly: SENSEX26D1084400CE (10 Dec 2026). */
const BSE_WEEKLY = new RegExp(`^${NAME}\\d{2}([1-9OND])${DAY}${KIND}$`);
/** BSE monthly, with no day: SENSEX26DEC75200PE, HCLTECH26DECFUT. */
const BSE_MONTHLY = new RegExp(`^${NAME}\\d{2}${MONTH}${KIND}$`);

/** The readable name of a contract; anything else comes back unchanged. */
export function contractName(tradingsymbol: string, exchange: string): string {
  const code = tradingsymbol.toUpperCase();
  const name = (
    underlying: string,
    when: string,
    strike: string | undefined,
    option: string | undefined,
  ) => `${underlying} ${when} ${option ? `${strike} ${option}` : 'FUT'}`;

  if (exchange === 'BFO') {
    // A monthly code also reads as a day-first one, so never try that here.
    const weekly = BSE_WEEKLY.exec(code);
    if (weekly) {
      const [, underlying, month, day, strike, option] = weekly;
      return name(underlying, `${day} ${MONTH_NAMES[month]}`, strike, option);
    }
    const monthly = BSE_MONTHLY.exec(code);
    if (monthly) {
      const [, underlying, month, strike, option] = monthly;
      return name(underlying, MONTH_NAMES[month], strike, option);
    }
    return tradingsymbol;
  }
  const dated = DAY_FIRST.exec(code);
  if (!dated) return tradingsymbol;
  const [, underlying, day, month, strike, option] = dated;
  return name(underlying, `${day} ${MONTH_NAMES[month]}`, strike, option);
}

/** A holding's name in a message: the stock's symbol, or the contract. */
export function tradedName(t: {
  symbol: string;
  tradingsymbol: string;
  exchange: string;
}): string {
  return t.exchange === 'NSE' || t.exchange === 'BSE'
    ? t.symbol
    : contractName(t.tradingsymbol, t.exchange);
}
