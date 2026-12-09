import {
  ANNOUNCEMENT_LIMITS,
  ANNOUNCEMENT_TONES,
  APP_SCREENS,
  type Announcement,
  type AnnouncementInput,
  type AnnouncementProblem,
  type AnnouncementStatus,
  type AnnouncementsDoc,
  announcementStatus,
} from '../announcements/announcements.config';
import { istLocalValue } from '../learn/academy-forms';
import { esc, istIso } from './admin-views';

/// The admin console's Announcements pages (owner, 9 Dec 2026): public
/// notices in the app's Home banner, under the market indices.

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

/** The app's colour for each tone (its dark theme), for the preview. */
const TONE_COLOURS: Record<string, string> = {
  info: '#60a5fa',
  success: '#34d399',
  warning: '#fbbf24',
  promo: '#f5c451',
};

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

function statusPill(status: AnnouncementStatus): string {
  switch (status) {
    case 'draft':
      return pill('DRAFT', 'idle');
    case 'scheduled':
      return pill('SCHEDULED', 'warn');
    case 'live':
      return pill('LIVE', 'good');
    case 'ended':
      return pill('ENDED', 'idle');
  }
}

function when(iso: string): string {
  return `${istIso(iso).replace('T', ' ').slice(0, 16)}`;
}

function notices(
  notice: Notice | null,
  problems: AnnouncementProblem[],
): string {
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
  opts: {
    confirm?: string;
    fields?: Record<string, string>;
    title?: string;
  } = {},
): string {
  const fields = Object.entries(opts.fields ?? {})
    .map(
      ([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}" />`,
    )
    .join('');
  const confirm = opts.confirm ? ` data-confirm="${esc(opts.confirm)}"` : '';
  const title = opts.title ? ` title="${esc(opts.title)}"` : '';
  return `<form method="post" action="${esc(action)}" class="inline"${confirm}>${fields}<button type="submit" class="${cls}"${title}>${label}</button></form>`;
}

function buttonSummary(a: Announcement): string {
  const b = a.button;
  if (!b) return '<span class="text-zinc-600">No button</span>';
  const where =
    'url' in b
      ? esc(b.url)
      : esc(APP_SCREENS.find((s) => s.id === b.screen)?.label ?? b.screen);
  return `“${esc(b.label)}” → ${where}`;
}

const CONFIRM_SCRIPT = `<script>
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
</script>`;

export function announcementsListBody(o: {
  doc: AnnouncementsDoc;
  now: Date;
  notice: Notice | null;
}): string {
  const items = o.doc.items;
  const live = items.filter(
    (a) => announcementStatus(a, o.now) === 'live',
  ).length;
  const rows = items
    .map((a, i) => {
      const status = announcementStatus(a, o.now);
      const colour = TONE_COLOURS[a.tone] ?? TONE_COLOURS.info;
      const shows =
        a.startsAt || a.endsAt
          ? `${a.startsAt ? `from ${when(a.startsAt)}` : 'from now'}<br />${a.endsAt ? `until ${when(a.endsAt)}` : 'no end'}`
          : 'Always (while published)';
      const up =
        i > 0
          ? postButton(`/admin/announcements/${a.id}/move`, '↑', BTN_QUIET, {
              fields: { direction: 'up' },
              title: 'Move up',
            })
          : '';
      const down =
        i < items.length - 1
          ? postButton(`/admin/announcements/${a.id}/move`, '↓', BTN_QUIET, {
              fields: { direction: 'down' },
              title: 'Move down',
            })
          : '';
      return `<tr class="border-b border-zinc-800 last:border-0 align-top">
        <td class="py-3 pr-3 whitespace-nowrap"><div class="flex gap-1">${up}${down}</div></td>
        <td class="py-3 pr-4">
          <div class="flex items-start gap-2">
            <span class="mt-1.5 inline-block w-2 h-2 rounded-full shrink-0" style="background:${colour}"></span>
            <div>
              <a href="/admin/announcements/${a.id}" class="font-medium hover:text-indigo-300">${esc(a.title)}</a>
              ${a.body ? `<div class="text-xs text-zinc-400 mt-0.5 line-clamp-2">${esc(a.body)}</div>` : ''}
              <div class="text-[11px] text-zinc-500 mt-1">${buttonSummary(a)} · ${a.dismissible ? 'can be dismissed' : 'can’t be dismissed'} · v${a.version}</div>
            </div>
          </div>
        </td>
        <td class="py-3 pr-4">${statusPill(status)}</td>
        <td class="py-3 pr-4 text-xs text-zinc-400 whitespace-nowrap">${shows}</td>
        <td class="py-3 text-right whitespace-nowrap">
          <a href="/admin/announcements/${a.id}" class="${BTN_QUIET}">Edit</a>
          ${postButton(
            `/admin/announcements/${a.id}/published`,
            a.published ? 'Unpublish' : 'Publish',
            BTN_QUIET,
            { fields: { published: a.published ? 'false' : 'true' } },
          )}
          ${postButton(
            `/admin/announcements/${a.id}/delete`,
            'Delete',
            BTN_DANGER,
            {
              confirm: `Delete “${a.title}”? The app stops showing it within a minute.`,
            },
          )}
        </td>
      </tr>`;
    })
    .join('');
  return `${notices(o.notice, [])}
  <div class="flex flex-wrap items-start gap-3 mb-6">
    <div class="text-sm text-zinc-400 flex-1 max-w-3xl">Public announcements show to everyone in the app, as banners on Home under the market indices. The app shows up to ${ANNOUNCEMENT_LIMITS.shown} live ones at a time, top first, and picks up changes within a minute or two (when someone opens the app or pulls Home down to refresh). A person who closes one doesn’t see it again on that phone, unless you edit it and tick “Show it again”.</div>
    <a href="/admin/announcements/new" class="${BTN}">+ New announcement</a>
  </div>
  <section class="${CARD} p-5 mb-6">
    <form method="post" action="/admin/announcements/settings" class="flex flex-wrap items-center gap-4">
      <label class="flex items-center gap-3 cursor-pointer flex-1 min-w-[18rem]">
        <input type="checkbox" name="showBonusQuiz" ${o.doc.showBonusQuiz ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" />
        <span class="text-sm">Show the current bonus quiz in the banner <span class="text-zinc-500">(under the announcements: the live quiz with its countdown and the person’s standing, else the next one, else the last one’s results for two days. People can close it; it comes back when the quiz moves on, for example when it opens or its results are out.)</span></span>
      </label>
      <button type="submit" class="${BTN_QUIET}">Save</button>
    </form>
  </section>
  <section class="${CARD} p-5 overflow-x-auto">
    <div class="text-xs text-zinc-500 mb-3">${items.length} ${items.length === 1 ? 'announcement' : 'announcements'} · ${live} live${live > ANNOUNCEMENT_LIMITS.shown ? ` (only the top ${ANNOUNCEMENT_LIMITS.shown} show)` : ''}</div>
    ${
      rows
        ? `<table class="w-full text-sm"><thead><tr class="text-left text-[11px] uppercase tracking-wider text-zinc-500">
            <th class="pb-2 pr-3">Order</th><th class="pb-2 pr-4">Announcement</th><th class="pb-2 pr-4">Status</th><th class="pb-2 pr-4">Shows (IST)</th><th></th>
          </tr></thead><tbody>${rows}</tbody></table>`
        : '<div class="text-sm text-zinc-400">No announcements yet.</div>'
    }
  </section>
  ${CONFIRM_SCRIPT}`;
}

/** What the form shows: the input, plus raw text that didn't parse. */
export interface AnnouncementFormValues {
  input: AnnouncementInput;
  /** As typed, when the form comes back with problems. */
  typed?: {
    buttonLabel?: string;
    buttonTarget?: string;
    buttonUrl?: string;
    startsAt?: string;
    endsAt?: string;
    showAgain?: boolean;
  };
}

export function announcementFormBody(o: {
  /** Null: a new one. */
  saved: Announcement | null;
  values: AnnouncementFormValues;
  /** The saved updatedAt the form was drawn from (the stale check). */
  seen: string | null;
  now: Date;
  problems: AnnouncementProblem[];
  notice: Notice | null;
}): string {
  const i = o.values.input;
  const t = o.values.typed ?? {};
  const b = i.button;
  const target = t.buttonTarget ?? (b ? ('url' in b ? 'url' : b.screen) : '');
  const label = t.buttonLabel ?? b?.label ?? '';
  const url = t.buttonUrl ?? (b && 'url' in b ? b.url : '');
  const starts = t.startsAt ?? (i.startsAt ? istLocalValue(i.startsAt) : '');
  const ends = t.endsAt ?? (i.endsAt ? istLocalValue(i.endsAt) : '');
  const action = o.saved
    ? `/admin/announcements/${o.saved.id}`
    : '/admin/announcements';
  const tones = ANNOUNCEMENT_TONES.map(
    (x) =>
      `<option value="${x.id}" ${x.id === i.tone ? 'selected' : ''}>${esc(x.label)}</option>`,
  ).join('');
  const targets = [
    `<option value="" ${target === '' ? 'selected' : ''}>No button</option>`,
    `<option value="url" ${target === 'url' ? 'selected' : ''}>A web page (https link)</option>`,
    `<optgroup label="A screen in the app">`,
    ...APP_SCREENS.map(
      (s) =>
        `<option value="${s.id}" ${target === s.id ? 'selected' : ''}>${esc(s.label)}</option>`,
    ),
    `</optgroup>`,
  ].join('');
  const status = o.saved ? announcementStatus(o.saved, o.now) : null;
  const L = ANNOUNCEMENT_LIMITS;
  return `${notices(o.notice, o.problems)}
  <div class="grid lg:grid-cols-[minmax(0,1fr)_22rem] gap-8 items-start max-w-6xl">
  <form method="post" action="${esc(action)}" class="space-y-6" data-announcement-form>
    ${o.seen ? `<input type="hidden" name="seen" value="${esc(o.seen)}" />` : ''}
    <section class="${CARD} p-6 space-y-5">
      ${status ? `<div class="flex items-center gap-2">${statusPill(status)}<span class="text-xs text-zinc-500">version ${o.saved!.version}</span></div>` : ''}
      <div>
        <label class="${LABEL}">Title</label>
        <input name="title" value="${esc(i.title)}" required maxlength="${L.title}" class="${INPUT}" placeholder="e.g. Markets closed on Christmas" data-preview="title" />
      </div>
      <div>
        <label class="${LABEL}">Message (optional, up to ${L.body} characters)</label>
        <textarea name="body" rows="3" maxlength="${L.body}" class="${INPUT}" data-preview="body" placeholder="One or two short sentences.">${esc(i.body)}</textarea>
      </div>
      <div class="grid sm:grid-cols-2 gap-5">
        <div>
          <label class="${LABEL}">Look</label>
          <select name="tone" class="${INPUT}" data-preview="tone">${tones}</select>
        </div>
        <div class="flex items-end">
          <label class="flex items-center gap-3 cursor-pointer">
            <input type="checkbox" name="dismissible" ${i.dismissible ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" data-preview="dismissible" />
            <span class="text-sm">People can close it <span class="text-zinc-500">(untick only for what everyone must see)</span></span>
          </label>
        </div>
      </div>
    </section>
    <section class="${CARD} p-6 space-y-5">
      <h2 class="font-bold">Button (optional)</h2>
      <div class="grid sm:grid-cols-2 gap-5">
        <div>
          <label class="${LABEL}">Button text (up to ${L.buttonLabel} characters)</label>
          <input name="buttonLabel" value="${esc(label)}" maxlength="${L.buttonLabel}" class="${INPUT}" placeholder="e.g. Read more" data-preview="buttonLabel" />
        </div>
        <div>
          <label class="${LABEL}">It opens</label>
          <select name="buttonTarget" class="${INPUT}" data-button-target>${targets}</select>
        </div>
      </div>
      <div data-url-row ${target === 'url' ? '' : 'hidden'}>
        <label class="${LABEL}">Web page</label>
        <input name="buttonUrl" value="${esc(url)}" maxlength="${L.url}" class="${INPUT}" placeholder="https://stockvirtue.com/…" />
        <div class="text-[11px] text-zinc-500 mt-1">Opens in the app’s browser. https links only.</div>
      </div>
    </section>
    <section class="${CARD} p-6 space-y-5">
      <h2 class="font-bold">When</h2>
      <div class="grid sm:grid-cols-2 gap-5">
        <div>
          <label class="${LABEL}">Shows from (India time)</label>
          <input type="datetime-local" name="startsAt" value="${esc(starts)}" class="${INPUT}" />
          <div class="text-[11px] text-zinc-500 mt-1">Empty: as soon as it’s published.</div>
        </div>
        <div>
          <label class="${LABEL}">Shows until (India time)</label>
          <input type="datetime-local" name="endsAt" value="${esc(ends)}" class="${INPUT}" />
          <div class="text-[11px] text-zinc-500 mt-1">Empty: until you unpublish or delete it.</div>
        </div>
      </div>
      <label class="flex items-center gap-3 cursor-pointer">
        <input type="checkbox" name="published" ${i.published ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" />
        <span class="text-sm">Published <span class="text-zinc-500">(unticked: a draft nobody sees)</span></span>
      </label>
      ${
        o.saved
          ? `<label class="flex items-center gap-3 cursor-pointer">
        <input type="checkbox" name="showAgain" ${t.showAgain ? 'checked' : ''} class="accent-indigo-500 w-4 h-4" />
        <span class="text-sm">Show it again to people who closed it <span class="text-zinc-500">(for a real change, not a typo fix)</span></span>
      </label>`
          : ''
      }
    </section>
    <div class="flex gap-3">
      <button type="submit" class="${BTN}">${o.saved ? 'Save' : 'Create'}</button>
      <a href="/admin/announcements" class="${BTN_QUIET} py-2">Back</a>
    </div>
  </form>
  <aside class="lg:sticky lg:top-24 space-y-3">
    <div class="text-xs uppercase tracking-wider text-zinc-500">How it looks in the app</div>
    ${preview(i, label)}
    <div class="text-[11px] text-zinc-500">On Home, under the market indices. The app’s own fonts and colours differ a little.</div>
    ${
      o.saved
        ? `<div class="pt-4">${postButton(
            `/admin/announcements/${o.saved.id}/delete`,
            'Delete announcement',
            BTN_DANGER,
            {
              confirm:
                'Delete this announcement? The app stops showing it within a minute.',
            },
          )}</div>`
        : ''
    }
  </aside>
  </div>
  ${FORM_SCRIPT}
  ${CONFIRM_SCRIPT}`;
}

/** A rough picture of the app's banner, kept current by FORM_SCRIPT. */
function preview(i: AnnouncementInput, label: string): string {
  const colour = TONE_COLOURS[i.tone] ?? TONE_COLOURS.info;
  return `<div data-preview-card class="rounded-2xl border p-4 bg-zinc-900" style="border-color:${colour}59;background:linear-gradient(135deg,${colour}24,rgba(39,39,42,.5))">
    <div class="flex items-start gap-3">
      <div data-preview-icon class="w-9 h-9 rounded-xl flex items-center justify-center shrink-0 text-lg" style="background:${colour}2e;color:${colour}">📣</div>
      <div class="flex-1 min-w-0">
        <div data-preview-overline class="text-[10px] font-extrabold tracking-wider" style="color:${colour}">ANNOUNCEMENT</div>
        <div data-preview-title class="font-extrabold text-[14px] leading-snug text-zinc-100">${esc(i.title) || '<span class="text-zinc-600">Title</span>'}</div>
        <div data-preview-body class="text-[12.5px] text-zinc-300 mt-1 whitespace-pre-line" ${i.body ? '' : 'hidden'}>${esc(i.body)}</div>
        <div data-preview-button class="mt-2 inline-flex items-center gap-1 text-[12.5px] font-bold" style="color:${colour}" ${label ? '' : 'hidden'}>${esc(label)} →</div>
      </div>
      <div data-preview-close class="text-zinc-500 text-sm leading-none" ${i.dismissible ? '' : 'hidden'}>✕</div>
    </div>
  </div>`;
}

const FORM_SCRIPT = `<script>
(function(){
  var form=document.querySelector('[data-announcement-form]'); if(!form) return;
  var colours=${JSON.stringify(TONE_COLOURS)};
  var card=document.querySelector('[data-preview-card]');
  function q(s){ return document.querySelector(s); }
  function field(n){ return form.querySelector('[name="'+n+'"]'); }
  function update(){
    var c=colours[field('tone').value]||colours.info;
    card.style.borderColor=c+'59';
    card.style.background='linear-gradient(135deg,'+c+'24,rgba(39,39,42,.5))';
    var icon=q('[data-preview-icon]'); icon.style.background=c+'2e'; icon.style.color=c;
    q('[data-preview-overline]').style.color=c;
    var title=field('title').value.trim();
    q('[data-preview-title]').textContent=title||'Title';
    var body=field('body').value.trim(); var b=q('[data-preview-body]');
    b.textContent=body; b.hidden=!body;
    var label=field('buttonLabel').value.trim(); var btn=q('[data-preview-button]');
    btn.textContent=label+' →'; btn.hidden=!label||!field('buttonTarget').value; btn.style.color=c;
    q('[data-preview-close]').hidden=!field('dismissible').checked;
    var urlRow=q('[data-url-row]'); urlRow.hidden=field('buttonTarget').value!=='url';
  }
  form.addEventListener('input',update); form.addEventListener('change',update); update();
})();
</script>`;
