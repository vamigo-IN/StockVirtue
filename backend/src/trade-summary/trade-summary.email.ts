import {
  istDate,
  istMinutes,
  hhmm,
  weekdayName,
} from '../common/market-calendar';
import { escapeHtml, ListRow, MailService } from '../mail/mail.service';
import { MailMessage } from '../mail/mail.types';
import { ClosedLine, Fill, OpenLine, TradeSummary } from './trade-summary.math';

/** Where the app turns this email on and off (plain text: no markup). */
const SETTING_PATH = 'Settings › Daily trade summary › Email';

/** Long days stay readable: the rest is in the app. */
export const MAX_TRADE_ROWS = 50;
export const MAX_CLOSED_ROWS = 25;
export const MAX_OPEN_ROWS = 10;

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const MONEY = new Intl.NumberFormat('en-IN', {
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const WHOLE = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
const COUNT = new Intl.NumberFormat('en-IN');
const MINUS = '−';

/** "₹1,240.50" (no sign; for prices and charges). */
export function inr(paise: bigint): string {
  const abs = paise < 0n ? -paise : paise;
  return `₹${MONEY.format(Number(abs) / 100)}`;
}

/**
 * "+₹1,240.50", "−₹310.00" or "₹0.00". `whole` rounds to rupees (subjects).
 * `ascii` uses "-" for plain text.
 */
export function signedInr(
  paise: bigint,
  opts: { whole?: boolean; ascii?: boolean } = {},
): string {
  const rupees = Number(paise < 0n ? -paise : paise) / 100;
  const body = opts.whole
    ? WHOLE.format(Math.round(rupees))
    : MONEY.format(rupees);
  const zero = opts.whole ? Math.round(rupees) === 0 : paise === 0n;
  if (zero) return `₹${body}`;
  return `${paise > 0n ? '+' : opts.ascii ? '-' : MINUS}₹${body}`;
}

/** "Tue 1 Dec" for an IST date. */
export function dayLabel(ymd: string): string {
  return `${weekdayName(ymd)} ${Number(ymd.slice(8, 10))} ${MONTHS[Number(ymd.slice(5, 7)) - 1]}`;
}

/** "4:00 pm" for minutes after IST midnight. */
export function clock12(minutes: number): string {
  const h24 = Math.floor(minutes / 60) % 24;
  const h = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h}:${String(minutes % 60).padStart(2, '0')} ${h24 >= 12 ? 'pm' : 'am'}`;
}

/** "Mon 30 Nov, 4:00 pm" for an instant, in IST. */
export function momentLabel(ms: number): string {
  return `${dayLabel(istDate(ms))}, ${clock12(istMinutes(ms))}`;
}

const TYPES: Record<string, string> = {
  MARKET: 'Market',
  LIMIT: 'Limit',
  STOP_LOSS: 'SL-M',
  STOP_LOSS_LIMIT: 'SL-L',
  TRAILING_STOP: 'Trailing stop',
  OCO: 'SL + target',
};

const ORIGINS: Record<string, string> = {
  AUTO_SQUARE: 'Auto square-off',
  EXPIRY: 'Expiry settlement',
};

/** Intraday, Delivery (cash) or Carry forward (F&O and commodities). */
export function productLabel(product: string, exchange: string): string {
  if (product === 'INTRADAY') return 'Intraday';
  return exchange === 'NSE' || exchange === 'BSE'
    ? 'Delivery'
    : 'Carry forward';
}

const plural = (n: number, one: string, many = `${one}s`) =>
  `${COUNT.format(n)} ${n === 1 ? one : many}`;

function countsLine(s: TradeSummary): string {
  const parts = [
    s.buys ? plural(s.buys, 'buy') : '',
    s.sells ? plural(s.sells, 'sell') : '',
  ].filter(Boolean);
  return parts.join(', ');
}

function tone(paise: bigint): 'green' | 'red' | 'neutral' {
  return paise > 0n ? 'green' : paise < 0n ? 'red' : 'neutral';
}

/** "10:42", or "Mon 30 Nov 21:15" for a fill on an earlier day (MCX evening). */
function fillTime(f: Fill, summaryDate: string): string {
  const at = f.filledAt.getTime();
  const day = istDate(at);
  const time = hhmm(istMinutes(at));
  return day === summaryDate ? time : `${dayLabel(day)} ${time}`;
}

function tradeRow(f: Fill, summaryDate: string): ListRow {
  const details = [
    fillTime(f, summaryDate),
    f.exchange,
    productLabel(f.product, f.exchange),
    ORIGINS[f.origin] ?? TYPES[f.type] ?? f.type,
  ];
  return {
    primary: f.symbol,
    secondary: details.join(' · '),
    value: `${f.side === 'BUY' ? 'Buy' : 'Sell'} ${COUNT.format(f.quantity)}`,
    valueTone: f.side === 'BUY' ? 'green' : 'red',
    valueNote: inr(f.fillPriceP),
  };
}

function closedRow(c: ClosedLine): ListRow {
  return {
    primary: c.symbol,
    secondary: [
      c.exchange,
      productLabel(c.product, c.exchange),
      c.direction === 'short' ? 'short covered' : '',
      `${COUNT.format(c.quantity)} closed`,
    ]
      .filter(Boolean)
      .join(' · '),
    value: signedInr(c.grossP),
    valueTone: tone(c.grossP),
    valueNote: `${inr(c.entryAvgP)} → ${inr(c.exitAvgP)}`,
  };
}

function openRow(o: OpenLine): ListRow {
  return {
    primary: o.symbol,
    secondary: `${o.exchange} · ${productLabel(o.product, o.exchange)}`,
    value: `${o.quantity < 0 ? 'Short' : 'Long'} ${COUNT.format(Math.abs(o.quantity))}`,
    valueNote: `avg ${inr(o.avgPriceP)}`,
  };
}

/**
 * The summary email: subject, HTML in the shared layout and plain text.
 * Every value from the database goes through the mail components, which
 * escape it.
 */
export function renderTradeSummary(
  mail: MailService,
  recipient: { to: string; name: string | null },
  s: TradeSummary,
): MailMessage {
  const day = dayLabel(s.window.date);
  const since = momentLabel(s.window.start);
  const until = momentLabel(s.window.end);
  const cutoffClock = clock12(istMinutes(s.window.end));
  const n = s.trades.length;
  const anyClosed = s.closed.length > 0;
  const counts = countsLine(s);

  const subject = anyClosed
    ? `Your trades on ${day}: ${signedInr(s.netRealizedP, { whole: true })} net`
    : `Your trades on ${day}: ${counts}`;
  const heading = `Your trades on ${day}`;

  // ── HTML ──
  const html: string[] = [];
  if (recipient.name) html.push(mail.para(`Hi ${escapeHtml(recipient.name)},`));
  html.push(
    mail.para(
      `Here is everything you traded since <b>${escapeHtml(since)}</b>, with every gain and loss.`,
    ),
  );
  html.push(
    anyClosed
      ? mail.heroCard({
          eyebrow: 'Net realized P&L, after charges',
          value: signedInr(s.netRealizedP),
          caption: `${plural(n, 'trade')} · ${plural(s.closed.length, 'position')} closed`,
          tone: tone(s.netRealizedP),
        })
      : mail.heroCard({
          eyebrow: 'Trades',
          value: plural(n, 'trade'),
          caption: `${counts} · no position closed`,
          tone: 'neutral',
        }),
  );
  const totals = [{ label: 'Trades', value: `${COUNT.format(n)} (${counts})` }];
  if (anyClosed) {
    totals.push({
      label: 'Realized P&L, before charges',
      value: signedInr(s.grossRealizedP),
    });
  }
  totals.push({
    label: 'Charges and taxes',
    value: signedInr(-s.chargesP),
  });
  if (anyClosed) {
    totals.push({
      label: 'Net realized P&L',
      value: signedInr(s.netRealizedP),
    });
  }
  if (s.openCount > 0) {
    totals.push({ label: 'Open positions', value: COUNT.format(s.openCount) });
  }
  html.push(mail.detailTable(totals));

  if (anyClosed) {
    html.push(mail.sectionTitle('Realized P&L by position'));
    html.push(
      mail.listTable(s.closed.slice(0, MAX_CLOSED_ROWS).map(closedRow)),
    );
    if (s.closed.length > MAX_CLOSED_ROWS) {
      html.push(
        mail.note(
          `…and ${plural(s.closed.length - MAX_CLOSED_ROWS, 'more position')} in the app.`,
        ),
      );
    }
  }

  html.push(mail.sectionTitle('All trades'));
  html.push(
    mail.listTable(
      s.trades.slice(0, MAX_TRADE_ROWS).map((f) => tradeRow(f, s.window.date)),
    ),
  );
  if (n > MAX_TRADE_ROWS) {
    html.push(
      mail.note(`…and ${COUNT.format(n - MAX_TRADE_ROWS)} more in the app.`),
    );
  }

  if (s.openCount > 0) {
    html.push(mail.sectionTitle('Open positions carried'));
    html.push(mail.listTable(s.open.slice(0, MAX_OPEN_ROWS).map(openRow)));
    if (s.openCount > MAX_OPEN_ROWS) {
      html.push(
        mail.note(
          `…and ${COUNT.format(s.openCount - MAX_OPEN_ROWS)} more in the app.`,
        ),
      );
    }
  }

  html.push(
    mail.note(
      `P&amp;L by position is before charges; the day's charges are counted once, in the totals above. This summary covers trades from ${escapeHtml(since)} to ${escapeHtml(until)} IST: MCX and currency trades after ${escapeHtml(cutoffClock)} are in the next one.`,
    ),
  );
  html.push(
    mail.note(
      `You get this email because ${SETTING_PATH} is on in the app. Turn it off there any time. Virtual money only: nothing here is investment advice.`,
    ),
  );

  // ── Plain text ──
  const text: string[] = [];
  if (recipient.name) text.push(`Hi ${recipient.name},`, '');
  text.push(
    `${heading}. Everything you traded since ${since} IST, with every gain and loss.`,
    '',
  );
  if (anyClosed) {
    text.push(
      `Net realized P&L, after charges: ${signedInr(s.netRealizedP, { ascii: true })}`,
      `Realized P&L, before charges: ${signedInr(s.grossRealizedP, { ascii: true })}`,
    );
  }
  text.push(`Charges and taxes: ${signedInr(-s.chargesP, { ascii: true })}`);
  text.push(`Trades: ${COUNT.format(n)} (${counts})`);
  if (s.openCount > 0)
    text.push(`Open positions: ${COUNT.format(s.openCount)}`);

  if (anyClosed) {
    text.push('', 'Realized P&L by position (before charges)');
    for (const c of s.closed.slice(0, MAX_CLOSED_ROWS)) {
      const r = closedRow(c);
      const mark = c.grossP > 0n ? '+' : c.grossP < 0n ? '-' : '=';
      text.push(
        `${mark} ${r.primary} (${r.secondary}): ${signedInr(c.grossP, { ascii: true })}, ${r.valueNote}`,
      );
    }
    if (s.closed.length > MAX_CLOSED_ROWS) {
      text.push(
        `...and ${plural(s.closed.length - MAX_CLOSED_ROWS, 'more position')} in the app.`,
      );
    }
  }

  text.push('', 'All trades');
  for (const f of s.trades.slice(0, MAX_TRADE_ROWS)) {
    const r = tradeRow(f, s.window.date);
    const where = [
      f.exchange,
      productLabel(f.product, f.exchange),
      ORIGINS[f.origin] ?? TYPES[f.type] ?? f.type,
    ].join(' · ');
    text.push(
      `${fillTime(f, s.window.date)}  ${r.value} ${r.primary} @ ${r.valueNote} (${where})`,
    );
  }
  if (n > MAX_TRADE_ROWS) {
    text.push(`...and ${COUNT.format(n - MAX_TRADE_ROWS)} more in the app.`);
  }

  if (s.openCount > 0) {
    text.push('', 'Open positions carried');
    for (const o of s.open.slice(0, MAX_OPEN_ROWS)) {
      const r = openRow(o);
      text.push(`${r.primary} (${r.secondary}): ${r.value}, ${r.valueNote}`);
    }
    if (s.openCount > MAX_OPEN_ROWS) {
      text.push(
        `...and ${COUNT.format(s.openCount - MAX_OPEN_ROWS)} more in the app.`,
      );
    }
  }
  text.push(
    '',
    `Covers trades from ${since} to ${until} IST. MCX and currency trades after ${cutoffClock} are in the next summary.`,
    `You get this email because ${SETTING_PATH} is on in the app. Turn it off there any time.`,
  );

  const preheader = anyClosed
    ? `${signedInr(s.netRealizedP)} net after ${inr(s.chargesP)} charges · ${plural(n, 'trade')} since ${since}`
    : `${plural(n, 'trade')} since ${since} · ${counts}`;

  return mail.compose({
    to: recipient.to,
    subject,
    heading,
    bodyHtml: html.join(''),
    bodyText: text.join('\n'),
    preheader,
  });
}
