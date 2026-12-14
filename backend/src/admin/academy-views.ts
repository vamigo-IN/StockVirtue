import {
  ACADEMY_ICONS,
  ACADEMY_TINTS,
  CONTENT_LIMITS,
  type ContentProblem,
  type LessonCard,
  type QuizQuestion,
} from '../learn/academy-content';
import { CHART_LIMITS, chartScene } from '../learn/academy-chart';
import { CHART_CSS_DARK, chartSvg } from '../learn/academy-chart-svg';
import { CHART_TEMPLATES, chartJson } from '../learn/academy-chart-templates';
import type { AdminModule } from '../learn/academy-editor.service';
import type {
  BonusQuizInput,
  LessonInput,
  ModuleInput,
} from '../learn/academy-forms';
import { istLocalValue } from '../learn/academy-forms';
import {
  QUIZ_DEFAULTS,
  QUIZ_LIMITS,
  type QuizStatus,
  passMark,
} from '../learn/bonus-quiz-rules';
import type {
  AdminEntryRow,
  AdminQuizRow,
} from '../learn/bonus-quizzes.service';
import { esc, istIso } from './admin-views';

/// The admin console's Academy pages (owner, 8 Dec 2026): the lessons and
/// their quizzes, and bonus quizzes. Server-rendered like every other page;
/// the card and question editors are a little script that turns the
/// editor's fields into JSON on submit (the server checks it all again).

const INPUT =
  'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500';
const LABEL = 'block text-xs uppercase tracking-wider text-zinc-500 mb-1';
const CARD = 'bg-zinc-900/60 border border-zinc-800 rounded-2xl';
const BTN =
  'inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-bold bg-indigo-500 hover:bg-indigo-400 text-white transition';
const BTN_QUIET =
  'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition';
const BTN_DANGER =
  'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 transition';

/** What the last action did, shown at the top (fixed messages only). */
export interface Notice {
  tone: 'good' | 'warn' | 'bad';
  text: string;
}

function pill(text: string, tone: 'good' | 'warn' | 'bad' | 'idle'): string {
  const cls = {
    good: 'bg-emerald-500/15 text-emerald-300',
    warn: 'bg-amber-500/15 text-amber-300',
    bad: 'bg-rose-500/15 text-rose-300',
    idle: 'bg-zinc-700/30 text-zinc-400',
  }[tone];
  return `<span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider ${cls}">${esc(text)}</span>`;
}

function when(d: Date): string {
  return `${istIso(d).replace('T', ' ').slice(0, 16)} IST`;
}

function rupees(n: number): string {
  return `₹${n.toLocaleString('en-IN')}`;
}

function paise(p: bigint): string {
  return rupees(Number(p / 100n));
}

function notices(notice: Notice | null, problems: ContentProblem[]): string {
  const out: string[] = [];
  if (notice) {
    const cls = {
      good: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
      warn: 'bg-amber-500/10 text-amber-200 border-amber-500/30',
      bad: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
    }[notice.tone];
    out.push(
      `<div class="text-sm px-4 py-3 rounded-xl border ${cls}">${esc(notice.text)}</div>`,
    );
  }
  if (problems.length) {
    out.push(`<div class="text-sm px-4 py-3 rounded-xl bg-rose-500/15 text-rose-300 border border-rose-500/30">
      <div class="font-bold mb-1">Nothing was saved. Please fix:</div>
      <ul class="list-disc pl-5 space-y-0.5">${problems.map((p) => `<li>${esc(p.message)}</li>`).join('')}</ul>
    </div>`);
  }
  return out.length ? `<div class="space-y-3 mb-6">${out.join('')}</div>` : '';
}

/** A one-button POST form; [confirm] asks first. */
function postButton(
  action: string,
  label: string,
  cls: string,
  opts: { confirm?: string; fields?: Record<string, string> } = {},
): string {
  const fields = Object.entries(opts.fields ?? {})
    .map(
      ([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}" />`,
    )
    .join('');
  const confirm = opts.confirm ? ` data-confirm="${esc(opts.confirm)}"` : '';
  return `<form method="post" action="${esc(action)}" class="inline"${confirm}>${fields}<button type="submit" class="${cls}">${label}</button></form>`;
}

function iconOptions(selected: string | undefined): string {
  return ACADEMY_ICONS.map(
    (name) =>
      `<option value="${name}" ${name === selected ? 'selected' : ''}>${name.replace(/_/g, ' ')}</option>`,
  ).join('');
}

function tintField(name: string, value: string, attrs = ''): string {
  const swatches = ACADEMY_TINTS.map(
    (t) =>
      `<button type="button" data-tint="${t}" title="${t}" class="w-6 h-6 rounded-md border border-zinc-700" style="background:${t}"></button>`,
  ).join('');
  return `<div class="flex items-center gap-2" data-tint-group>
    <input type="color" ${name ? `name="${name}"` : ''} value="${esc(value)}" ${attrs} class="h-9 w-14 bg-zinc-950 border border-zinc-800 rounded-lg p-1" />
    ${swatches}
  </div>`;
}

// ─── Academy: modules and lessons ─────────────────────────────────────

export function academyListBody(o: {
  modules: AdminModule[];
  notice: Notice | null;
}): string {
  const lessons = o.modules.reduce((n, m) => n + m.lessons.length, 0);
  const live = o.modules
    .filter((m) => m.published)
    .reduce((n, m) => n + m.lessons.filter((l) => l.published).length, 0);
  const modules = o.modules
    .map((m, mi) => {
      const rows = m.lessons
        .map(
          (l, li) => `<tr class="border-b border-zinc-800 last:border-0">
            <td class="py-2.5 pr-3 text-zinc-500 text-xs">${li + 1}</td>
            <td class="py-2.5 pr-3">
              <a href="/admin/academy/lessons/${esc(l.id)}" class="font-medium hover:text-indigo-300">${esc(l.title)}</a>
              <div class="text-[11px] text-zinc-500 font-mono">${esc(l.id)}</div>
            </td>
            <td class="py-2.5 pr-3">${l.published ? pill('PUBLISHED', 'good') : pill('HIDDEN', 'idle')}</td>
            <td class="py-2.5 pr-3 text-xs text-zinc-400">${l.cardCount} cards · ${l.quizSize ? `${l.quizSize}-question quiz` : 'no quiz'}</td>
            <td class="py-2.5 pr-3 text-xs text-zinc-400">${l.learners.toLocaleString('en-IN')} completed</td>
            <td class="py-2.5 text-right whitespace-nowrap space-x-1">
              <a href="/admin/academy/lessons/${esc(l.id)}" class="${BTN_QUIET}">Edit</a>
              ${li > 0 ? postButton(`/admin/academy/lessons/${l.id}/move`, '↑', BTN_QUIET, { fields: { direction: 'up' } }) : ''}
              ${li < m.lessons.length - 1 ? postButton(`/admin/academy/lessons/${l.id}/move`, '↓', BTN_QUIET, { fields: { direction: 'down' } }) : ''}
              ${postButton(
                `/admin/academy/lessons/${l.id}/delete`,
                'Delete',
                BTN_DANGER,
                {
                  confirm: `Delete the lesson “${l.title}”? Everyone who completed it keeps that record, but it leaves the Academy. To hide it instead, untick Published.`,
                },
              )}
            </td>
          </tr>`,
        )
        .join('');
      return `<section class="${CARD} p-5">
        <div class="flex flex-wrap items-start gap-3 mb-3">
          <div class="flex-1 min-w-[16rem]">
            <div class="flex items-center gap-2">
              <span class="text-zinc-500 text-xs">${mi + 1}.</span>
              <h2 class="font-bold">${esc(m.title)}</h2>
              ${m.published ? pill('PUBLISHED', 'good') : pill('HIDDEN', 'idle')}
            </div>
            <div class="text-xs text-zinc-400 mt-0.5">${esc(m.blurb)}</div>
            <div class="text-[11px] text-zinc-500 font-mono mt-0.5">${esc(m.id)}</div>
          </div>
          <div class="whitespace-nowrap space-x-1">
            <a href="/admin/academy/lessons/new?module=${encodeURIComponent(m.id)}" class="${BTN_QUIET}">+ Lesson</a>
            <a href="/admin/academy/modules/${esc(m.id)}" class="${BTN_QUIET}">Edit</a>
            ${mi > 0 ? postButton(`/admin/academy/modules/${m.id}/move`, '↑', BTN_QUIET, { fields: { direction: 'up' } }) : ''}
            ${mi < o.modules.length - 1 ? postButton(`/admin/academy/modules/${m.id}/move`, '↓', BTN_QUIET, { fields: { direction: 'down' } }) : ''}
            ${postButton(
              `/admin/academy/modules/${m.id}/delete`,
              'Delete',
              BTN_DANGER,
              {
                confirm: `Delete the module “${m.title}”? It must have no lessons left.`,
              },
            )}
          </div>
        </div>
        ${
          rows
            ? `<table class="w-full text-sm"><tbody>${rows}</tbody></table>`
            : '<div class="text-xs text-zinc-500">No lessons yet.</div>'
        }
      </section>`;
    })
    .join('');
  return `${notices(o.notice, [])}
  <div class="flex flex-wrap items-center gap-3 mb-6">
    <div class="text-sm text-zinc-400 flex-1">${o.modules.length} modules · ${lessons} lessons, ${live} in the app. The app shows published lessons in published modules, in this order. Bonus amounts are set on the <a href="/admin/ads" class="text-indigo-300 hover:underline">App ads</a> page.</div>
    <a href="/admin/academy/modules/new" class="${BTN_QUIET}">+ New module</a>
    <a href="/admin/academy/lessons/new" class="${BTN}">+ New lesson</a>
  </div>
  <div class="space-y-5">${modules || `<div class="${CARD} p-6 text-sm text-zinc-400">No modules yet: start with “New module”.</div>`}</div>
  ${EDITOR_SCRIPT}`;
}

export function academyModuleBody(o: {
  creating: boolean;
  input: ModuleInput;
  version: string | null;
  problems: ContentProblem[];
  notice: Notice | null;
}): string {
  const i = o.input;
  const action = o.creating
    ? '/admin/academy/modules'
    : `/admin/academy/modules/${encodeURIComponent(i.id)}`;
  return `${notices(o.notice, o.problems)}
  <form method="post" action="${esc(action)}" class="${CARD} p-6 max-w-2xl space-y-5">
    ${o.version ? `<input type="hidden" name="version" value="${esc(o.version)}" />` : ''}
    <div>
      <label class="${LABEL}">Module id</label>
      ${
        o.creating
          ? `<input name="id" value="${esc(i.id)}" required maxlength="${CONTENT_LIMITS.slug}" pattern="[a-z][a-z0-9_]{1,39}" placeholder="e.g. risk_management" class="${INPUT} font-mono" />
             <div class="text-xs text-zinc-500 mt-1">Lowercase letters, digits and underscores. It can't be changed later.</div>`
          : `<div class="font-mono text-sm text-zinc-300">${esc(i.id)}</div><input type="hidden" name="id" value="${esc(i.id)}" />`
      }
    </div>
    <div>
      <label class="${LABEL}">Title</label>
      <input name="title" value="${esc(i.title)}" required maxlength="${CONTENT_LIMITS.title}" class="${INPUT}" />
    </div>
    <div>
      <label class="${LABEL}">Summary</label>
      <input name="blurb" value="${esc(i.blurb)}" required maxlength="${CONTENT_LIMITS.blurb}" class="${INPUT}" />
    </div>
    <label class="flex items-center gap-3 cursor-pointer">
      <input type="checkbox" name="published" ${i.published ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" />
      <span class="text-sm">Published <span class="text-zinc-500">(untick to hide the module and its lessons from the app)</span></span>
    </label>
    <div class="flex gap-3">
      <button type="submit" class="${BTN}">${o.creating ? 'Create module' : 'Save'}</button>
      <a href="/admin/academy" class="${BTN_QUIET} py-2">Cancel</a>
    </div>
  </form>`;
}

/** A chart card's chart as typed, as saved, or nothing yet. */
function chartText(c: LessonCard): string {
  if (c.chartDraft !== undefined) return c.chartDraft;
  return c.chart ? chartJson(c.chart) : '';
}

/** The chart as it was last checked (saved, or sent with problems elsewhere). */
function chartPreview(c: LessonCard): string {
  if (!c.chart) {
    return `<div class="text-xs text-zinc-500">The preview shows here once the chart is saved.</div>`;
  }
  let svg: string;
  try {
    svg = chartSvg(chartScene(c.chart), 'wide');
  } catch {
    return `<div class="text-xs text-rose-300">This chart couldn't be drawn. Check its numbers.</div>`;
  }
  return `<div class="rounded-xl border border-zinc-800 bg-zinc-900 p-3">
      <div class="text-[11px] uppercase tracking-wider text-zinc-500 mb-2">Preview, as last saved (computers; phones get a narrower version)</div>
      ${svg}
    </div>`;
}

function cardItem(c: LessonCard): string {
  const example = c.kind === 'example';
  const chart = c.kind === 'chart';
  const templates = CHART_TEMPLATES.map(
    (t, k) => `<option value="${k}">${esc(t.name)}</option>`,
  ).join('');
  return `<div data-card class="border border-zinc-800 rounded-xl p-4 space-y-3 bg-zinc-950/40">
    <div class="flex flex-wrap items-center gap-2">
      <select data-f="kind" class="${INPUT} w-52">
        <option value="note" ${example || chart ? '' : 'selected'}>Note (text)</option>
        <option value="example" ${example ? 'selected' : ''}>Example (icon + colour)</option>
        <option value="chart" ${chart ? 'selected' : ''}>Chart (chart + text)</option>
      </select>
      <span class="flex-1"></span>
      <button type="button" data-act="up" class="${BTN_QUIET}">↑</button>
      <button type="button" data-act="down" class="${BTN_QUIET}">↓</button>
      <button type="button" data-act="remove" class="${BTN_DANGER}">Remove</button>
    </div>
    <input data-f="heading" value="${esc(c.heading)}" maxlength="${CONTENT_LIMITS.heading}" placeholder="Heading" class="${INPUT} font-semibold" />
    <textarea data-f="body" rows="4" maxlength="${CONTENT_LIMITS.body}" placeholder="The text the reader sees" class="${INPUT}">${esc(c.body)}</textarea>
    <div data-example class="flex flex-wrap items-center gap-3 ${example ? '' : 'hidden'}">
      <select data-f="icon" class="${INPUT} w-64">${iconOptions(c.icon ?? 'insights')}</select>
      ${tintField('', c.tint ?? '#22C55E', 'data-f="tint"')}
    </div>
    <div data-chart class="space-y-3 ${chart ? '' : 'hidden'}">
      <div class="flex flex-wrap items-center gap-2">
        <select data-f="template" class="${INPUT} w-80"><option value="">Start from a chart…</option>${templates}</select>
        <span class="text-xs text-zinc-500">Replaces the chart below. The text above shows under the chart (and on its own in apps older than 1.5.6).</span>
      </div>
      <textarea data-f="chart" rows="12" spellcheck="false" placeholder='{"type": "candles", "candles": [[open, high, low, close], …]}' class="${INPUT} font-mono text-xs leading-5">${esc(chartText(c))}</textarea>
      ${chart ? chartPreview(c) : ''}
    </div>
  </div>`;
}

function questionItem(q: QuizQuestion): string {
  const options = q.options
    .map((o, j) => optionRow(o, j === q.answer))
    .join('');
  return `<div data-question class="border border-zinc-800 rounded-xl p-4 space-y-3 bg-zinc-950/40">
    <div class="flex items-center gap-2">
      <span data-number class="text-xs font-bold text-zinc-400 uppercase tracking-wider">Question</span>
      <span class="flex-1"></span>
      <button type="button" data-act="up" class="${BTN_QUIET}">↑</button>
      <button type="button" data-act="down" class="${BTN_QUIET}">↓</button>
      <button type="button" data-act="remove" class="${BTN_DANGER}">Remove</button>
    </div>
    <textarea data-f="question" rows="2" maxlength="${CONTENT_LIMITS.question}" placeholder="The question" class="${INPUT}">${esc(q.question)}</textarea>
    <div class="text-[11px] text-zinc-500">Options: tick the right one.</div>
    <div data-options class="space-y-2">${options}</div>
    <button type="button" data-act="add-option" class="${BTN_QUIET}">+ Option</button>
    <textarea data-f="why" rows="2" maxlength="${CONTENT_LIMITS.why}" placeholder="Why it's right (shown after the quiz)" class="${INPUT}">${esc(q.why)}</textarea>
  </div>`;
}

function optionRow(text: string, right: boolean): string {
  return `<div data-option class="flex items-center gap-2">
    <input type="radio" data-f="right" ${right ? 'checked' : ''} class="accent-emerald-500 w-4 h-4" title="The right answer" />
    <input data-f="option" value="${esc(text)}" maxlength="${CONTENT_LIMITS.option}" placeholder="Option" class="${INPUT}" />
    <button type="button" data-act="remove-option" class="${BTN_DANGER}">✕</button>
  </div>`;
}

const BLANK_CARD: LessonCard = { kind: 'note', heading: '', body: '' };
/** No option ticked: the admin must mark the right one (the server checks). */
const BLANK_QUESTION: QuizQuestion = {
  question: '',
  options: ['', '', '', ''],
  answer: -1,
  why: '',
};

/** The cards editor: its items, an add button and the item template. */
function cardsEditor(cards: LessonCard[]): string {
  // The starting charts, for the editor's script (data only: never run).
  const templates = JSON.stringify(
    CHART_TEMPLATES.map((t) => chartJson(t.spec)),
  ).replace(/</g, '\\u003c');
  return `<style>${CHART_CSS_DARK}</style>
    ${CHART_HELP}
    <div data-list="cards" class="space-y-3">${cards.map(cardItem).join('')}</div>
    <button type="button" data-add="cards" class="${BTN_QUIET} mt-3">+ Card</button>
    <template data-template="cards">${cardItem(BLANK_CARD)}</template>
    <template data-template="option">${optionRow('', false)}</template>
    <script type="application/json" id="chart-templates">${templates}</script>`;
}

/** How a chart card's chart is written, for whoever edits one. */
const CHART_HELP = `<details class="mb-4 rounded-xl border border-zinc-800 bg-zinc-950/40 p-4 text-xs text-zinc-400 leading-6">
  <summary class="cursor-pointer text-zinc-300 font-semibold">How to write a chart</summary>
  <p class="mt-2">Pick a starting chart, then change it. Charts are made-up prices that show one idea; the website and the app say so under each one. Positions count candles (or points, or bars) from <b>0</b>.</p>
  <ul class="list-disc pl-5 mt-2 space-y-1">
    <li><b>"type"</b>: <code>candles</code>, <code>line</code>, <code>bars</code> or <code>xy</code> (x–y, e.g. profit or loss at expiry).</li>
    <li><b>"candles"</b>: ${CHART_LIMITS.candles.min}–${CHART_LIMITS.candles.max} of <code>[open, high, low, close]</code>, or with a 5th number, the volume.</li>
    <li><b>"series"</b> (line, xy): up to ${CHART_LIMITS.series} of <code>{"label": "…", "values": […]}</code> (line) or <code>{"label": "…", "points": [[x, y], …]}</code> (xy); <code>"dash": true</code>, <code>"area": true</code>.</li>
    <li><b>"bars"</b>: <code>{"label": "…", "value": 12}</code>, ${CHART_LIMITS.bars.min}–${CHART_LIMITS.bars.max} of them.</li>
    <li><b>"overlays"</b> (candles, line): <code>{"kind": "sma", "period": 20}</code>, <code>"ema"</code>, or <code>{"kind": "bollinger", "period": 20, "mult": 2}</code>.</li>
    <li><b>"panel"</b> under the chart: <code>{"kind": "volume"}</code>, <code>{"kind": "rsi", "period": 14}</code> or <code>{"kind": "macd", "fast": 12, "slow": 26, "signal": 9}</code>.</li>
    <li><b>"levels"</b>: <code>{"y": 450, "label": "Support ₹450", "tone": "up", "dash": true}</code>. <b>"zones"</b>: <code>{"from": 440, "to": 455, "label": "…"}</code>.</li>
    <li><b>"lines"</b>: <code>{"from": [x, y], "to": [x, y], "label": "Trend line"}</code>. <b>"spans"</b> (shaded stretches): <code>{"from": 20, "to": 26, "label": "…"}</code>.</li>
    <li><b>"marks"</b> (notes): <code>{"at": 12, "label": "Hammer", "place": "below"}</code>; it points at the candle's low (below) or high (above) unless you give <code>"y"</code>.</li>
    <li><b>"xLabels"</b>: <code>[[0, "1 Oct"], [20, "29 Oct"]]</code>. <b>"unit"</b>: <code>"₹"</code>, <code>"%"</code> or <code>""</code>; <b>"xUnit"</b> for xy. <b>"xTitle"</b>, <b>"yTitle"</b>: axis names.</li>
    <li><b>"tone"</b> (colours): ${['up', 'down', 'accent', 'blue', 'amber', 'purple', 'muted'].map((t) => `<code>${t}</code>`).join(', ')}.</li>
  </ul>
</details>`;

/** The questions editor (lessons and bonus quizzes). */
function questionsEditor(
  questions: QuizQuestion[],
  opts: { locked?: boolean } = {},
): string {
  const list = `<div data-list="questions" class="space-y-3">${questions.map(questionItem).join('')}</div>`;
  if (opts.locked) {
    return `<fieldset disabled class="opacity-70">${list}</fieldset>`;
  }
  return `${list}
    <button type="button" data-add="questions" class="${BTN_QUIET} mt-3">+ Question</button>
    <template data-template="questions">${questionItem(BLANK_QUESTION)}</template>
    <template data-template="option">${optionRow('', false)}</template>`;
}

export function academyLessonBody(o: {
  creating: boolean;
  input: LessonInput;
  modules: { id: string; title: string }[];
  version: string | null;
  problems: ContentProblem[];
  notice: Notice | null;
  learners?: number;
}): string {
  const i = o.input;
  const action = o.creating
    ? '/admin/academy/lessons'
    : `/admin/academy/lessons/${encodeURIComponent(i.id)}`;
  const moduleOptions = o.modules
    .map(
      (m) =>
        `<option value="${esc(m.id)}" ${m.id === i.moduleId ? 'selected' : ''}>${esc(m.title)}</option>`,
    )
    .join('');
  return `${notices(o.notice, o.problems)}
  <form method="post" action="${esc(action)}" data-editor class="space-y-6 max-w-4xl">
    ${o.version ? `<input type="hidden" name="version" value="${esc(o.version)}" />` : ''}
    <input type="hidden" name="cards" data-json="cards" />
    <input type="hidden" name="quiz" data-json="questions" />
    <section class="${CARD} p-6 space-y-5">
      <div class="grid sm:grid-cols-2 gap-5">
        <div>
          <label class="${LABEL}">Lesson id</label>
          ${
            o.creating
              ? `<input name="id" value="${esc(i.id)}" required maxlength="${CONTENT_LIMITS.slug}" pattern="[a-z][a-z0-9_]{1,39}" placeholder="e.g. stop_losses" class="${INPUT} font-mono" />
                 <div class="text-xs text-zinc-500 mt-1">Can't be changed later: progress and bonuses are kept by it.</div>`
              : `<div class="font-mono text-sm text-zinc-300 py-2">${esc(i.id)}</div><input type="hidden" name="id" value="${esc(i.id)}" />
                 ${o.learners !== undefined ? `<div class="text-xs text-zinc-500">${o.learners.toLocaleString('en-IN')} people completed it.</div>` : ''}`
          }
        </div>
        <div>
          <label class="${LABEL}">Module</label>
          <select name="moduleId" class="${INPUT}">${moduleOptions}</select>
        </div>
      </div>
      <div>
        <label class="${LABEL}">Title</label>
        <input name="title" value="${esc(i.title)}" required maxlength="${CONTENT_LIMITS.title}" class="${INPUT}" />
      </div>
      <div>
        <label class="${LABEL}">Summary (under the title in the list)</label>
        <input name="blurb" value="${esc(i.blurb)}" required maxlength="${CONTENT_LIMITS.blurb}" class="${INPUT}" />
      </div>
      <div class="grid sm:grid-cols-2 gap-5">
        <div>
          <label class="${LABEL}">Icon</label>
          <select name="icon" class="${INPUT}">${iconOptions(i.icon || 'school')}</select>
        </div>
        <div>
          <label class="${LABEL}">Colour</label>
          ${tintField('tint', i.tint || '#22C55E')}
        </div>
      </div>
      <label class="flex items-center gap-3 cursor-pointer">
        <input type="checkbox" name="published" ${i.published ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" />
        <span class="text-sm">Published <span class="text-zinc-500">(untick to hide it from the app)</span></span>
      </label>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">Cards</h2>
      <div class="text-xs text-zinc-500 mb-4">What the reader swipes through in the app, in order (${CONTENT_LIMITS.cards.min}–${CONTENT_LIMITS.cards.max}); the website shows them as one page. A note is text; an example also shows an icon in a colour; a chart card shows a chart above its text.</div>
      ${cardsEditor(i.cards)}
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">Quick quiz</h2>
      <div class="text-xs text-zinc-500 mb-4">Up to ${CONTENT_LIMITS.lessonQuestions.max} questions, asked after the cards. Every answer must be right to pass; passing completes the lesson and earns the Academy bonus. With no questions, the lesson completes once read (no bonus).</div>
      ${questionsEditor(i.quiz)}
    </section>
    <div class="flex gap-3">
      <button type="submit" class="${BTN}">${o.creating ? 'Create lesson' : 'Save lesson'}</button>
      <a href="/admin/academy" class="${BTN_QUIET} py-2">Cancel</a>
    </div>
  </form>
  ${EDITOR_SCRIPT}`;
}

// ─── Bonus quizzes ────────────────────────────────────────────────────

function statusPill(status: QuizStatus): string {
  switch (status) {
    case 'draft':
      return pill('DRAFT', 'idle');
    case 'upcoming':
      return pill('UPCOMING', 'warn');
    case 'live':
      return pill('LIVE', 'good');
    case 'ended':
      return pill('SETTLING', 'warn');
    case 'finished':
      return pill('FINISHED', 'idle');
  }
}

export function quizListBody(o: {
  rows: AdminQuizRow[];
  notice: Notice | null;
}): string {
  const rows = o.rows
    .map(({ quiz: q, status, participants, passers, tries }) => {
      const questions = Array.isArray(q.questions) ? q.questions.length : 0;
      return `<tr class="border-b border-zinc-800 last:border-0 align-top">
        <td class="py-3 pr-4">
          <a href="/admin/quizzes/${q.id}" class="font-medium hover:text-indigo-300">${esc(q.title)}</a>
          <div class="text-[11px] text-zinc-500">${questions} questions · ${Math.round(q.timeLimitSec / 60)} min a try · ${q.maxAttempts} ${q.maxAttempts === 1 ? 'try' : 'tries'} · pass ${q.passPercent}%</div>
        </td>
        <td class="py-3 pr-4">${statusPill(status)}</td>
        <td class="py-3 pr-4 text-xs text-zinc-400 whitespace-nowrap">${when(q.startsAt)}<br />→ ${when(q.endsAt)}</td>
        <td class="py-3 pr-4 text-xs text-zinc-300 whitespace-nowrap">${paise(q.rewardP)} for passing<br /><span class="text-zinc-500">${paise(q.prize1P)} / ${paise(q.prize2P)} / ${paise(q.prize3P)}</span></td>
        <td class="py-3 pr-4 text-xs text-zinc-300 whitespace-nowrap">${participants.toLocaleString('en-IN')} took part<br /><span class="text-zinc-500">${passers.toLocaleString('en-IN')} passed · ${tries.toLocaleString('en-IN')} tries</span></td>
        <td class="py-3 text-right"><a href="/admin/quizzes/${q.id}" class="${BTN_QUIET}">Open</a></td>
      </tr>`;
    })
    .join('');
  return `${notices(o.notice, [])}
  <div class="flex flex-wrap items-center gap-3 mb-6">
    <div class="text-sm text-zinc-400 flex-1">A bonus quiz opens and closes at the times you set. Passing earns the reward (claimed after a rewarded ad when ads are on, like the Academy bonus). A minute after it closes, everyone who passed is ranked and the top three are paid their prizes straight into their cash balance.</div>
    <a href="/admin/quizzes/new" class="${BTN}">+ New bonus quiz</a>
  </div>
  <section class="${CARD} p-5 overflow-x-auto">
    ${
      rows
        ? `<table class="w-full text-sm"><thead><tr class="text-left text-[11px] uppercase tracking-wider text-zinc-500">
            <th class="pb-2 pr-4">Quiz</th><th class="pb-2 pr-4">Status</th><th class="pb-2 pr-4">Open (IST)</th><th class="pb-2 pr-4">Reward · prizes</th><th class="pb-2 pr-4">People</th><th></th>
          </tr></thead><tbody>${rows}</tbody></table>`
        : '<div class="text-sm text-zinc-400">No bonus quizzes yet.</div>'
    }
  </section>`;
}

/** The form's values: what was typed, or the quiz as saved. */
export interface QuizFormValues {
  input: BonusQuizInput;
  /** What was typed for the dates, when they didn't read as dates. */
  startsAtText?: string;
  endsAtText?: string;
}

export function quizFormBody(o: {
  id: string | null;
  values: QuizFormValues;
  version: string | null;
  status: QuizStatus | null;
  /** Someone has started a try: the questions and rules are fixed. */
  locked: boolean;
  problems: ContentProblem[];
  notice: Notice | null;
  results: { tries: number; entries: AdminEntryRow[] } | null;
}): string {
  const i = o.values.input;
  const settled = o.status === 'finished';
  const started = o.locked || settled;
  const action = o.id ? `/admin/quizzes/${o.id}` : '/admin/quizzes';
  // Disabled fields aren't sent: the server keeps those parts as saved.
  const opening = started ? 'disabled' : '';
  const closing = settled ? 'disabled' : '';
  const rules = started ? 'disabled' : '';
  const num = (
    name: string,
    label: string,
    value: number,
    limits: { min: number; max: number },
    attrs: string,
    help = '',
  ) => `<div>
      <label class="${LABEL}">${label}</label>
      <input type="number" name="${name}" value="${value}" min="${limits.min}" max="${limits.max}" step="1" required ${attrs} class="${INPUT}" />
      ${help ? `<div class="text-[11px] text-zinc-500 mt-1">${help}</div>` : ''}
    </div>`;
  const lockedNote = settled
    ? `<div class="text-xs px-3 py-2 rounded-lg bg-zinc-800/60 text-zinc-300">This quiz is settled: only the title, the description and whether it’s published can change.</div>`
    : o.locked
      ? `<div class="text-xs px-3 py-2 rounded-lg bg-amber-500/10 text-amber-200 border border-amber-500/20">People have started this quiz, so its opening time, questions, time, tries, pass mark and scoring are fixed (changing them now would be unfair). The closing time, the reward and the prizes can still change.</div>`
      : '';
  const mark = passMark(i.questions.length, i.passPercent);
  const actions = o.id
    ? `<div class="flex flex-wrap gap-2 mt-6">
        ${
          o.status === 'live'
            ? postButton(`/admin/quizzes/${o.id}/end`, 'End now', BTN_DANGER, {
                confirm:
                  'Close this quiz now? A minute later, everyone who passed is ranked and the top three are paid.',
              })
            : ''
        }
        ${
          o.results && o.results.tries === 0
            ? postButton(
                `/admin/quizzes/${o.id}/delete`,
                'Delete quiz',
                BTN_DANGER,
                {
                  confirm: 'Delete this quiz? Nobody has tried it yet.',
                },
              )
            : ''
        }
      </div>`
    : '';
  return `${notices(o.notice, o.problems)}
  <form method="post" action="${esc(action)}" data-editor class="space-y-6 max-w-4xl">
    ${o.version ? `<input type="hidden" name="version" value="${esc(o.version)}" />` : ''}
    ${started ? '' : '<input type="hidden" name="questions" data-json="questions" />'}
    ${lockedNote}
    <section class="${CARD} p-6 space-y-5">
      ${o.status ? `<div>${statusPill(o.status)}</div>` : ''}
      <div>
        <label class="${LABEL}">Title</label>
        <input name="title" value="${esc(i.title)}" required maxlength="${QUIZ_LIMITS.title}" class="${INPUT}" placeholder="e.g. Weekend options challenge" />
      </div>
      <div>
        <label class="${LABEL}">Description (shown in the app)</label>
        <textarea name="description" rows="3" maxlength="${QUIZ_LIMITS.description}" class="${INPUT}">${esc(i.description)}</textarea>
      </div>
      <div class="grid sm:grid-cols-2 gap-5">
        <div>
          <label class="${LABEL}">Opens (India time)</label>
          <input type="datetime-local" name="startsAt" value="${esc(o.values.startsAtText ?? (i.startsAt ? istLocalValue(i.startsAt) : ''))}" required ${opening} class="${INPUT}" />
        </div>
        <div>
          <label class="${LABEL}">Closes (India time)</label>
          <input type="datetime-local" name="endsAt" value="${esc(o.values.endsAtText ?? (i.endsAt ? istLocalValue(i.endsAt) : ''))}" required ${closing} class="${INPUT}" />
        </div>
      </div>
      <label class="flex items-center gap-3 cursor-pointer">
        <input type="checkbox" name="published" ${i.published ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" />
        <span class="text-sm">Published <span class="text-zinc-500">(the app lists it from now, as “upcoming” until it opens. Unticking it hides the quiz and holds back its prizes until it’s published again.)</span></span>
      </label>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-4">Rules</h2>
      <div class="grid sm:grid-cols-3 gap-5">
        ${num('minutes', 'Minutes for one try', Math.round(i.timeLimitSec / 60), QUIZ_LIMITS.minutes, rules, 'The clock is the server’s.')}
        ${num('maxAttempts', 'Tries per person', i.maxAttempts, QUIZ_LIMITS.attempts, rules, '1 = no retry.')}
        ${num('passPercent', 'Pass mark (%)', i.passPercent, QUIZ_LIMITS.passPercent, rules, `Now: ${mark} of ${i.questions.length} right in one try.`)}
      </div>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">Money (virtual ₹, into the cash balance)</h2>
      <div class="text-xs text-zinc-500 mb-4">The reward for passing is claimed once in the app (after a rewarded ad when ads are on). The prizes go to the top three who passed, when the quiz is settled, with no ad. Neither counts towards room or leaderboard returns.</div>
      <div class="grid sm:grid-cols-4 gap-5">
        ${num('reward', 'Reward for passing (₹)', Number(i.rewardP / 100n), QUIZ_LIMITS.reward, settled ? 'disabled' : '')}
        ${num('prize1', '1st prize (₹)', Number(i.prizesP[0] / 100n), QUIZ_LIMITS.prize, settled ? 'disabled' : '')}
        ${num('prize2', '2nd prize (₹)', Number(i.prizesP[1] / 100n), QUIZ_LIMITS.prize, settled ? 'disabled' : '')}
        ${num('prize3', '3rd prize (₹)', Number(i.prizesP[2] / 100n), QUIZ_LIMITS.prize, settled ? 'disabled' : '')}
      </div>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">Scoring (decides the top three)</h2>
      <div class="text-xs text-zinc-500 mb-4">Score = points for each right answer in the person’s best try − points for each wrong or skipped answer over all their tries − points for each retry + up to the speed points (the share of the try’s time left, times the share right). Never below 0. Ties go to whoever handed in their best try first. A try not handed in before its time runs out counts as all wrong.</div>
      <div class="grid sm:grid-cols-4 gap-5">
        ${num('pointsRight', 'Per right answer', i.scoring.pointsRight, QUIZ_LIMITS.pointsRight, rules)}
        ${num('penaltyWrong', 'Off per wrong answer', i.scoring.penaltyWrong, QUIZ_LIMITS.points, rules)}
        ${num('penaltyRetry', 'Off per retry', i.scoring.penaltyRetry, QUIZ_LIMITS.points, rules)}
        ${num('speedBonus', 'Most for speed', i.scoring.speedBonus, QUIZ_LIMITS.points, rules)}
      </div>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">Questions</h2>
      <div class="text-xs text-zinc-500 mb-4">${CONTENT_LIMITS.bonusQuestions.min}–${CONTENT_LIMITS.bonusQuestions.max} questions. While the quiz runs, people only see how many they got right; the answers and explanations show once it closes.</div>
      ${questionsEditor(i.questions, { locked: started })}
    </section>
    <div class="flex gap-3">
      <button type="submit" class="${BTN}">${o.id ? 'Save quiz' : 'Create quiz'}</button>
      <a href="/admin/quizzes" class="${BTN_QUIET} py-2">Back</a>
    </div>
  </form>
  ${actions}
  ${o.results ? quizResults(o.results) : ''}
  ${EDITOR_SCRIPT}`;
}

function quizResults(r: { tries: number; entries: AdminEntryRow[] }): string {
  const rows = r.entries
    .map(
      (e) => `<tr class="border-b border-zinc-800 last:border-0">
        <td class="py-2 pr-3 text-xs">${e.rank ? `#${e.rank}` : e.passed ? '—' : '<span class="text-zinc-500">not passed</span>'}</td>
        <td class="py-2 pr-3"><a href="/admin/users/${esc(e.userId)}" class="hover:text-indigo-300">${esc(e.user.displayName ?? '—')}</a><div class="text-[11px] text-zinc-500">${esc(e.user.emailAlias ?? '')}</div></td>
        <td class="py-2 pr-3 font-semibold">${e.score.toLocaleString('en-IN')}</td>
        <td class="py-2 pr-3 text-xs text-zinc-400">${e.bestRight} right · ${(e.bestDurationMs / 1000).toFixed(1)} s</td>
        <td class="py-2 pr-3 text-xs text-zinc-400">${e.attempts} ${e.attempts === 1 ? 'try' : 'tries'} · ${e.totalWrong} wrong</td>
        <td class="py-2 text-xs">${e.prizeP !== null ? `<span class="text-emerald-300 font-semibold">${paise(e.prizeP)}</span>` : ''}</td>
      </tr>`,
    )
    .join('');
  return `<section class="${CARD} p-6 mt-8 max-w-4xl">
    <h2 class="font-bold mb-1">Results</h2>
    <div class="text-xs text-zinc-500 mb-4">${r.tries.toLocaleString('en-IN')} tries so far. Best first (those who passed), up to 100 people. While the quiz runs, the order can still change.</div>
    ${
      rows
        ? `<div class="overflow-x-auto"><table class="w-full text-sm"><thead><tr class="text-left text-[11px] uppercase tracking-wider text-zinc-500">
            <th class="pb-2 pr-3">Rank</th><th class="pb-2 pr-3">Person</th><th class="pb-2 pr-3">Score</th><th class="pb-2 pr-3">Best try</th><th class="pb-2 pr-3">Tries</th><th class="pb-2">Prize</th>
          </tr></thead><tbody>${rows}</tbody></table></div>`
        : '<div class="text-sm text-zinc-400">Nobody has taken it yet.</div>'
    }
  </section>`;
}

/** A new quiz's form, filled with the defaults: from the next full hour (IST), for a day. */
export function blankQuiz(now: Date): BonusQuizInput {
  const hour = 60 * 60_000;
  const ist = (5 * 60 + 30) * 60_000;
  const startsAt = new Date(
    Math.ceil((now.getTime() + ist) / hour) * hour - ist,
  );
  return {
    title: '',
    description: '',
    published: false,
    startsAt,
    endsAt: new Date(startsAt.getTime() + 24 * hour),
    timeLimitSec: QUIZ_DEFAULTS.timeLimitSec,
    maxAttempts: QUIZ_DEFAULTS.maxAttempts,
    passPercent: QUIZ_DEFAULTS.passPercent,
    rewardP: BigInt(QUIZ_DEFAULTS.reward) * 100n,
    prizesP: [
      BigInt(QUIZ_DEFAULTS.prizes[0]) * 100n,
      BigInt(QUIZ_DEFAULTS.prizes[1]) * 100n,
      BigInt(QUIZ_DEFAULTS.prizes[2]) * 100n,
    ],
    scoring: {
      pointsRight: QUIZ_DEFAULTS.pointsRight,
      penaltyWrong: QUIZ_DEFAULTS.penaltyWrong,
      penaltyRetry: QUIZ_DEFAULTS.penaltyRetry,
      speedBonus: QUIZ_DEFAULTS.speedBonus,
    },
    questions: [{ ...BLANK_QUESTION, options: [...BLANK_QUESTION.options] }],
  };
}

/**
 * The editors' script (main.ts stamps the nonce on it): confirm prompts,
 * adding, moving and removing cards, questions and options, the colour
 * swatches, and on submit the cards and questions as JSON in their hidden
 * fields. No inline handlers: the admin pages' CSP allows none.
 */
const EDITOR_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
  function renumber(){
    document.querySelectorAll('[data-list="questions"]').forEach(function(list){
      list.querySelectorAll('[data-question]').forEach(function(q,i){
        var n=q.querySelector('[data-number]'); if(n) n.textContent='Question '+(i+1);
        var name='right-'+i+'-'+Math.random().toString(36).slice(2,7);
        q.querySelectorAll('input[type=radio][data-f=right]').forEach(function(r){ r.name=name; });
      });
    });
  }
  function template(name){
    var t=document.querySelector('template[data-template="'+name+'"]');
    return t ? t.content.firstElementChild.cloneNode(true) : null;
  }
  document.addEventListener('click',function(e){
    var b=e.target.closest('button'); if(!b) return;
    var add=b.getAttribute('data-add');
    if(add){ var item=template(add); var list=document.querySelector('[data-list="'+add+'"]'); if(item&&list){ list.appendChild(item); renumber(); var f=item.querySelector('input,textarea'); if(f) f.focus(); } return; }
    var tint=b.getAttribute('data-tint');
    if(tint){ var g=b.closest('[data-tint-group]'); var c=g&&g.querySelector('input[type=color]'); if(c) c.value=tint; return; }
    var act=b.getAttribute('data-act'); if(!act) return;
    if(act==='add-option'){ var q=b.closest('[data-question]'); var opts=q&&q.querySelector('[data-options]'); var row=template('option'); if(opts&&row&&opts.children.length<6){ opts.appendChild(row); renumber(); } return; }
    if(act==='remove-option'){ var o=b.closest('[data-option]'); if(o&&o.parentElement.children.length>2) o.remove(); return; }
    var it=b.closest('[data-card],[data-question]'); if(!it) return;
    if(act==='remove'){ it.remove(); }
    else if(act==='up'&&it.previousElementSibling){ it.parentElement.insertBefore(it,it.previousElementSibling); }
    else if(act==='down'&&it.nextElementSibling){ it.parentElement.insertBefore(it.nextElementSibling,it); }
    renumber();
  });
  document.addEventListener('change',function(e){
    if(e.target.matches('[data-card] select[data-f=kind]')){
      var card=e.target.closest('[data-card]');
      var ex=card.querySelector('[data-example]');
      if(ex) ex.classList.toggle('hidden',e.target.value!=='example');
      var ch=card.querySelector('[data-chart]');
      if(ch) ch.classList.toggle('hidden',e.target.value!=='chart');
    }
    if(e.target.matches('[data-card] select[data-f=template]')){
      var pick=e.target.value; e.target.value='';
      var box=e.target.closest('[data-chart]').querySelector('textarea[data-f=chart]');
      var data=document.getElementById('chart-templates');
      if(pick===''||!box||!data) return;
      if(box.value.trim()&&!confirm('Replace this chart with the one you picked?')) return;
      try{ box.value=JSON.parse(data.textContent)[Number(pick)]; }catch(err){}
    }
  });
  function val(el,f){ var x=el.querySelector('[data-f="'+f+'"]'); return x?x.value:''; }
  document.querySelectorAll('form[data-editor]').forEach(function(form){
    form.addEventListener('submit',function(){
      var cards=form.querySelector('[data-json=cards]');
      if(cards){ cards.value=JSON.stringify(Array.prototype.map.call(form.querySelectorAll('[data-list=cards] [data-card]'),function(c){
        var kind=val(c,'kind'); var out={kind:kind,heading:val(c,'heading'),body:val(c,'body')};
        if(kind==='example'){ out.icon=val(c,'icon'); out.tint=val(c,'tint').toUpperCase(); }
        if(kind==='chart'){ out.chart=val(c,'chart'); }
        return out; })); }
      var qs=form.querySelector('[data-json=questions]');
      var list=form.querySelector('[data-list=questions]');
      if(qs&&list&&!list.closest('fieldset[disabled]')){ qs.value=JSON.stringify(Array.prototype.map.call(list.querySelectorAll('[data-question]'),function(q){
        var rows=q.querySelectorAll('[data-option]'); var answer=-1; var options=[];
        rows.forEach(function(r,j){ options.push(val(r,'option')); var radio=r.querySelector('input[type=radio]'); if(radio&&radio.checked) answer=j; });
        return {question:val(q,'question'),options:options,answer:answer,why:val(q,'why')}; })); }
    });
  });
  renumber();
})();
</script>`;
