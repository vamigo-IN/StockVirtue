import {
  type AdminAuditLog,
  type CorporateAction,
  CorporateActionStatus,
} from '@prisma/client';
import { weekdayName } from '../common/market-calendar';
import { exYmd } from '../corporate-actions/corporate-actions.applier';
import { describeAction } from '../corporate-actions/corporate-actions.parse';
import type {
  ActionResult,
  CorporateActionsService,
} from '../corporate-actions/corporate-actions.service';
import {
  actionHistory,
  esc,
  inr,
  istIso,
  pill,
  renderPager,
  type Tone,
} from './admin-views';

/// The admin console's Corporate actions page (owner, 18 Dec 2026): the
/// splits, bonuses and dividends read from NSE's list, what each did, and
/// the few decisions left to a person (skip one, let one go ahead, add one).

const INPUT =
  'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500';
const LABEL = 'block text-xs uppercase tracking-wider text-zinc-500 mb-1';
const CARD = 'bg-zinc-900/60 border border-zinc-800 rounded-2xl';
const BTN =
  'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap';
const BTN_MAIN = `${BTN} bg-indigo-500 hover:bg-indigo-400 text-white border-indigo-400`;
const BTN_WARN = `${BTN} bg-amber-500/15 text-amber-200 border-amber-500/40 hover:bg-amber-500/25`;
const BTN_GOOD = `${BTN} bg-emerald-500/15 text-emerald-200 border-emerald-500/40 hover:bg-emerald-500/25`;
const BTN_QUIET = `${BTN} bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border-zinc-700`;

export const ACTION_TABS = [
  'upcoming',
  'splits',
  'applied',
  'check',
  'skipped',
  'other',
] as const;
export type ActionTab = (typeof ACTION_TABS)[number];

export const actionTabOf = (v: unknown): ActionTab =>
  ACTION_TABS.find((t) => t === v) ?? 'upcoming';

const TAB_LABEL: Record<ActionTab, string> = {
  upcoming: 'Coming up',
  splits: 'Splits and bonuses',
  applied: 'Done',
  check: 'Needs a look',
  skipped: 'Skipped',
  other: 'Not handled',
};

const HELP: Record<ActionTab, string> = {
  upcoming:
    'Applied by themselves on the ex-date: splits and bonuses just after midnight, dividends at 8:30 AM. Holders are told in their inbox at 8:30 AM. Dividends are paid in virtual money only, into players’ wallets in the app, like every trade here: no real money is ever paid.',
  splits:
    'The ones that change how many shares people hold, their average price, pending orders and price alerts.',
  applied: 'What each one did to people’s holdings, in the last 30 days.',
  check:
    'NSE took these off its list, they failed, or some holdings were left alone. Nothing here is applied until you choose.',
  skipped: 'Not applied. You can still let one go ahead.',
  other:
    'On NSE’s list but not applied here: rights issues, buybacks, demergers and the like. Holdings stay as they are.',
};

export interface ActionsNotice {
  ok: boolean;
  message: string;
}

type ActionsList = Awaited<ReturnType<CorporateActionsService['list']>>;
type Row = ActionsList['rows'][number];

const ROWS_PER_PAGE = 50;

const resultOf = (a: CorporateAction): ActionResult | null =>
  a.result && typeof a.result === 'object' && !Array.isArray(a.result)
    ? (a.result as unknown as ActionResult)
    : null;

/** Something a person should see: taken off the list, failed, left alone. */
function needsLook(r: Row): boolean {
  const result = resultOf(r.action);
  if (r.action.status === CorporateActionStatus.SKIPPED) return false;
  if (r.action.status === CorporateActionStatus.SCHEDULED) {
    return !r.listed || (result?.failed ?? 0) > 0;
  }
  return (result?.mismatch?.length ?? 0) > 0 || r.action.note !== null;
}

function inTab(tab: ActionTab, r: Row): boolean {
  const { status, kind } = r.action;
  const waiting = status === CorporateActionStatus.SCHEDULED;
  switch (tab) {
    case 'upcoming':
      return waiting && r.listed;
    case 'splits':
      return kind !== 'DIVIDEND' && status !== CorporateActionStatus.SKIPPED;
    case 'applied':
      return status === CorporateActionStatus.APPLIED;
    case 'check':
      return needsLook(r);
    case 'skipped':
      return status === CorporateActionStatus.SKIPPED;
    default:
      return false;
  }
}

/** "Tue, 23 Dec 2026" */
function dayText(ymd: string): string {
  const d = new Date(`${ymd}T00:00:00Z`);
  const text = d.toLocaleDateString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  });
  return `${weekdayName(ymd).slice(0, 3)}, ${text}`;
}

const KIND: Record<CorporateAction['kind'], [string, Tone]> = {
  DIVIDEND: ['DIVIDEND', 'good'],
  SPLIT: ['SPLIT', 'warn'],
  BONUS: ['BONUS', 'warn'],
};

const n = (v: number, one: string, many = `${one}s`) =>
  `${v.toLocaleString('en-IN')} ${v === 1 ? one : many}`;

/** What an applied action did, in a line or two. */
function didText(a: CorporateAction): string {
  const r = resultOf(a);
  if (!r) return '';
  const parts = [n(r.holdings, 'holding')];
  if (a.kind === 'DIVIDEND' || Number(r.cashP) > 0) {
    parts.push(`${inr(Number(r.cashP) / 100)} paid in virtual money`);
  }
  if (r.ordersChanged) parts.push(`${n(r.ordersChanged, 'order')} changed`);
  if (r.ordersCancelled) {
    parts.push(`${n(r.ordersCancelled, 'order')} cancelled`);
  }
  if (a.alertsChanged) {
    parts.push(`${n(a.alertsChanged, 'price alert')} changed`);
  }
  const warn: string[] = [];
  if (r.mismatch?.length) {
    warn.push(
      `${n(r.mismatch.length, 'holding')} left alone, as the trades in it don’t add up: ${r.mismatch.join(', ')}`,
    );
  }
  if (r.fnoOpen) {
    warn.push(
      `${n(r.fnoOpen, 'open F&O position')} on it ${r.fnoOpen === 1 ? 'isn’t' : 'aren’t'} adjusted`,
    );
  }
  if (r.failed) warn.push(`${n(r.failed, 'holding')} failed: ${r.error ?? ''}`);
  return `${esc(parts.join(' · '))}${warn.length ? `<div class="text-amber-300/90 mt-0.5">${esc(warn.join('. '))}</div>` : ''}`;
}

function statusPill(r: Row, today: string): string {
  const { action } = r;
  if (action.status === CorporateActionStatus.APPLIED)
    return pill('DONE', 'good');
  if (action.status === CorporateActionStatus.SKIPPED) {
    return pill('SKIPPED', 'idle');
  }
  if (!r.listed) return pill('OFF NSE’S LIST', 'bad');
  if (resultOf(action)?.failed) return pill('FAILED, TRYING AGAIN', 'bad');
  const ymd = exYmd(action);
  if (ymd === today) return pill('TODAY', 'warn');
  return ymd < today ? pill('LATE', 'bad') : pill('WAITING', 'idle');
}

function rowHtml(r: Row, today: string): string {
  const a = r.action;
  const base = `/admin/corporate-actions/${esc(a.id)}`;
  const waiting = a.status === CorporateActionStatus.SCHEDULED;
  const buttons: string[] = [];
  if (a.status === CorporateActionStatus.SKIPPED || (waiting && !r.listed)) {
    buttons.push(
      `<form method="post" action="${base}/allow" data-confirm="Apply ${esc(a.symbol)}: ${esc(describeAction(a))}? ${exYmd(a) <= today ? 'Holdings change within a minute.' : `Holdings change on ${esc(dayText(exYmd(a)))}.`} This can’t be undone."><button class="${BTN_GOOD}">Let it go ahead</button></form>`,
    );
  }
  if (waiting) {
    buttons.push(
      `<form method="post" action="${base}/skip" data-confirm="Skip ${esc(a.symbol)}: ${esc(describeAction(a))}? Nobody’s holding changes."><button class="${BTN_WARN}">Skip</button></form>`,
    );
  }
  const did = didText(a);
  return `<tr class="border-t border-zinc-800 align-top">
    <td class="px-3 py-3 whitespace-nowrap text-sm">${esc(dayText(exYmd(a)))}</td>
    <td class="px-3 py-3"><div class="font-bold">${esc(a.symbol)}</div><div class="text-[11px] text-zinc-500">${esc(a.company)}</div></td>
    <td class="px-3 py-3">${pill(...KIND[a.kind])}<div class="text-sm mt-1">${esc(describeAction(a))}</div><div class="text-[11px] text-zinc-500 break-words">${esc(a.subject)}</div></td>
    <td class="px-3 py-3">${statusPill(r, today)}${a.source === 'admin' ? `<div class="text-[11px] text-zinc-500 mt-1">by ${esc(a.decidedBy ?? 'an admin')}</div>` : ''}</td>
    <td class="px-3 py-3 text-xs text-zinc-300 break-words">${did}${a.note ? `<div class="text-zinc-400 mt-0.5">${esc(a.note)}</div>` : ''}</td>
    <td class="px-3 py-3"><div class="flex flex-wrap justify-end gap-2">${buttons.join('')}</div></td>
  </tr>`;
}

/** What was typed into the form, shown back when it wasn't accepted. */
export interface ActionFormValues {
  symbol: string;
  kind: string;
  exDate: string;
  amount: string;
  first: string;
  second: string;
  note: string;
}

function addForm(v: ActionFormValues): string {
  const kind = (value: string, label: string) =>
    `<option value="${value}" ${v.kind === value ? 'selected' : ''}>${label}</option>`;
  return `<details class="${CARD} p-5 mt-8" ${v.symbol ? 'open' : ''}>
    <summary class="font-bold cursor-pointer">Add one by hand</summary>
    <p class="text-sm text-zinc-400 mt-2 max-w-3xl">Only for one NSE’s list doesn’t have, such as a company listed on BSE alone. It’s applied on its ex-date, or within a minute when that has passed, to what people held when that day began.</p>
    <form method="post" action="/admin/corporate-actions" class="grid sm:grid-cols-3 gap-4 mt-4" data-confirm="Add this? When its ex-date has come it changes people’s holdings within a minute, and that can’t be undone.">
      <label><span class="${LABEL}">Share symbol</span><input class="${INPUT}" name="symbol" required maxlength="40" value="${esc(v.symbol)}" placeholder="BOSCHLTD" /></label>
      <label><span class="${LABEL}">What</span><select class="${INPUT}" name="kind">${kind('DIVIDEND', 'Dividend')}${kind('SPLIT', 'Split')}${kind('BONUS', 'Bonus')}</select></label>
      <label><span class="${LABEL}">Ex-date</span><input class="${INPUT}" type="date" name="exDate" required value="${esc(v.exDate)}" /></label>
      <label><span class="${LABEL}">Dividend: ₹ a share</span><input class="${INPUT}" name="amount" inputmode="decimal" value="${esc(v.amount)}" placeholder="6.50" /></label>
      <label><span class="${LABEL}">Split: shares after · Bonus: new shares</span><input class="${INPUT}" name="first" inputmode="numeric" value="${esc(v.first)}" placeholder="5" /></label>
      <label><span class="${LABEL}">Split: shares before · Bonus: for every … held</span><input class="${INPUT}" name="second" inputmode="numeric" value="${esc(v.second)}" placeholder="1" /></label>
      <label class="sm:col-span-2"><span class="${LABEL}">Note (only admins see it)</span><input class="${INPUT}" name="note" maxlength="500" value="${esc(v.note)}" /></label>
      <div class="self-end"><button class="${BTN_MAIN} py-2 px-4">Add it</button></div>
    </form>
  </details>`;
}

/** The page's script (main.ts stamps the nonce on it): confirm prompts. */
const CONFIRM_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
})();
</script>`;

export function corporateActionsBody(o: {
  list: ActionsList;
  tab: ActionTab;
  q: string;
  page: number;
  history: AdminAuditLog[];
  notice: ActionsNotice | null;
  form: ActionFormValues;
}): string {
  const { rows, today, sync } = o.list;
  const q = o.q.trim().toUpperCase();
  const href = (tab: ActionTab, page = 1) => {
    const p = new URLSearchParams({ tab });
    if (o.q) p.set('q', o.q);
    if (page > 1) p.set('page', String(page));
    return esc(`/admin/corporate-actions?${p.toString()}`);
  };
  const matches = (text: string) => !q || text.toUpperCase().includes(q);
  const found = rows.filter((r) =>
    matches(`${r.action.symbol} ${r.action.company}`),
  );
  const others = (sync?.notApplied ?? []).filter((r) => matches(r.symbol));
  const count = (tab: ActionTab) =>
    tab === 'other' ? others.length : found.filter((r) => inTab(tab, r)).length;

  const tabs = ACTION_TABS.map((t) => {
    const active = t === o.tab;
    const c = count(t);
    const alarm = t === 'check' && c > 0;
    return `<a href="${href(t)}" class="px-3 py-1.5 rounded-lg text-sm border transition ${
      active
        ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200 font-semibold'
        : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
    }">${esc(TAB_LABEL[t])} <span class="ml-1 text-xs tabular-nums ${alarm ? 'text-amber-300 font-bold' : active ? 'text-indigo-300' : 'text-zinc-500'}">${c.toLocaleString('en-IN')}</span></a>`;
  }).join('');

  const shown = found.filter((r) => inTab(o.tab, r));
  // What is done reads newest first; what is coming, soonest first.
  if (o.tab === 'applied' || o.tab === 'skipped') shown.reverse();
  const pages = Math.max(1, Math.ceil(shown.length / ROWS_PER_PAGE));
  const page = Math.min(Math.max(o.page, 1), pages);
  const slice = shown.slice((page - 1) * ROWS_PER_PAGE, page * ROWS_PER_PAGE);

  const table =
    o.tab === 'other'
      ? `<table class="w-full text-sm"><thead class="text-left text-[11px] uppercase tracking-wider text-zinc-500"><tr><th class="px-3 py-3">Ex-date</th><th class="px-3 py-3">Share</th><th class="px-3 py-3">What NSE says</th></tr></thead><tbody>${
          others
            .slice(0, 200)
            .map(
              (r) =>
                `<tr class="border-t border-zinc-800"><td class="px-3 py-2 whitespace-nowrap">${esc(dayText(r.exDate))}</td><td class="px-3 py-2 font-bold">${esc(r.symbol)}</td><td class="px-3 py-2 text-zinc-300">${esc(r.subject)}</td></tr>`,
            )
            .join('') ||
          '<tr><td colspan="3" class="px-3 py-12 text-center text-zinc-500">None coming up.</td></tr>'
        }</tbody></table>`
      : `<table class="w-full text-sm"><thead class="text-left text-[11px] uppercase tracking-wider text-zinc-500"><tr><th class="px-3 py-3">Ex-date</th><th class="px-3 py-3">Share</th><th class="px-3 py-3">What</th><th class="px-3 py-3">Status</th><th class="px-3 py-3">What it did</th><th class="px-3 py-3"></th></tr></thead><tbody>${
          slice.map((r) => rowHtml(r, today)).join('') ||
          `<tr><td colspan="6" class="px-3 py-12 text-center text-zinc-500">${q ? 'None match.' : 'None here.'}</td></tr>`
        }</tbody></table>`;

  const list = sync
    ? sync.ok
      ? `NSE’s list was last read on ${istIso(sync.at).slice(0, 16).replace('T', ' at ')} IST: ${n(sync.rows, 'row')}, ${sync.added.toLocaleString('en-IN')} new. It’s read every 4 hours.`
      : `NSE’s list couldn’t be read on ${istIso(sync.at).slice(0, 16).replace('T', ' at ')} IST (${sync.error ?? 'no reason given'}). It’s tried again every 15 minutes; what was read before still applies.`
    : 'NSE’s list hasn’t been read since the server started. It’s read within a minute.';

  return `${
    o.notice
      ? `<div class="mb-4 text-sm px-4 py-3 rounded-xl ${o.notice.ok ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'}">${esc(o.notice.message)}</div>`
      : ''
  }
  <div class="flex flex-wrap items-center gap-x-4 gap-y-2 mb-5 text-sm ${sync && !sync.ok ? 'text-amber-300' : 'text-zinc-400'}">
    <span>${esc(list)}</span>
    <form method="post" action="/admin/corporate-actions/read"><button class="${BTN_QUIET}">Read it now</button></form>
  </div>
  <div class="flex flex-wrap gap-2">${tabs}</div>
  <p class="mt-3 text-sm text-zinc-400 max-w-4xl">${esc(HELP[o.tab])}</p>
  <form method="get" class="flex items-center gap-2 my-5 max-w-xl">
    <input type="hidden" name="tab" value="${esc(o.tab)}" />
    <input type="text" name="q" value="${esc(o.q)}" placeholder="Share or company" class="${INPUT}" />
    <button class="${BTN_MAIN} py-2 px-4">Search</button>
    ${o.q ? `<a href="/admin/corporate-actions?tab=${esc(o.tab)}" class="text-zinc-500 text-sm">Clear</a>` : ''}
  </form>
  <div class="${CARD} overflow-x-auto">${table}</div>
  ${o.tab === 'other' ? '' : renderPager(page, pages, (p) => href(o.tab, p))}
  ${addForm(o.form)}
  ${actionHistory(o.history, {
    title: 'What admins did here',
    empty: 'Nothing yet: everything has run by itself.',
  })}
  ${CONFIRM_SCRIPT}`;
}
