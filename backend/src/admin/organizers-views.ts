import type { AdminAuditLog, Organizer, OrganizerStatus } from '@prisma/client';
import { paiseToRupees } from '../common/money';
import type {
  HostedTournamentRow,
  OrganizerListRow,
  TournamentFilter,
} from '../tournaments/organizer-admin.service';
import { ORGANIZER_LIMITS } from '../tournaments/organizer-admin.service';
import { ORG_TYPE_LABELS } from '../tournaments/organizer.dto';
import type { LogoView } from '../tournaments/organizer-profile.service';
import {
  SEGMENT_LABELS,
  isSegment,
  type TournamentPhase,
} from '../tournaments/tournament-rules';
import { actionHistory, bulkScript, esc, inr, istIso } from './admin-views';

/// The admin console's Organizers and Hosted tournaments pages (owner,
/// 9 Dec 2026): colleges, clubs and companies apply on the website
/// (stockvirtue.com/organizer); they're approved or turned down here, and
/// every tournament they host can be looked at and called off here.

const INPUT =
  'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500';
const LABEL = 'block text-xs uppercase tracking-wider text-zinc-500 mb-1';
const CARD = 'bg-zinc-900/60 border border-zinc-800 rounded-2xl';
const BTN =
  'inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-bold bg-indigo-500 hover:bg-indigo-400 text-white transition';
const BTN_GOOD =
  'inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-bold bg-emerald-600 hover:bg-emerald-500 text-white transition';
const BTN_QUIET =
  'inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-zinc-800 hover:bg-zinc-700 text-zinc-200 transition';
const BTN_DANGER =
  'inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-bold bg-rose-500/15 hover:bg-rose-500/25 text-rose-300 transition';
const BTN_WARN =
  'inline-flex items-center gap-1 px-4 py-2 rounded-lg text-sm font-bold bg-amber-500/15 hover:bg-amber-500/25 text-amber-200 transition';
/** The list's buttons for the ticked rows. */
const BTN_ROW =
  'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed';
const LINK = 'text-indigo-300 hover:underline';

/** What the last action did, shown at the top. */
export interface Notice {
  tone: 'good' | 'warn' | 'bad';
  text: string;
}

type Tone = 'good' | 'warn' | 'bad' | 'idle' | 'info';

function pill(text: string, tone: Tone): string {
  const cls = {
    good: 'bg-emerald-500/15 text-emerald-300',
    warn: 'bg-amber-500/15 text-amber-300',
    bad: 'bg-rose-500/15 text-rose-300',
    idle: 'bg-zinc-700/30 text-zinc-400',
    info: 'bg-indigo-500/15 text-indigo-300',
  }[tone];
  return `<span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider ${cls}">${esc(text)}</span>`;
}

const STATUS_LABEL: Record<OrganizerStatus, [string, Tone]> = {
  PENDING: ['WAITING FOR REVIEW', 'warn'],
  APPROVED: ['APPROVED', 'good'],
  REJECTED: ['TURNED DOWN', 'idle'],
  SUSPENDED: ['SUSPENDED', 'bad'],
};

function statusPill(s: OrganizerStatus): string {
  const [text, tone] = STATUS_LABEL[s];
  return pill(text, tone);
}

const PHASE_LABEL: Record<TournamentPhase, [string, Tone]> = {
  upcoming: ['UPCOMING', 'info'],
  live: ['LIVE', 'good'],
  ended: ['ENDED', 'idle'],
  cancelled: ['CANCELLED', 'bad'],
};

function phasePill(p: TournamentPhase): string {
  const [text, tone] = PHASE_LABEL[p];
  return pill(text, tone);
}

/** "2026-12-09 14:05" in IST. */
function when(d: Date | string | null | undefined): string {
  if (!d) return '—';
  return istIso(d).replace('T', ' ').slice(0, 16);
}

function orgType(t: string): string {
  return ORG_TYPE_LABELS[t as keyof typeof ORG_TYPE_LABELS] ?? t;
}

function rupees(n: number): string {
  return inr(n).replace(/\.00$/, '');
}

function notices(notice: Notice | null): string {
  if (!notice) return '';
  const cls = {
    good: 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30',
    warn: 'bg-amber-500/10 text-amber-200 border-amber-500/30',
    bad: 'bg-rose-500/15 text-rose-300 border-rose-500/30',
  }[notice.tone];
  return `<div class="text-sm px-4 py-3 rounded-xl border mb-6 ${cls}">${esc(notice.text)}</div>`;
}

/** Tabs that are links (a GET with the filter in the query). */
function tabs(
  base: string,
  items: { key: string; label: string; count?: number }[],
  current: string,
  q: string,
): string {
  return `<div class="flex flex-wrap gap-2 mb-4">${items
    .map((t) => {
      const active = t.key === current;
      const qs = new URLSearchParams({ status: t.key, ...(q ? { q } : {}) });
      const cls = active
        ? 'bg-indigo-500/20 text-indigo-200 border-indigo-500/40'
        : 'bg-zinc-900 text-zinc-400 border-zinc-800 hover:text-zinc-200';
      return `<a href="${base}?${esc(qs.toString())}" class="text-xs font-semibold px-3 py-1.5 rounded-lg border ${cls}">${esc(t.label)}${t.count !== undefined ? ` <span class="opacity-70">${t.count}</span>` : ''}</a>`;
    })
    .join('')}</div>`;
}

function searchBox(base: string, status: string, q: string, hint: string) {
  return `<form method="get" action="${base}" class="flex gap-2 mb-6 max-w-xl">
    <input type="hidden" name="status" value="${esc(status)}" />
    <input name="q" value="${esc(q)}" placeholder="${esc(hint)}" class="${INPUT}" />
    <button class="${BTN_QUIET}" type="submit">Search</button>
  </form>`;
}

/** The pages' script (main.ts stamps the nonce on it): confirm prompts. */
const PAGE_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
})();
</script>`;

// ─── Organizers: the list ─────────────────────────────────────────────

export type OrganizerTab = OrganizerStatus | 'ALL';

export function organizersListBody(o: {
  rows: OrganizerListRow[];
  counts: Record<OrganizerStatus, number>;
  status: OrganizerTab;
  q: string;
  notice: Notice | null;
}): string {
  const all =
    o.counts.PENDING +
    o.counts.APPROVED +
    o.counts.REJECTED +
    o.counts.SUSPENDED;
  const tabRow = tabs(
    '/admin/organizers',
    [
      { key: 'PENDING', label: 'Waiting for review', count: o.counts.PENDING },
      { key: 'APPROVED', label: 'Approved', count: o.counts.APPROVED },
      { key: 'SUSPENDED', label: 'Suspended', count: o.counts.SUSPENDED },
      { key: 'REJECTED', label: 'Turned down', count: o.counts.REJECTED },
      { key: 'ALL', label: 'All', count: all },
    ],
    o.status,
    o.q,
  );
  const rows = o.rows
    .map(({ organizer: g, tournaments, live }) => {
      return `<tr class="border-t border-zinc-800 hover:bg-zinc-900/60">
        <td class="px-4 py-3">
          <a href="/admin/organizers/${esc(g.id)}" class="font-semibold ${LINK}">${esc(g.orgName)}</a>
          <div class="text-xs text-zinc-500">${esc(orgType(g.orgType))}${g.city ? ` · ${esc(g.city)}` : ''}</div>
        </td>
        <td class="px-4 py-3">
          <div>${esc(g.contactName)}${g.contactRole ? `<span class="text-zinc-500">, ${esc(g.contactRole)}</span>` : ''}</div>
          <div class="text-xs text-zinc-500">${esc(g.email)}</div>
        </td>
        <td class="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">${esc(when(g.appliedAt))}</td>
        <td class="px-4 py-3">${statusPill(g.status)}</td>
        <td class="px-4 py-3 text-xs text-zinc-400">${tournaments ? `${live} running · ${tournaments} in all` : '—'}</td>
        <td class="px-4 py-3 text-right"><a href="/admin/organizers/${esc(g.id)}" class="${BTN_QUIET}">${g.status === 'PENDING' ? 'Review' : 'Open'}</a></td>
      </tr>`;
    })
    .join('');
  const empty =
    o.status === 'PENDING' && !o.q
      ? 'No applications are waiting. Organizers apply at stockvirtue.com/organizer.'
      : 'Nothing matches.';
  return `${notices(o.notice)}
  <p class="text-sm text-zinc-400 mb-5 max-w-3xl">Colleges, clubs and companies apply on the website to host trading tournaments. Approving one emails them a link to choose a password for the organizer portal; every sign-in also needs a code we email them.</p>
  ${tabRow}
  ${searchBox('/admin/organizers', o.status, o.q, 'Search by organization, email, contact or city')}
  <div class="${CARD} overflow-hidden">
    <table class="w-full text-sm">
      <thead class="text-left text-xs uppercase tracking-wider text-zinc-500">
        <tr><th class="px-4 py-3">Organization</th><th class="px-4 py-3">Contact</th><th class="px-4 py-3">Applied</th><th class="px-4 py-3">Status</th><th class="px-4 py-3">Tournaments</th><th class="px-4 py-3"></th></tr>
      </thead>
      <tbody>${rows || `<tr><td colspan="6" class="px-4 py-10 text-center text-zinc-500">${esc(empty)}</td></tr>`}</tbody>
    </table>
  </div>`;
}

// ─── Organizers: one ──────────────────────────────────────────────────

function fact(label: string, valueHtml: string): string {
  return `<div><div class="${LABEL}">${esc(label)}</div><div class="text-sm">${valueHtml || '<span class="text-zinc-600">—</span>'}</div></div>`;
}

function limitsFields(o: {
  maxActiveTournaments: number;
  maxParticipants: number;
}): string {
  const a = ORGANIZER_LIMITS.activeTournaments;
  const p = ORGANIZER_LIMITS.participants;
  return `<div class="grid sm:grid-cols-2 gap-4">
    <label class="block"><span class="${LABEL}">Tournaments running at once</span>
      <input type="number" name="maxActiveTournaments" min="${a.min}" max="${a.max}" required value="${esc(o.maxActiveTournaments)}" class="${INPUT}" />
      <span class="text-xs text-zinc-500">${a.min}–${a.max}. Upcoming and live ones count.</span>
    </label>
    <label class="block"><span class="${LABEL}">Participants per tournament, at most</span>
      <input type="number" name="maxParticipants" min="${p.min}" max="${p.max}" required value="${esc(o.maxParticipants)}" class="${INPUT}" />
      <span class="text-xs text-zinc-500">${p.min}–${p.max.toLocaleString('en-IN')}.</span>
    </label>
  </div>`;
}

function reasonField(
  name: string,
  label: string,
  hint: string,
  max: number = ORGANIZER_LIMITS.decisionNote,
): string {
  return `<label class="block"><span class="${LABEL}">${esc(label)}</span>
    <textarea name="${esc(name)}" rows="3" minlength="5" maxlength="${max}" required class="${INPUT}" placeholder="${esc(hint)}"></textarea>
    <span class="text-xs text-zinc-500">They’re emailed this.</span>
  </label>`;
}

function actions(g: Organizer): string {
  const base = `/admin/organizers/${esc(g.id)}`;
  const out: string[] = [];
  if (g.status === 'PENDING' || g.status === 'REJECTED') {
    out.push(`<form method="post" action="${base}/approve" class="${CARD} p-5 space-y-4">
      <div class="font-bold">Approve</div>
      <p class="text-sm text-zinc-400">They’re emailed a link (valid 7 days) to choose a password for stockvirtue.com/organizer. You can change these limits later.</p>
      ${limitsFields(g)}
      <button class="${BTN_GOOD}" type="submit">Approve and email the link</button>
    </form>`);
  }
  if (g.status === 'PENDING') {
    out.push(`<form method="post" action="${base}/reject" class="${CARD} p-5 space-y-4" data-confirm="Turn this application down? They’re emailed the reason.">
      <div class="font-bold">Turn down</div>
      ${reasonField('reason', 'Why', 'e.g. We couldn’t confirm the organization. Please apply with your official email.')}
      <button class="${BTN_DANGER}" type="submit">Turn down</button>
    </form>`);
  }
  if (g.status === 'APPROVED') {
    out.push(`<div class="${CARD} p-5 space-y-3">
      <div class="font-bold">Password link</div>
      <p class="text-sm text-zinc-400">${g.passwordHash ? 'They have a password. A new link lets them choose another (it’s also how “Forgot password” works).' : 'They haven’t chosen a password yet. If the first link expired or got lost, send a new one.'}${g.passwordTokenExpiresAt && g.passwordTokenExpiresAt > new Date() ? ` The current link works until ${esc(when(g.passwordTokenExpiresAt))} IST.` : ''}</p>
      <form method="post" action="${base}/password-link" data-confirm="Email them a new password link? Any earlier link stops working.">
        <button class="${BTN_QUIET}" type="submit">Email a new password link</button>
      </form>
    </div>`);
    out.push(`<form method="post" action="${base}/suspend" class="${CARD} p-5 space-y-4" data-confirm="Suspend this organizer? They're signed out everywhere and can't sign in.">
      <div class="font-bold">Suspend</div>
      <p class="text-sm text-zinc-400">They’re signed out and can’t sign in. Their tournaments keep running for the participants: cancel one from its page if it must stop.</p>
      ${reasonField('reason', 'Why', 'e.g. Participants reported misleading prize claims.')}
      <button class="${BTN_DANGER}" type="submit">Suspend</button>
    </form>`);
  }
  if (g.status === 'SUSPENDED') {
    out.push(`<form method="post" action="${base}/restore" class="${CARD} p-5 space-y-3" data-confirm="Restore their organizer access?">
      <div class="font-bold">Restore access</div>
      <p class="text-sm text-zinc-400">They can sign in again (we email them).</p>
      <button class="${BTN_GOOD}" type="submit">Restore</button>
    </form>`);
  }
  return out.join('');
}

/** Their public page: what's on it, and taking the logo or words off it. */
function websiteCard(
  g: Organizer,
  logo: LogoView | null,
  pageUrl: string | null,
): string {
  if (!pageUrl && !logo && !g.publicAbout) return '';
  const tick = (name: string, label: string) =>
    `<label class="flex items-center gap-2 text-sm"><input type="checkbox" name="${name}" value="1" class="accent-indigo-500 w-4 h-4" /> ${esc(label)}</label>`;
  return `<div class="${CARD} p-5 space-y-4">
      <div class="font-bold">On the website</div>
      <p class="text-sm text-zinc-400">${
        pageUrl
          ? `<a href="${esc(pageUrl)}" target="_blank" rel="noopener noreferrer" class="${LINK}">Their page</a> lists all their tournaments, without join codes.`
          : 'Their page shows only while they’re approved.'
      } The logo is also on their certificates.</p>
      ${
        logo
          ? `<div class="bg-white rounded-xl p-4 flex justify-center"><img src="${esc(logo.url)}" alt="${esc(g.orgName)} logo" class="max-h-20 max-w-full" /></div>`
          : '<p class="text-sm text-zinc-500">No logo: certificates show their name.</p>'
      }
      ${
        g.publicAbout
          ? `<div class="text-sm whitespace-pre-wrap break-words bg-zinc-950 border border-zinc-800 rounded-xl p-3">${esc(g.publicAbout)}</div>`
          : '<p class="text-sm text-zinc-500">They haven’t written anything about themselves there.</p>'
      }
      ${
        logo || g.publicAbout
          ? `<form method="post" action="/admin/organizers/${esc(g.id)}/page" class="space-y-3 border-t border-zinc-800 pt-4" data-confirm="Take this off their page? They're emailed why, and can add another.">
        ${logo ? tick('logo', 'Take the logo off') : ''}
        ${g.publicAbout ? tick('about', 'Take their words off') : ''}
        ${reasonField('reason', 'Why', 'e.g. The logo belongs to another organization.')}
        <button class="${BTN_DANGER}" type="submit">Take off their page</button>
      </form>`
          : ''
      }
    </div>`;
}

export function organizerBody(o: {
  organizer: Organizer;
  tournaments: HostedTournamentRow[];
  logo: LogoView | null;
  pageUrl: string | null;
  notice: Notice | null;
}): string {
  const g = o.organizer;
  const base = `/admin/organizers/${esc(g.id)}`;
  const website = g.website
    ? `<a href="${esc(g.website)}" target="_blank" rel="noopener noreferrer" class="${LINK}">${esc(g.website)}</a>`
    : '';
  const decision =
    g.decisionNote && (g.status === 'REJECTED' || g.status === 'SUSPENDED')
      ? `<div class="text-sm px-4 py-3 rounded-xl border border-zinc-800 bg-zinc-950 mt-4"><span class="text-zinc-500">${g.status === 'REJECTED' ? 'Turned down' : 'Suspended'} because:</span> ${esc(g.decisionNote)}</div>`
      : '';
  const settings =
    g.status === 'APPROVED' || g.status === 'SUSPENDED'
      ? `<form method="post" action="${base}/settings" class="${CARD} p-5 space-y-4">
      <div class="font-bold">Limits and note</div>
      ${limitsFields(g)}
      <label class="block"><span class="${LABEL}">Admin note (only admins see it)</span>
        <textarea name="adminNote" rows="3" maxlength="${ORGANIZER_LIMITS.adminNote}" class="${INPUT}">${esc(g.adminNote ?? '')}</textarea>
      </label>
      <button class="${BTN}" type="submit">Save</button>
    </form>`
      : `<form method="post" action="${base}/settings" class="${CARD} p-5 space-y-4">
      <div class="font-bold">Admin note</div>
      <input type="hidden" name="maxActiveTournaments" value="${esc(g.maxActiveTournaments)}" />
      <input type="hidden" name="maxParticipants" value="${esc(g.maxParticipants)}" />
      <textarea name="adminNote" rows="3" maxlength="${ORGANIZER_LIMITS.adminNote}" class="${INPUT}" placeholder="Only admins see it, e.g. checked with the faculty advisor by phone.">${esc(g.adminNote ?? '')}</textarea>
      <button class="${BTN_QUIET}" type="submit">Save note</button>
    </form>`;
  return `${notices(o.notice)}
  <div class="mb-4"><a href="/admin/organizers" class="text-sm ${LINK}">← All organizers</a></div>
  <div class="grid lg:grid-cols-3 gap-6">
    <div class="lg:col-span-2 space-y-6">
      <div class="${CARD} p-6">
        <div class="flex items-start justify-between gap-4">
          <div>
            <div class="text-2xl font-bold tracking-tight">${esc(g.orgName)}</div>
            <div class="text-sm text-zinc-400">${esc(orgType(g.orgType))}${g.city ? ` · ${esc(g.city)}` : ''}</div>
          </div>
          ${statusPill(g.status)}
        </div>
        ${decision}
        <div class="grid sm:grid-cols-2 gap-5 mt-6">
          ${fact('Contact', `${esc(g.contactName)}${g.contactRole ? `, ${esc(g.contactRole)}` : ''}`)}
          ${fact('Email (sign-in)', `<a href="mailto:${esc(g.email)}" class="${LINK}">${esc(g.email)}</a>`)}
          ${fact('Phone', esc(g.phone ?? ''))}
          ${fact('Website', website)}
          ${fact('Expected participants', g.expectedParticipants ? esc(g.expectedParticipants.toLocaleString('en-IN')) : '')}
          ${fact('Applied', `${esc(when(g.appliedAt))} IST`)}
          ${fact('Decided', g.reviewedAt ? `${esc(when(g.reviewedAt))} IST${g.reviewedBy ? ` by ${esc(g.reviewedBy)}` : ''}` : '')}
          ${fact('Password', g.passwordHash ? 'Chosen' : g.status === 'APPROVED' ? 'Not chosen yet' : '')}
          ${fact('Last sign-in', g.lastLoginAt ? `${esc(when(g.lastLoginAt))} IST` : '')}
          ${fact('Limits', `${esc(g.maxActiveTournaments)} running at once · ${esc(g.maxParticipants.toLocaleString('en-IN'))} participants each`)}
        </div>
        <div class="mt-6">
          <div class="${LABEL}">What they plan to host</div>
          <div class="text-sm whitespace-pre-wrap bg-zinc-950 border border-zinc-800 rounded-xl p-4">${esc(g.about)}</div>
        </div>
      </div>
      <div class="${CARD} overflow-hidden">
        <div class="px-5 py-4 font-bold border-b border-zinc-800">Their tournaments</div>
        ${tournamentsTable(o.tournaments, false)}
      </div>
    </div>
    <div class="space-y-6">
      ${actions(g)}
      ${websiteCard(g, o.logo, o.pageUrl)}
      ${settings}
    </div>
  </div>
  ${PAGE_SCRIPT}`;
}

// ─── Hosted tournaments ───────────────────────────────────────────────

/** `showOrganizer`: every organizer's tournaments, with their names and a
 *  tick box each; otherwise one organizer's own, on their page. */
function tournamentsTable(
  rows: HostedTournamentRow[],
  showOrganizer: boolean,
): string {
  if (!rows.length) {
    return '<div class="px-5 py-8 text-center text-sm text-zinc-500">No tournaments.</div>';
  }
  const body = rows
    .map(
      (t) => `<tr class="border-t border-zinc-800 hover:bg-zinc-900/60">
      ${showOrganizer ? `<td class="px-4 py-3 align-top"><input type="checkbox" name="ids" value="${esc(t.id)}" aria-label="Tick ${esc(t.name)}" class="accent-indigo-500 w-4 h-4" /></td>` : ''}
      <td class="px-4 py-3">
        <a href="/admin/hosted-tournaments/${esc(t.id)}" class="font-semibold ${LINK}">${esc(t.name)}</a>
        <div class="text-xs text-zinc-500 font-mono">${esc(t.code)} · ${t.unpublished ? '<span class="text-amber-300">Unpublished</span>' : t.isPublic ? 'Public' : 'Private'}</div>
      </td>
      ${showOrganizer ? `<td class="px-4 py-3 text-sm"><a href="/admin/organizers/${esc(t.organizer.id)}" class="${LINK}">${esc(t.organizer.orgName)}</a></td>` : ''}
      <td class="px-4 py-3 text-sm whitespace-nowrap">${esc(rupees(paiseToRupees(t.capitalP)))}</td>
      <td class="px-4 py-3 text-xs text-zinc-400 whitespace-nowrap">${esc(when(t.startsAt))}<br />→ ${esc(when(t.endsAt))}</td>
      <td class="px-4 py-3 text-sm">${esc(t.participants)} <span class="text-zinc-500">/ ${esc(t.maxParticipants)}</span></td>
      <td class="px-4 py-3">${phasePill(t.phase)}</td>
    </tr>`,
    )
    .join('');
  return `<table class="w-full text-sm">
    <thead class="text-left text-xs uppercase tracking-wider text-zinc-500">
      <tr>${showOrganizer ? '<th class="px-4 py-3 w-8"><input type="checkbox" data-select-page aria-label="Tick every tournament on this page" class="accent-indigo-500 w-4 h-4" /></th>' : ''}<th class="px-4 py-3">Tournament</th>${showOrganizer ? '<th class="px-4 py-3">Organizer</th>' : ''}<th class="px-4 py-3">Capital</th><th class="px-4 py-3">When (IST)</th><th class="px-4 py-3">In it</th><th class="px-4 py-3">Status</th></tr>
    </thead>
    <tbody>${body}</tbody>
  </table>`;
}

/** The list's buttons: what can change depends on the tab. */
function hostedButtons(filter: TournamentFilter): string {
  const listing =
    filter === 'unpublished'
      ? `<button type="submit" name="do" value="publish" data-needs-ticks data-confirm="Put the {n} ticked tournament(s) back on the app's public list? Their organizers are emailed." class="${BTN_ROW} bg-emerald-500/15 text-emerald-200 border-emerald-500/40 hover:bg-emerald-500/25">↑ Publish ticked again</button>`
      : `<button type="submit" name="do" value="unpublish" data-needs-ticks data-confirm="Take the {n} ticked tournament(s) off the app's public list? They carry on, and their join codes still work. The organizers are emailed." class="${BTN_ROW} bg-amber-500/15 text-amber-200 border-amber-500/40 hover:bg-amber-500/25">↓ Unpublish ticked</button>`;
  return `${listing}
    <button type="submit" name="do" value="delete" data-needs-ticks data-confirm="Delete the {n} ticked tournament(s) for good? Only those nobody joined are deleted, and the organizers are emailed." class="${BTN_ROW} bg-rose-500/20 text-rose-200 border-rose-500/40 hover:bg-rose-500/30">✕ Delete ticked</button>`;
}

export function hostedListBody(o: {
  rows: HostedTournamentRow[];
  counts: Record<TournamentFilter, number>;
  filter: TournamentFilter;
  q: string;
  history: AdminAuditLog[];
  notice: Notice | null;
}): string {
  return `${notices(o.notice)}
  <p class="text-sm text-zinc-400 mb-5 max-w-3xl">Tournaments hosted by approved organizers. Participants trade a separate account funded with the tournament’s capital, and are ranked by return on it. Room tournaments made in the app are on the Rooms page.</p>
  ${tabs(
    '/admin/hosted-tournaments',
    [
      { key: 'live', label: 'Live', count: o.counts.live },
      { key: 'upcoming', label: 'Upcoming', count: o.counts.upcoming },
      { key: 'ended', label: 'Ended', count: o.counts.ended },
      { key: 'cancelled', label: 'Cancelled', count: o.counts.cancelled },
      { key: 'empty', label: 'Nobody joined', count: o.counts.empty },
      { key: 'unpublished', label: 'Unpublished', count: o.counts.unpublished },
      { key: 'all', label: 'All', count: o.counts.all },
    ],
    o.filter,
    o.q,
  )}
  ${searchBox('/admin/hosted-tournaments', o.filter, o.q, 'Search by name, join code or organizer')}
  <form method="post" action="/admin/hosted-tournaments/bulk" id="hosted-bulk">
    <input type="hidden" name="status" value="${esc(o.filter)}" />
    <input type="hidden" name="q" value="${esc(o.q)}" />
    ${
      o.rows.length
        ? `<div class="flex flex-wrap items-center gap-2 mb-3">
      <span data-ticked class="text-xs text-zinc-400 mr-2">None ticked</span>
      ${hostedButtons(o.filter)}
      <input type="text" name="reason" maxlength="${ORGANIZER_LIMITS.listingNote}" placeholder="Why (optional, the organizers are told)" class="flex-1 min-w-[14rem] bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:border-indigo-500" />
    </div>`
        : ''
    }
    <div class="${CARD} overflow-hidden">${tournamentsTable(o.rows, true)}</div>
  </form>
  ${bulkScript('hosted-bulk')}
  ${actionHistory(o.history, {
    title: 'Recent actions on tournaments',
    empty: 'Nothing has been unpublished, deleted or cancelled yet.',
  })}`;
}

/** What OrganizerTournamentsService.adminDetail returns. */
export interface HostedDetail {
  organizer: {
    id: string;
    orgName: string;
    email: string;
    status: OrganizerStatus;
  };
  tournament: {
    id: string;
    code: string;
    name: string;
    description: string | null;
    rules: string;
    prizes: string | null;
    isPublic: boolean;
    unpublishedAt: string | null;
    unpublishedReason: string | null;
    capital: number;
    startsAt: string;
    endsAt: string;
    joinUntil: string;
    maxParticipants: number;
    segments: string[];
    minTrades: number;
    joinQuestion: string | null;
    showStandings: boolean;
    webUrl: string | null;
    phase: TournamentPhase;
    cancelReason: string | null;
    cancelledAt: string | null;
    finalizedAt: string | null;
    createdAt: string;
  };
  counts: { active: number; left: number; removed: number };
  standings: {
    frozen: boolean;
    valuedAt: string | null;
    rows: {
      entryId: string;
      rank: number | null;
      name: string;
      answer: string | null;
      status: string;
      accountClosed: boolean;
      removedReason: string | null;
      equity: number;
      returnPct: number;
      trades: number;
      qualified: boolean;
    }[];
  };
}

function signedPct(n: number): string {
  const cls =
    n > 0 ? 'text-emerald-300' : n < 0 ? 'text-rose-300' : 'text-zinc-300';
  return `<span class="${cls}">${n > 0 ? '+' : ''}${esc(n.toFixed(2))}%</span>`;
}

export function hostedBody(o: {
  detail: HostedDetail;
  history: AdminAuditLog[];
  notice: Notice | null;
}): string {
  const { organizer: g, tournament: t, standings, counts } = o.detail;
  const base = `/admin/hosted-tournaments/${esc(t.id)}`;
  const segments = t.segments
    .filter(isSegment)
    .map((s) => SEGMENT_LABELS[s])
    .join(', ');
  const cancel =
    t.phase === 'upcoming' || t.phase === 'live'
      ? `<form method="post" action="${base}/cancel" class="${CARD} p-5 space-y-4" data-confirm="Cancel this tournament? Trading in it stops, and everyone in it and its organizer are told. This can't be undone.">
      <div class="font-bold">Cancel the tournament</div>
      <p class="text-sm text-zinc-400">Trading stops at once and pending orders are cancelled. Participants (in the app) and the organizer (by email) are told the reason.</p>
      ${reasonField('reason', 'Why', 'e.g. It breaks the organizer terms: entry fees were being collected.')}
      <button class="${BTN_DANGER}" type="submit">Cancel the tournament</button>
    </form>`
      : '';
  const max = ORGANIZER_LIMITS.listingNote;
  const listing = t.unpublishedAt
    ? `<form method="post" action="${base}/publish" class="${CARD} p-5 space-y-3" data-confirm="Put this tournament back on the app's public list? The organizer is emailed.">
      <div class="font-bold">Publish again</div>
      <p class="text-sm text-zinc-400">The organizer’s own choice applies again: ${t.isPublic ? 'anyone can find it on the app’s public list.' : 'they’ve made it private, so it stays off the public list.'}</p>
      <button class="${BTN_GOOD}" type="submit">↑ Publish again</button>
    </form>`
    : t.isPublic && t.phase !== 'cancelled'
      ? `<form method="post" action="${base}/unpublish" class="${CARD} p-5 space-y-4" data-confirm="Take this tournament off the app's public list? The organizer is emailed why.">
      <div class="font-bold">Unpublish</div>
      <p class="text-sm text-zinc-400">It leaves the app’s public list and the website, and carries on for the people in it. Others can still join with its code. The organizer can’t list it again; you can.</p>
      ${reasonField('reason', 'Why', 'e.g. The prizes need checking before it’s shown to everyone.', max)}
      <button class="${BTN_WARN}" type="submit">↓ Unpublish</button>
    </form>`
      : '';
  const joined = counts.active + counts.left + counts.removed;
  const inIt =
    counts.active === 1 ? '1 person has' : `${counts.active} people have`;
  const remove =
    t.phase === 'upcoming' || joined === 0
      ? `<form method="post" action="${base}/delete" class="${CARD} p-5 space-y-4" data-confirm="Delete this tournament for good?${counts.active ? ` ${inIt} joined, and they're told why.` : ''} The organizer is emailed why. This can't be undone.">
      <div class="font-bold">Delete</div>
      <p class="text-sm text-zinc-400">${joined ? 'It hasn’t started, so nothing has been traded: it goes with everyone’s place in it.' : 'Nobody has joined it.'} This can’t be undone.</p>
      ${reasonField('reason', 'Why', 'e.g. A test entry: nobody was ever meant to join.', max)}
      <button class="${BTN_DANGER}" type="submit">✕ Delete the tournament</button>
    </form>`
      : '';
  const unpublished = t.unpublishedAt
    ? `<div class="text-sm px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 mt-4">Taken off the public list on ${esc(when(t.unpublishedAt))} IST${t.unpublishedReason ? `: ${esc(t.unpublishedReason)}` : '.'}</div>`
    : '';
  const cancelled =
    t.phase === 'cancelled'
      ? `<div class="text-sm px-4 py-3 rounded-xl border border-rose-500/30 bg-rose-500/10 text-rose-200 mt-4">Cancelled ${esc(when(t.cancelledAt))} IST: ${esc(t.cancelReason ?? '')}</div>`
      : '';
  const rows = standings.rows
    .map((r) => {
      const status = r.accountClosed
        ? pill('ACCOUNT CLOSED', 'idle')
        : r.status === 'ACTIVE'
          ? r.qualified
            ? ''
            : pill('TOO FEW TRADES', 'warn')
          : r.status === 'LEFT'
            ? pill('LEFT', 'idle')
            : `${pill('REMOVED', 'bad')}${r.removedReason ? `<div class="text-xs text-zinc-500 mt-1">${esc(r.removedReason)}</div>` : ''}`;
      return `<tr class="border-t border-zinc-800">
        <td class="px-4 py-2 font-bold">${r.rank ?? '—'}</td>
        <td class="px-4 py-2">${esc(r.name)}${r.answer ? `<div class="text-xs text-zinc-500">${esc(r.answer)}</div>` : ''}</td>
        <td class="px-4 py-2 text-right">${signedPct(r.returnPct)}</td>
        <td class="px-4 py-2 text-right whitespace-nowrap">${esc(inr(r.equity))}</td>
        <td class="px-4 py-2 text-right">${esc(r.trades)}</td>
        <td class="px-4 py-2">${status}</td>
      </tr>`;
    })
    .join('');
  const valued = standings.frozen
    ? `Final, stored ${esc(when(standings.valuedAt))} IST.`
    : standings.valuedAt
      ? `Valued at ${esc(when(standings.valuedAt))} IST (live prices).`
      : 'Everyone holds the starting capital until it starts.';
  return `${notices(o.notice)}
  <div class="mb-4"><a href="/admin/hosted-tournaments" class="text-sm ${LINK}">← All hosted tournaments</a></div>
  <div class="grid lg:grid-cols-3 gap-6">
    <div class="lg:col-span-2 space-y-6">
      <div class="${CARD} p-6">
        <div class="flex items-start justify-between gap-4">
          <div>
            <div class="text-2xl font-bold tracking-tight">${esc(t.name)}</div>
            <div class="text-sm text-zinc-400">by <a href="/admin/organizers/${esc(g.id)}" class="${LINK}">${esc(g.orgName)}</a> ${g.status !== 'APPROVED' ? statusPill(g.status) : ''}</div>
          </div>
          ${phasePill(t.phase)}
        </div>
        ${cancelled}${unpublished}
        <div class="grid sm:grid-cols-3 gap-5 mt-6">
          ${fact('Join code', `<span class="font-mono">${esc(t.code)}</span>`)}
          ${fact('Listed', t.unpublishedAt ? 'Unpublished (code only)' : t.isPublic ? 'Public (anyone can join)' : 'Private (code only)')}
          ${fact('Capital each', esc(rupees(t.capital)))}
          ${fact('Starts', `${esc(when(t.startsAt))} IST`)}
          ${fact('Ends', `${esc(when(t.endsAt))} IST`)}
          ${fact('Joining closes', `${esc(when(t.joinUntil))} IST`)}
          ${fact('In it', `${esc(counts.active)} of ${esc(t.maxParticipants)}${counts.left || counts.removed ? ` <span class="text-zinc-500">(${esc(counts.left)} left, ${esc(counts.removed)} removed)</span>` : ''}`)}
          ${fact('Can trade', esc(segments))}
          ${fact('Trades to be ranked', esc(t.minTrades || 'None'))}
          ${fact('Joining question', esc(t.joinQuestion ?? ''))}
          ${fact('On the website', `${t.webUrl ? `<a href="${esc(t.webUrl)}" target="_blank" rel="noopener noreferrer" class="${LINK}">Its page</a>` : 'Hidden'}, standings ${t.showStandings ? 'shown' : 'not shown'}`)}
          ${fact('Created', `${esc(when(t.createdAt))} IST`)}
        </div>
        ${t.description ? `<div class="mt-6"><div class="${LABEL}">About</div><div class="text-sm whitespace-pre-wrap">${esc(t.description)}</div></div>` : ''}
        <div class="mt-6"><div class="${LABEL}">Rules</div><div class="text-sm whitespace-pre-wrap bg-zinc-950 border border-zinc-800 rounded-xl p-4">${esc(t.rules)}</div></div>
        ${t.prizes ? `<div class="mt-6"><div class="${LABEL}">Prizes (the organizer’s)</div><div class="text-sm whitespace-pre-wrap">${esc(t.prizes)}</div></div>` : ''}
      </div>
      <div class="${CARD} overflow-hidden">
        <div class="px-5 py-4 border-b border-zinc-800 flex items-baseline justify-between gap-4">
          <div class="font-bold">Standings</div>
          <div class="text-xs text-zinc-500">${valued} Ranked by return on the starting capital.</div>
        </div>
        <table class="w-full text-sm">
          <thead class="text-left text-xs uppercase tracking-wider text-zinc-500">
            <tr><th class="px-4 py-3">#</th><th class="px-4 py-3">Participant</th><th class="px-4 py-3 text-right">Return</th><th class="px-4 py-3 text-right">Equity</th><th class="px-4 py-3 text-right">Trades</th><th class="px-4 py-3"></th></tr>
          </thead>
          <tbody>${rows || '<tr><td colspan="6" class="px-4 py-8 text-center text-zinc-500">No one has joined yet.</td></tr>'}</tbody>
        </table>
      </div>
    </div>
    <div class="space-y-6">
      ${listing}
      ${cancel}
      ${remove}
      <div class="${CARD} p-5 text-sm text-zinc-400 space-y-2">
        <div class="font-bold text-zinc-200">Organizer</div>
        <div>${esc(g.orgName)}</div>
        <div><a href="mailto:${esc(g.email)}" class="${LINK}">${esc(g.email)}</a></div>
      </div>
    </div>
  </div>
  ${actionHistory(o.history, {
    title: 'What admins did to this tournament',
    empty: 'Nothing yet.',
  })}
  ${PAGE_SCRIPT}`;
}
