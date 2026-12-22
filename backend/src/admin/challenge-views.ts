import type { AdminAuditLog } from '@prisma/client';
import {
  clip,
  clockIst,
  dayLabel,
  MAX_BONUS,
  optionLetter,
  QUESTION_LIMITS,
  rupees,
} from '../challenge/challenge-rules';
import type {
  AdminQuestion,
  BoardView,
  ChallengeAdminView,
} from '../challenge/challenge.service';
import { istDate } from '../common/market-calendar';
import { actionHistory, esc, pill, type Tone } from './admin-views';

/// The admin console's Daily challenge page (owner, 18 and 22 Dec 2026): the
/// question bank, the bonus for a right answer, the question taking answers,
/// how each day went and this month's board.

const CARD = 'bg-zinc-900/60 border border-zinc-800 rounded-2xl';
const FIELD =
  'bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-1.5 text-sm focus:outline-none focus:border-indigo-500';
const INPUT = `w-36 ${FIELD}`;
const WIDE = `w-full ${FIELD}`;
const BTN =
  'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap';
const BTN_MAIN = `${BTN} bg-indigo-500 hover:bg-indigo-400 text-white border-indigo-400`;
const BTN_BAD = `${BTN} bg-rose-500/15 text-rose-200 border-rose-500/40 hover:bg-rose-500/25`;
const BTN_GOOD = `${BTN} bg-emerald-500/15 text-emerald-200 border-emerald-500/40 hover:bg-emerald-500/25`;
const BTN_QUIET = `${BTN} bg-zinc-800/60 text-zinc-200 border-zinc-700 hover:bg-zinc-800`;
const SUMMARY =
  'cursor-pointer text-xs font-bold text-indigo-300 hover:underline select-none';

const PAGE = '/admin/daily-challenge';

export interface ChallengeNotice {
  ok: boolean;
  message: string;
}

type Day = ChallengeAdminView['days'][number];

const n = (count: number, one: string, many = `${one}s`) =>
  `${count.toLocaleString('en-IN')} ${count === 1 ? one : many}`;

const pct = (part: number, whole: number) =>
  whole > 0 ? `${Math.round((part / whole) * 100)}%` : '–';

/** "Tuesday, 22 Dec at 9:15 AM" */
const closesAt = (iso: string) => {
  const ms = Date.parse(iso);
  return `${dayLabel(istDate(ms))} at ${clockIst(ms)}`;
};

// ─── A question's form (add and edit) ─────────────────────────────────

function questionForm(o: {
  action: string;
  button: string;
  q: Pick<
    AdminQuestion,
    'prompt' | 'options' | 'answer' | 'explanation'
  > | null;
  confirm?: string;
}): string {
  const L = QUESTION_LIMITS;
  const boxes = [0, 1, 2, 3]
    .map((i) => {
      const text = o.q?.options[i] ?? '';
      const right = o.q !== null && o.q.answer === i;
      return `<label class="flex items-center gap-2">
        <input type="radio" name="answer" value="${i}" ${right ? 'checked' : ''} ${i === 0 ? 'required' : ''} class="accent-emerald-500 w-4 h-4 shrink-0" title="The right answer" />
        <span class="w-4 text-xs font-bold text-zinc-500">${optionLetter(i)}</span>
        <input name="option${i}" value="${esc(text)}" maxlength="${L.option.max}" placeholder="${i < 2 ? 'Answer' : 'Answer (optional)'}" class="${WIDE}" />
      </label>`;
    })
    .join('');
  return `<form method="post" action="${o.action}" class="mt-3 space-y-3 max-w-3xl"${o.confirm ? ` data-confirm="${esc(o.confirm)}"` : ''}>
    <label class="block text-[11px] text-zinc-500">The question
      <textarea name="prompt" rows="2" required minlength="${L.prompt.min}" maxlength="${L.prompt.max}" class="mt-1 block ${WIDE}">${esc(o.q?.prompt ?? '')}</textarea>
    </label>
    <div class="space-y-2">
      <div class="text-[11px] text-zinc-500">Answers: tick the right one. Leave the last boxes empty for two or three answers.</div>
      ${boxes}
    </div>
    <label class="block text-[11px] text-zinc-500">Why it’s right (shown with the result; optional)
      <textarea name="explanation" rows="2" maxlength="${L.explanation.max}" class="mt-1 block ${WIDE}">${esc(o.q?.explanation ?? '')}</textarea>
    </label>
    <button class="${BTN_MAIN}">${esc(o.button)}</button>
  </form>`;
}

function optionList(
  options: string[],
  right: number | null,
  counts?: number[],
) {
  const total = counts?.reduce((s, c) => s + c, 0) ?? 0;
  return `<ul class="mt-2 grid gap-1 sm:grid-cols-2 text-sm">${options
    .map((text, i) => {
      const ok = i === right;
      const count = counts
        ? ` <span class="text-zinc-500 text-xs tabular-nums">${counts[i].toLocaleString('en-IN')} (${pct(counts[i], total)})</span>`
        : '';
      return `<li class="${ok ? 'text-emerald-300 font-bold' : 'text-zinc-400'}">${optionLetter(i)}. ${esc(text)}${ok ? ' ✓' : ''}${count}</li>`;
    })
    .join('')}</ul>`;
}

// ─── The question taking answers ──────────────────────────────────────

function openCard(view: ChallengeAdminView): string {
  const o = view.open;
  const next = view.next
    ? `<p class="mt-4 text-xs text-zinc-500">Next: ${esc(dayLabel(view.next.day))} asks ${
        view.next.question
          ? `#${view.next.question.position}, “${esc(clip(view.next.question.prompt, 110))}”. To ask another, pin it to that day in the bank.`
          : 'nothing: the bank has no question in the line.'
      }</p>`
    : '';
  if (!o) {
    const inLine = view.questions.filter((q) => q.active).length;
    const why = !view.on
      ? 'The challenge is off.'
      : inLine === 0
        ? 'The bank has no question in the line: add one below, or put one back.'
        : 'The next question opens when the market opens.';
    return `<section class="mt-6 ${CARD} px-5 py-4">
      <h3 class="font-bold">No question is taking answers just now</h3>
      <p class="text-sm text-zinc-400 mt-1">${why}</p>
      ${next}
    </section>`;
  }
  const answers = o.counts.reduce((s, c) => s + c, 0);
  const others = view.questions
    .filter((q) => q.id !== o.questionId)
    .sort(
      (a, b) => Number(b.active) - Number(a.active) || a.position - b.position,
    )
    .map(
      (q) =>
        `<option value="${esc(q.id)}">#${q.position}${q.active ? '' : ' (out of the line)'}: ${esc(clip(q.prompt, 90))}</option>`,
    )
    .join('');
  const base = `${PAGE}/days/${esc(o.day)}`;
  const edit = o.questionId
    ? `<a href="${PAGE}?q=${encodeURIComponent(o.questionId)}#q-${esc(o.questionId)}" class="${BTN_QUIET}">Edit this question</a>`
    : '';
  const swap = others
    ? `<details><summary class="${SUMMARY} mt-1.5">Ask another question</summary>
        <form method="post" action="${base}/swap" class="mt-2 flex flex-wrap items-center gap-2" data-confirm="Ask another question for ${esc(dayLabel(o.day))}? ${answers > 0 ? `The ${n(answers, 'answer')} so far will be removed, and those people can answer the new question.` : 'Nobody has answered yet.'}">
          <select name="question" required class="${FIELD} max-w-xl">${others}</select>
          <button class="${BTN_MAIN}">Ask it</button>
        </form>
      </details>`
    : '';
  return `<section class="mt-6 ${CARD} px-5 py-4">
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-bold">Taking answers: ${esc(dayLabel(o.day))} ${pill('OPEN', 'good')}</h3>
      <span class="text-xs text-zinc-500">Settles ${esc(closesAt(o.locksAt))} · ${n(answers, 'answer')}</span>
    </div>
    <p class="mt-3">${esc(o.prompt)}</p>
    ${optionList(o.options, o.answerIndex, o.counts)}
    ${o.explanation ? `<p class="mt-2 text-xs text-zinc-500">${esc(o.explanation)}</p>` : ''}
    <div class="mt-4 flex flex-wrap items-start gap-3">
      ${edit}
      ${swap}
      <form method="post" action="${base}/cancel" data-confirm="Call off the question for ${esc(dayLabel(o.day))}? No other question is asked until the next trading day; it counts for nothing and nobody’s streak breaks over it."><button class="${BTN_BAD}">Call off</button></form>
    </div>
    ${next}
  </section>`;
}

// ─── The bank ─────────────────────────────────────────────────────────

function questionRow(
  q: AdminQuestion,
  o: { first: boolean; last: boolean; open: boolean; focus: boolean },
): string {
  const base = `${PAGE}/questions/${esc(q.id)}`;
  const chips = [
    q.active ? pill('IN THE LINE', 'good') : pill('OUT OF THE LINE', 'idle'),
    o.open ? pill('TAKING ANSWERS', 'warn') : '',
    q.pinnedDay
      ? pill(`PINNED: ${dayLabel(q.pinnedDay).toUpperCase()}`, 'warn')
      : '',
    q.askedOn
      ? `<span class="text-zinc-500">Last asked ${esc(dayLabel(q.askedOn))}</span>`
      : '<span class="text-zinc-500">Never asked</span>',
  ]
    .filter(Boolean)
    .join(' ');
  const move = (dir: 'up' | 'down', off: boolean) =>
    `<form method="post" action="${base}/move"><input type="hidden" name="dir" value="${dir}" /><button class="${BTN_QUIET}" ${off ? 'disabled' : ''} title="Move ${dir}">${dir === 'up' ? '↑' : '↓'}</button></form>`;
  const toggle = q.active
    ? `<form method="post" action="${base}/active"${q.pinnedDay ? ' data-confirm="Take it out of the line? Its pinned day goes too."' : ''}><input type="hidden" name="on" value="0" /><button class="${BTN_QUIET}">Take out</button></form>`
    : `<form method="post" action="${base}/active"><input type="hidden" name="on" value="1" /><button class="${BTN_GOOD}">Put back</button></form>`;
  const del = o.open
    ? ''
    : `<form method="post" action="${base}/delete" data-confirm="Delete question #${q.position}? Days that asked it keep their copy."><button class="${BTN_BAD}">Delete</button></form>`;
  const pin = `<details><summary class="${SUMMARY}">${q.pinnedDay ? 'Change its day' : 'Pin to a day'}</summary>
      <form method="post" action="${base}/pin" class="mt-2 flex flex-wrap items-end gap-2">
        <label class="text-[11px] text-zinc-500">A trading day still to come<br><input type="date" name="day" value="${esc(q.pinnedDay ?? '')}" required class="${INPUT}" /></label>
        <button class="${BTN_MAIN}">Pin</button>
      </form>
      ${
        q.pinnedDay
          ? `<form method="post" action="${base}/pin" class="mt-2"><input type="hidden" name="day" value="" /><button class="${BTN_QUIET}">Unpin</button></form>`
          : ''
      }
    </details>`;
  const edit = `<details${o.focus ? ' open' : ''}><summary class="${SUMMARY}">Edit</summary>${questionForm(
    {
      action: base,
      button: 'Save',
      q,
      confirm: o.open
        ? 'This question is taking answers now: players see the change at once. Answers to an answer you take away are cleared.'
        : undefined,
    },
  )}</details>`;
  return `<div id="q-${esc(q.id)}" class="px-5 py-4 scroll-mt-20 ${o.focus ? 'bg-indigo-500/10' : ''}">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2 text-xs"><span class="font-bold text-zinc-300">#${q.position}</span> ${chips}</div>
        <p class="mt-1 ${q.active ? '' : 'text-zinc-400'}">${esc(q.prompt)}</p>
        ${optionList(q.options, q.answer)}
        ${q.explanation ? `<p class="mt-1 text-xs text-zinc-500">${esc(q.explanation)}</p>` : ''}
      </div>
      <div class="flex flex-wrap items-center gap-2">${move('up', o.first)}${move('down', o.last)}${toggle}${del}</div>
    </div>
    <div class="mt-2 flex flex-wrap items-start gap-x-6 gap-y-2">${edit}${pin}</div>
  </div>`;
}

function bankSection(view: ChallengeAdminView, focus: string | null): string {
  const qs = view.questions;
  const inLine = qs.filter((q) => q.active).length;
  const fresh = qs.filter((q) => q.active && !q.askedOn).length;
  const rows = qs
    .map((q, i) =>
      questionRow(q, {
        first: i === 0,
        last: i === qs.length - 1,
        open: view.open?.questionId === q.id,
        focus: focus === q.id,
      }),
    )
    .join('');
  return `<section id="bank" class="mt-8 ${CARD} overflow-hidden">
    <div class="px-5 py-3 border-b border-zinc-800 flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-bold">Question bank</h3>
      <span class="text-xs text-zinc-500">${n(qs.length, 'question')} · ${inLine.toLocaleString('en-IN')} in the line · ${fresh.toLocaleString('en-IN')} never asked</span>
    </div>
    <p class="px-5 pt-3 text-xs text-zinc-500">Each trading day asks the question pinned to it; otherwise the first in the line never asked; once every question has been asked, the one asked longest ago. A question out of the line is never asked.</p>
    <details class="px-5 py-3 border-b border-zinc-800"${qs.length === 0 ? ' open' : ''}>
      <summary class="cursor-pointer text-sm font-bold text-indigo-300 hover:underline select-none">+ Add a question</summary>
      ${questionForm({ action: `${PAGE}/questions`, button: 'Add it', q: null })}
    </details>
    <div class="divide-y divide-zinc-800">${rows || '<p class="px-5 py-10 text-center text-zinc-500">No questions yet.</p>'}</div>
  </section>`;
}

// ─── Past days ────────────────────────────────────────────────────────

function statusOf(d: Day): [string, Tone] {
  if (d.status === 'CANCELLED') return ['CALLED OFF', 'bad'];
  if (d.status === 'SETTLED') return ['SETTLED', 'good'];
  return d.locked ? ['SETTLING', 'warn'] : ['TAKING ANSWERS', 'idle'];
}

function dayRow(d: Day): string {
  const base = `${PAGE}/days/${esc(d.day)}`;
  const settled = d.status === 'SETTLED';
  const right =
    d.answerIndex === null
      ? '<span class="text-zinc-600">–</span>'
      : `${optionLetter(d.answerIndex)}. ${esc(clip(d.options[d.answerIndex] ?? '', 40))}`;
  const correct =
    d.bank && d.status !== 'CANCELLED'
      ? `<details class="text-right"><summary class="${SUMMARY}">Correct the answer</summary>
        <form method="post" action="${base}/answer" class="mt-2 space-y-1 text-left"${settled ? ` data-confirm="Mark every answer for ${esc(dayLabel(d.day))} again? Newly right answers earn the bonus; newly wrong ones lose it unless it was redeemed already."` : ''}>
          ${d.options
            .map(
              (text, i) =>
                `<label class="flex items-center gap-2 text-xs"><input type="radio" name="answer" value="${i}" ${i === d.answerIndex ? 'checked' : ''} required class="accent-emerald-500" /> ${optionLetter(i)}. ${esc(clip(text, 50))}</label>`,
            )
            .join('')}
          <button class="${BTN_MAIN} mt-1">Save</button>
        </form>
      </details>`
      : '';
  const callOff =
    d.status === 'CANCELLED'
      ? ''
      : `<form method="post" action="${base}/cancel" data-confirm="Call off the question for ${esc(dayLabel(d.day))}? It counts for nothing: nobody’s streak breaks over it, and bonuses not yet redeemed are taken back."><button class="${BTN_BAD}">Call off</button></form>`;
  const [label, tone] = statusOf(d);
  return `<tr class="border-t border-zinc-800 align-top">
    <td class="px-4 py-3 whitespace-nowrap">${esc(dayLabel(d.day))}</td>
    <td class="px-4 py-3">${pill(label, tone)}${d.decidedBy ? `<div class="text-[11px] text-zinc-500 mt-1">by ${esc(d.decidedBy)}</div>` : ''}</td>
    <td class="px-4 py-3 max-w-md"><span title="${esc(d.prompt)}">${esc(clip(d.prompt, 90))}</span>${d.bank ? '' : ' <span class="text-[11px] text-zinc-500">(before the bank)</span>'}</td>
    <td class="px-4 py-3">${right}</td>
    <td class="px-4 py-3 tabular-nums">${d.answers.toLocaleString('en-IN')}</td>
    <td class="px-4 py-3 tabular-nums whitespace-nowrap">${settled && d.answers > 0 ? `${d.right.toLocaleString('en-IN')} <span class="text-zinc-500 text-xs">(${pct(d.right, d.answers)})</span>` : '<span class="text-zinc-600">–</span>'}</td>
    <td class="px-4 py-3"><div class="flex flex-wrap justify-end items-start gap-2">${correct}${callOff}</div></td>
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
  /** The question just changed: its row is marked and its form open. */
  focus: string | null;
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
      <div class="flex items-center gap-2 font-bold">Daily challenge ${view.on ? pill('ON', 'good') : pill('OFF', 'bad')}</div>
      <p class="text-sm text-zinc-400 mt-1">One question per trading day, from the bank below. It opens when the market opens (9:15 AM) and takes answers until the next trading day’s open, when it settles by itself: Friday’s question is settled on Monday morning. Weekends, holidays and short sessions such as Muhurat are skipped. Streaks count trading days answered in a row, right or wrong; right answers count on the month’s board.</p>
      <p class="text-xs text-zinc-500 mt-2">${n(view.streaks, 'person has', 'people have')} a streak running · ${n(view.muted, 'person', 'people')} turned its notifications off</p>
    </div>
    ${switchForm}
  </div>
  <section class="mt-6 grid gap-4 md:grid-cols-2">
    <div class="${CARD} px-5 py-4">
      <h3 class="font-bold">Bonus for a right answer</h3>
      <p class="text-xs text-zinc-500 mt-1">Virtual money. It waits in the player’s Quiz tab until they redeem it by watching a rewarded ad (App ads › Rewarded ads; with those off, it is redeemed directly). A new amount applies to the question open now too; settled days keep theirs.</p>
      <form method="post" action="${PAGE}/settings" class="mt-3 flex flex-wrap items-end gap-2">
        <label class="text-[11px] text-zinc-500">Rupees, 0 to ${MAX_BONUS.toLocaleString('en-IN')}<br><input name="bonus" inputmode="numeric" required value="${view.bonus}" class="${INPUT}" /></label>
        <button class="${BTN_MAIN}">Save</button>
      </form>
    </div>
    <div class="${CARD} px-5 py-4">
      <h3 class="font-bold">Bonus wallets</h3>
      <div class="mt-3 grid grid-cols-2 gap-3">
        <div><div class="text-2xl font-bold tabular-nums">${rupees(view.wallet.waiting)}</div><div class="text-xs text-zinc-500">waiting, for ${n(view.wallet.people, 'person', 'people')}</div></div>
        <div><div class="text-2xl font-bold tabular-nums">${rupees(view.wallet.redeemed)}</div><div class="text-xs text-zinc-500">redeemed so far</div></div>
      </div>
    </div>
  </section>
  ${openCard(view)}
  ${bankSection(view, o.focus)}
  <section class="mt-8 ${CARD} overflow-x-auto">
    <div class="px-5 py-3 border-b border-zinc-800"><h3 class="font-bold">Days</h3></div>
    <table class="w-full text-sm">
      <thead class="text-left text-[11px] uppercase tracking-wider text-zinc-500"><tr>
        <th class="px-4 py-3">Day</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Question</th><th class="px-4 py-3">Right answer</th><th class="px-4 py-3">Answers</th><th class="px-4 py-3">Right</th><th class="px-4 py-3"></th>
      </tr></thead>
      <tbody>${
        view.days.map(dayRow).join('') ||
        '<tr><td colspan="7" class="px-4 py-12 text-center text-zinc-500">No question yet: the first opens at the next market open.</td></tr>'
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
