import { tradedName } from '../common/contract-name';
import { istDate } from '../common/market-calendar';
import { escapeHtml, ListRow, MailService } from '../mail/mail.service';
import { MailMessage } from '../mail/mail.types';
import {
  dayLabel,
  inr,
  productLabel,
  signedInr,
} from '../trade-summary/trade-summary.email';
import { signedShortInr } from '../trade-summary/trade-summary.in-app';
import { ClosedTrade, ReportWeek, WeekCard, winRate } from './report-card.math';
import type { CardWithBefore } from './report-card.service';

/** The inbox notification's kind; the app opens the report card from it. */
export const REPORT_CARD_KIND = 'report-card';

/** Where the app turns the email on and off (plain text: no markup). */
const SETTING_PATH = 'Settings › Weekly report card › Email';

const COUNT = new Intl.NumberFormat('en-IN');

const plural = (n: number, one: string) =>
  `${COUNT.format(n)} ${one}${n === 1 ? '' : 's'}`;

/** "14–18 Dec", "30 Nov – 4 Dec", or "18 Dec" when one day traded. */
export function weekLabel(week: Pick<ReportWeek, 'from' | 'to'>): string {
  // dayLabel is "Mon 14 Dec".
  const [from, to] = [week.from, week.to].map((d) => dayLabel(d).slice(4));
  if (week.from === week.to) return to;
  return week.from.slice(0, 7) === week.to.slice(0, 7)
    ? `${from.split(' ')[0]}–${to}`
    : `${from} – ${to}`;
}

/** "under a minute", "42 min", "3 h 10 min", "2 days 4 h", "12 days". */
export function heldText(ms: number): string {
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  }
  const days = Math.floor(hours / 24);
  // Hours say something about a hold of days, not about one of weeks.
  return days < 7 && hours % 24
    ? `${plural(days, 'day')} ${hours % 24} h`
    : plural(days, 'day');
}

/** The week in the inbox and on the phone's screen. */
export function reportCardNote(
  week: ReportWeek,
  card: WeekCard,
): { title: string; body: string; data: { week: string } } {
  const { best } = card;
  const parts = [
    `${signedShortInr(card.netP)} net`,
    card.trades === 1
      ? '1 trade closed'
      : `won ${COUNT.format(card.won)} of ${COUNT.format(card.trades)} trades`,
  ];
  if (best && best.netP > 0n) {
    parts.push(`best: ${tradedName(best)} ${signedShortInr(best.netP)}`);
  }
  return {
    title: `Your report card for ${weekLabel(week)}`,
    body: parts.join(' · '),
    data: { week: week.id },
  };
}

const tone = (paise: bigint): 'green' | 'red' | 'neutral' =>
  paise > 0n ? 'green' : paise < 0n ? 'red' : 'neutral';

function tradeRow(label: string, t: ClosedTrade): ListRow {
  return {
    primary: `${label}${tradedName(t)}`,
    secondary: [
      t.exchange,
      productLabel(t.product, t.exchange),
      t.direction === 'short' ? 'short' : '',
      `${COUNT.format(t.quantity)} closed on ${dayLabel(istDate(t.closedAt))}`,
      `held ${heldText(t.heldMs)}`,
    ]
      .filter(Boolean)
      .join(' · '),
    value: signedInr(t.netP),
    valueTone: tone(t.netP),
    valueNote: `${inr(t.entryPriceP)} → ${inr(t.exitPriceP)}`,
  };
}

/** The card by email, for those who turned it on. */
export function renderReportCard(
  mail: MailService,
  recipient: { to: string; name: string | null },
  week: ReportWeek,
  { card, before }: CardWithBefore,
): MailMessage {
  const label = weekLabel(week);
  const heading = `Your report card for ${label}`;
  const { held, sameDay, longer } = card;
  const single = card.trades === 1;
  const of = (n: number) =>
    `${COUNT.format(n)} of ${COUNT.format(card.trades)} trades`;

  const rows = [
    {
      label: 'Win rate',
      value: `${winRate(card) ?? 0}%${single ? '' : ` (${of(card.won)})`}`,
    },
    ...(held
      ? [{ label: 'Average holding time', value: heldText(held.heldMs) }]
      : []),
    ...(sameDay && longer
      ? [
          {
            label: 'Closed the same day',
            value: `${heldText(sameDay.heldMs)} (${plural(sameDay.trades, 'trade')})`,
          },
          {
            label: 'Held overnight or longer',
            value: `${heldText(longer.heldMs)} (${plural(longer.trades, 'trade')})`,
          },
        ]
      : []),
    {
      label: 'Had a stop-loss',
      value: !single ? of(card.withStop) : card.withStop ? 'Yes' : 'No',
    },
    {
      label: 'Realized P&L, before charges',
      value: signedInr(card.grossP),
    },
    ...(card.dividendsP > 0n
      ? [{ label: 'Of it, dividends', value: signedInr(card.dividendsP) }]
      : []),
    { label: 'Charges and taxes', value: signedInr(-card.chargesP) },
    ...(before
      ? [
          {
            label: 'The week before',
            value: [
              `${signedInr(before.netP)} net`,
              before.trades > 0 ? `${winRate(before)}% won` : '',
            ]
              .filter(Boolean)
              .join(', '),
          },
        ]
      : []),
  ];
  const trades = [
    ...(card.best ? [tradeRow(single ? '' : 'Best: ', card.best)] : []),
    ...(card.worst ? [tradeRow('Worst: ', card.worst)] : []),
  ];
  const tradesTitle = single ? 'Your trade' : 'Best and worst trade';
  const explained =
    'A trade runs from your first buy (or short sale) until the position is flat again, and its result is after all of its own charges. The week’s P&L counts each charge on the day it was paid.';
  const why = `You get this email because ${SETTING_PATH} is on in the app. Turn it off there any time.`;
  const caption = single
    ? `1 trade closed, ${card.won ? 'with' : 'without'} a gain`
    : `${plural(card.trades, 'trade')} closed, ${COUNT.format(card.won)} of them with a gain`;

  const html = [
    recipient.name ? mail.para(`Hi ${escapeHtml(recipient.name)},`) : '',
    mail.para(
      `Here is how your trading went in the week of <b>${escapeHtml(label)}</b>.`,
    ),
    mail.heroCard({
      eyebrow: 'Net realized P&L, after charges',
      value: signedInr(card.netP),
      caption,
      tone: tone(card.netP),
    }),
    mail.detailTable(rows),
    mail.sectionTitle(tradesTitle),
    mail.listTable(trades),
    mail.note(escapeHtml(explained)),
    mail.note(
      escapeHtml(
        `${why} Virtual money only: nothing here is investment advice.`,
      ),
    ),
  ].join('');

  const text = [
    ...(recipient.name ? [`Hi ${recipient.name},`, ''] : []),
    `${heading}.`,
    '',
    `Net realized P&L, after charges: ${signedInr(card.netP, { ascii: true })}`,
    `${caption}.`,
    '',
    ...rows.map((r) => `${r.label}: ${r.value}`),
    '',
    tradesTitle,
    ...trades.map(
      (r) => `${r.primary} (${r.secondary}): ${r.value}, ${r.valueNote}`,
    ),
    '',
    explained,
    why,
  ].join('\n');

  return mail.compose({
    to: recipient.to,
    subject: `Your week, ${label}: ${signedInr(card.netP, { whole: true })} net`,
    heading,
    bodyHtml: html,
    bodyText: text,
    preheader: `${caption}, after ${inr(card.chargesP)} charges`,
  });
}
