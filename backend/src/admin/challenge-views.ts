import type { AdminAuditLog } from '@prisma/client';
import { changeText, dayLabel, points } from '../challenge/challenge-rules';
import type {
  BoardView,
  ChallengeAdminView,
} from '../challenge/challenge.service';
import { actionHistory, esc, pill, type Tone } from './admin-views';

/// The admin console's Daily challenge page (owner, 18 Dec 2026): how each
/// day's question went, this month's board, and the few things left to a
/// person: the on/off switch, a close set by hand, a day called off.

const CARD = 'bg-zinc-900/60 border border-zinc-800 rounded-2xl';
const INPUT =
  'w-32 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:border-indigo-500';
const BTN =
  'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap';
const BTN_MAIN = `${BTN} bg-indigo-500 hover:bg-indigo-400 text-white border-indigo-400`;
const BTN_BAD = `${BTN} bg-rose-500/15 text-rose-200 border-rose-500/40 hover:bg-rose-500/25`;
const BTN_GOOD = `${BTN} bg-emerald-500/15 text-emerald-200 border-emerald-500/40 hover:bg-emerald-500/25`;

const PAGE = '/admin/daily-challenge';

export interface ChallengeNotice {
  ok: boolean;
  message: string;
}

type Day = ChallengeAdminView['days'][number];

const n = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`;

function statusOf(d: Day): [string, Tone] {
  if (d.status === 'CANCELLED') return ['CALLED OFF', 'bad'];
  if (d.status === 'SETTLED') {
    return [d.result ? `CLOSED ${d.result}` : 'CLOSED LEVEL', 'good'];
  }
  return d.locked
    ? ['WAITING FOR THE CLOSE', 'warn']
    : ['TAKING ANSWERS', 'idle'];
}

function dayRow(d: Day): string {
  const base = `${PAGE}/${esc(d.day)}`;
  const answers = d.higher + d.lower;
  const close =
    d.closeP !== null && d.previousCloseP !== null
      ? `${points(d.previousCloseP)} → <b>${points(d.closeP)}</b> <span class="text-zinc-500">(${changeText(d.closeP, d.previousCloseP)})</span>`
      : '<span class="text-zinc-600">–</span>';
  const raw = (p: number | null) => (p === null ? '' : (p / 100).toFixed(2));
  const setClose = d.locked
    ? `<details class="text-right"><summary class="cursor-pointer text-xs text-indigo-300 hover:underline">${d.status === 'SETTLED' ? 'Correct the close' : 'Set the close'}</summary>
        <form method="post" action="${base}/close" class="mt-2 flex flex-wrap justify-end items-end gap-2" data-confirm="Set ${esc(dayLabel(d.day))} by hand? Every answer is marked again from these two closes.">
          <label class="text-[11px] text-zinc-500 text-left">Close before<br><input class="${INPUT}" name="previous" inputmode="decimal" required value="${raw(d.previousCloseP)}" placeholder="25903.20" /></label>
          <label class="text-[11px] text-zinc-500 text-left">This day’s close<br><input class="${INPUT}" name="close" inputmode="decimal" required value="${raw(d.closeP)}" placeholder="26012.35" /></label>
          <button class="${BTN_MAIN}">Save</button>
        </form>
      </details>`
    : '';
  const callOff =
    d.status === 'CANCELLED'
      ? ''
      : `<form method="post" action="${base}/cancel" data-confirm="Call off the question for ${esc(dayLabel(d.day))}? It counts for nothing: no points, and nobody’s streak breaks over it."><button class="${BTN_BAD}">Call off</button></form>`;
  const [label, tone] = statusOf(d);
  return `<tr class="border-t border-zinc-800 align-top">
    <td class="px-4 py-3 whitespace-nowrap">${esc(dayLabel(d.day))}</td>
    <td class="px-4 py-3">${pill(label, tone)}${d.decidedBy ? `<div class="text-[11px] text-zinc-500 mt-1">by ${esc(d.decidedBy)}</div>` : ''}</td>
    <td class="px-4 py-3 tabular-nums whitespace-nowrap">${close}</td>
    <td class="px-4 py-3 tabular-nums whitespace-nowrap">${answers.toLocaleString('en-IN')} <span class="text-zinc-500 text-xs">(${d.higher.toLocaleString('en-IN')} higher, ${d.lower.toLocaleString('en-IN')} lower)</span></td>
    <td class="px-4 py-3 tabular-nums">${d.status === 'SETTLED' && answers > 0 ? `${d.right.toLocaleString('en-IN')} <span class="text-zinc-500 text-xs">(${Math.round((d.right / answers) * 100)}%)</span>` : '<span class="text-zinc-600">–</span>'}</td>
    <td class="px-4 py-3"><div class="flex flex-wrap justify-end items-start gap-2">${setClose}${callOff}</div></td>
  </tr>`;
}

function boardTable(board: BoardView): string {
  const rows = board.top
    .slice(0, 10)
    .map(
      (r) => `<tr class="border-t border-zinc-800">
        <td class="px-4 py-2 font-bold tabular-nums w-16">#${r.rank}</td>
        <td class="px-4 py-2">${esc(r.name ?? 'Trader')}</td>
        <td class="px-4 py-2 tabular-nums text-right">${r.right} right of ${r.answered}</td>
      </tr>`,
    )
    .join('');
  return `<section class="mt-8 ${CARD} overflow-hidden">
    <div class="px-5 py-3 border-b border-zinc-800 flex items-center justify-between gap-4">
      <h3 class="font-bold">This month’s board</h3>
      <span class="text-xs text-zinc-500">${n(board.players, 'player')}</span>
    </div>
    <table class="w-full text-sm"><tbody>${rows || '<tr><td class="px-4 py-6 text-center text-zinc-500">No settled answers this month yet.</td></tr>'}</tbody></table>
  </section>`;
}

const CONFIRM_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
})();
</script>`;

export function challengeBody(o: {
  view: ChallengeAdminView;
  history: AdminAuditLog[];
  notice: ChallengeNotice | null;
}): string {
  const { view } = o;
  const switchForm = view.on
    ? `<form method="post" action="${PAGE}/off" data-confirm="Turn the daily challenge off? The app stops showing it and no question opens. Streaks don’t break while it’s off."><button class="${BTN_BAD}">Turn it off</button></form>`
    : `<form method="post" action="${PAGE}/on"><button class="${BTN_GOOD}">Turn it on</button></form>`;
  return `${
    o.notice
      ? `<div class="mb-4 text-sm px-4 py-3 rounded-xl ${o.notice.ok ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30' : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'}">${esc(o.notice.message)}</div>`
      : ''
  }
  <div class="${CARD} px-5 py-4 flex flex-wrap items-center justify-between gap-4">
    <div class="max-w-3xl">
      <div class="flex items-center gap-2 font-bold">Will Nifty 50 close higher or lower? ${view.on ? pill('ON', 'good') : pill('OFF', 'bad')}</div>
      <p class="text-sm text-zinc-400 mt-1">One question per trading day. Answers open at the close (3:30 PM) and stop when the market opens (9:15 AM). It settles by itself a little after 4 PM, or by about 6 PM when the close is nearly level. Streaks count trading days answered in a row, right or wrong; right answers count on the month’s board. No wallet money.</p>
      <p class="text-xs text-zinc-500 mt-2">${n(view.streaks, 'person has', 'people have')} a streak running · ${n(view.muted, 'person', 'people')} turned its notifications off</p>
    </div>
    ${switchForm}
  </div>
  <section class="mt-6 ${CARD} overflow-x-auto">
    <table class="w-full text-sm">
      <thead class="text-left text-[11px] uppercase tracking-wider text-zinc-500"><tr>
        <th class="px-4 py-3">Day</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Nifty 50</th><th class="px-4 py-3">Answers</th><th class="px-4 py-3">Right</th><th class="px-4 py-3"></th>
      </tr></thead>
      <tbody>${
        view.days.map(dayRow).join('') ||
        '<tr><td colspan="6" class="px-4 py-12 text-center text-zinc-500">No question yet: the first opens at the next close.</td></tr>'
      }</tbody>
    </table>
  </section>
  ${boardTable(view.board)}
  ${actionHistory(o.history, {
    title: 'What admins did here',
    empty: 'Nothing yet: every day has run by itself.',
  })}
  ${CONFIRM_SCRIPT}`;
}
