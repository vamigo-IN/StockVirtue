import type { AdminAuditLog } from '@prisma/client';
import { MAX_CHOSEN } from './admin-users.service';
import type { AdminRoomsService, RoomRow } from './admin-rooms.service';
import {
  actionHistory,
  bulkScript,
  esc,
  inr,
  istIso,
  renderPager,
  type Tone,
  pill,
} from './admin-views';
import {
  ABANDONED_DAYS,
  type RoomFilter,
  roomsQuery,
  type RoomTab,
} from './room-filters';

/// The admin console's Rooms page (owner, 17 Dec 2026): every trading room
/// and room tournament people made in the app, to look at, take off the
/// public list or delete. Tournaments by organizers have their own page
/// (organizers-views.ts).

const INPUT =
  'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500';
const LABEL = 'block text-xs uppercase tracking-wider text-zinc-500 mb-1';
const CARD = 'bg-zinc-900/60 border border-zinc-800 rounded-2xl';
const LINK = 'text-indigo-300 hover:underline';
const BTN =
  'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed';
const BTN_DANGER = `${BTN} bg-rose-500/20 text-rose-200 border-rose-500/40 hover:bg-rose-500/30`;
const BTN_WARN = `${BTN} bg-amber-500/15 text-amber-200 border-amber-500/40 hover:bg-amber-500/25`;
const BTN_GOOD = `${BTN} bg-emerald-500/15 text-emerald-200 border-emerald-500/40 hover:bg-emerald-500/25`;
const BTN_QUIET = `${BTN} bg-zinc-900 text-rose-200 border-zinc-700 hover:bg-zinc-800`;

/** The longest reason the admin can type (the host is told it). */
export const ROOM_REASON_MAX = 300;

const TABS: ReadonlyArray<{ key: RoomTab; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'empty', label: 'Nobody joined' },
  { key: 'public', label: 'On the public list' },
  { key: 'private', label: 'Private' },
  { key: 'upcoming', label: 'Upcoming tournaments' },
  { key: 'live', label: 'Live tournaments' },
  { key: 'ended', label: 'Ended tournaments' },
  { key: 'unpublished', label: 'Unpublished' },
];

const HELP: Record<RoomTab, string> = {
  all: 'Every trading room and tournament people made in the app. Tournaments by organizers are on the Hosted tournaments page.',
  empty: `Only the host is in these. “Delete all” removes the ones over ${ABANDONED_DAYS} days old, and leaves tournaments that haven’t started: people can still join those.`,
  public:
    'What people see under Public rooms in the app: anyone can join these without a code.',
  private: 'Their hosts made these private: people need the code to join.',
  upcoming: 'People can join these until they start.',
  live: 'Joining is closed. The ranking is final when they end.',
  ended: 'Already off the public list. Their members can still see the result.',
  unpublished:
    'Taken off the public list here. They work like private rooms: the code still lets people in.',
};

/** What an action did, shown at the top of the page. */
export interface RoomsNotice {
  ok: boolean;
  message: string;
}

function noticeBox(n: RoomsNotice | null): string {
  if (!n) return '';
  return `<div class="mb-4 text-sm px-4 py-3 rounded-xl ${
    n.ok
      ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
      : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
  }">${esc(n.message)}</div>`;
}

/** "2026-12-09 14:05" in IST. */
function when(iso: string): string {
  return istIso(iso).slice(0, 16).replace('T', ' ');
}

/** "today", "yesterday", "23 days ago", by the date in IST. */
function ago(iso: string, now = Date.now()): string {
  const day = (at: string | number) => Date.parse(istIso(at).slice(0, 10));
  const days = Math.round((day(now) - day(iso)) / 86_400_000);
  if (days < 1) return 'today';
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

const PHASE: Record<RoomRow['phase'], [string, Tone] | null> = {
  open: null,
  upcoming: ['TOURNAMENT · UPCOMING', 'warn'],
  live: ['TOURNAMENT · LIVE', 'good'],
  ended: ['TOURNAMENT · ENDED', 'idle'],
};

function pills(r: {
  isPublic: boolean;
  unpublished: boolean;
  phase: RoomRow['phase'];
}): string {
  const visibility = r.unpublished
    ? pill('UNPUBLISHED', 'bad')
    : r.isPublic
      ? pill('PUBLIC', 'good')
      : pill('PRIVATE', 'idle');
  const phase = PHASE[r.phase];
  return `${visibility}${phase ? ` ${pill(...phase)}` : ''}`;
}

function userLink(id: string, name: string): string {
  return `<a href="/admin/users/${esc(id)}" class="${LINK}">${esc(name)}</a>`;
}

// ─── The list ─────────────────────────────────────────────────────────

type RoomsList = Awaited<ReturnType<AdminRoomsService['list']>>;

export function roomsListBody(o: {
  list: RoomsList;
  history: AdminAuditLog[];
  notice: RoomsNotice | null;
}): string {
  const { list } = o;
  const filter: RoomFilter = { tab: list.tab, q: list.q };
  const href = (extra: Partial<RoomFilter>, page = 1) => {
    const qs = roomsQuery({ ...filter, ...extra }, page > 1 ? { page } : {});
    return esc(`/admin/rooms${qs ? `?${qs}` : ''}`);
  };

  const tabs = TABS.map((t) => {
    const active = t.key === list.tab;
    return `<a href="${href({ tab: t.key })}" class="px-3 py-1.5 rounded-lg text-sm border transition ${
      active
        ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200 font-semibold'
        : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
    }">${esc(t.label)} <span class="ml-1 text-xs tabular-nums ${active ? 'text-indigo-300' : 'text-zinc-500'}">${(list.counts[t.key] ?? 0).toLocaleString('en-IN')}</span></a>`;
  }).join('');

  const search = `<form method="get" class="flex items-center gap-2 mb-4">
    ${list.tab !== 'all' ? `<input type="hidden" name="tab" value="${esc(list.tab)}" />` : ''}
    <input type="text" name="q" value="${esc(list.q)}" placeholder="Search by room name, invite code or host (name, email, phone)"
      class="flex-1 bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500" />
    <button class="px-4 py-2 bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-sm rounded-lg">Search</button>
    ${list.q ? `<a href="${href({ q: '' })}" class="text-zinc-500 text-sm">Clear</a>` : ''}
  </form>`;

  // What can still change on this tab: private and ended rooms are off the
  // public list already.
  const buttons: string[] = [];
  if (list.tab === 'unpublished') {
    buttons.push(
      `<button type="submit" name="do" value="publish:ticked" data-needs-ticks data-confirm="Put the {n} ticked room(s) back on the app's public list? Their hosts are told." class="${BTN_GOOD}">↑ Publish ticked again</button>`,
    );
  } else if (list.tab !== 'private' && list.tab !== 'ended') {
    buttons.push(
      `<button type="submit" name="do" value="unpublish:ticked" data-needs-ticks data-confirm="Take the {n} ticked room(s) off the app's public list? People in them keep them, and their codes still work. The hosts are told." class="${BTN_WARN}">↓ Unpublish ticked</button>`,
    );
  }
  buttons.push(
    `<button type="submit" name="do" value="delete:ticked" data-needs-ticks data-confirm="Delete the {n} ticked room(s) for good? Only those with nobody in them but the host are deleted, and the hosts are told." class="${BTN_DANGER}">✕ Delete ticked</button>`,
  );
  if (list.tab === 'empty') {
    const n = list.abandoned.toLocaleString('en-IN');
    buttons.push(
      `<button type="submit" name="do" value="delete:all" data-confirm="Delete all ${n} room(s) over ${ABANDONED_DAYS} days old that nobody joined${list.q ? ' and that match your search' : ''}, for good? Their hosts are told." class="${BTN_QUIET}" ${list.abandoned ? '' : 'disabled'}>✕ Delete all ${n} over ${ABANDONED_DAYS} days old</button>`,
    );
  }

  const rows = list.rows
    .map((r) => {
      const limit =
        r.maxMembers === 0 ? '' : ` / ${r.maxMembers.toLocaleString('en-IN')}`;
      const window =
        r.startsAt && r.endsAt
          ? `${esc(when(r.startsAt))}<br />→ ${esc(when(r.endsAt))}`
          : '<span class="text-zinc-600">—</span>';
      return `<tr class="border-b border-zinc-800 hover:bg-zinc-900/60">
        <td class="px-3 py-3 align-top"><input type="checkbox" name="ids" value="${esc(r.id)}" aria-label="Tick ${esc(r.name)}" class="accent-indigo-500 w-4 h-4" /></td>
        <td class="px-3 py-3 align-top max-w-sm"><a href="/admin/rooms/${esc(r.id)}" class="font-medium ${LINK} break-words">${esc(r.name)}</a>
          <div class="text-[11px] font-mono text-zinc-500">${esc(r.code)}</div>
          ${r.description ? `<div class="text-[11px] text-zinc-500 truncate">${esc(r.description)}</div>` : ''}</td>
        <td class="px-3 py-3 align-top">${pills(r)}</td>
        <td class="px-3 py-3 align-top whitespace-nowrap"><span class="font-bold">${r.members.toLocaleString('en-IN')}</span><span class="text-zinc-500">${limit}</span>${r.others === 0 ? '<div class="text-[11px] text-amber-300/80">only the host</div>' : ''}</td>
        <td class="px-3 py-3 align-top">${userLink(r.host.id, r.host.name)}</td>
        <td class="px-3 py-3 align-top text-[11px] text-zinc-400 whitespace-nowrap">${window}</td>
        <td class="px-3 py-3 align-top text-[11px] text-zinc-400 whitespace-nowrap">${esc(istIso(r.createdAt).slice(0, 10))}<div class="text-zinc-500">${esc(ago(r.createdAt))}</div></td>
        <td class="px-3 py-3 align-top text-right"><a href="/admin/rooms/${esc(r.id)}" class="${BTN} bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border-zinc-700">Open</a></td>
      </tr>`;
    })
    .join('');

  return `
    ${noticeBox(o.notice)}
    <div class="flex flex-wrap gap-2 mb-1">${tabs}</div>
    <p class="mt-3 text-sm text-zinc-400 max-w-4xl">${esc(HELP[list.tab])}</p>
    <div class="mt-5">${search}</div>
    <div class="text-xs text-zinc-500 mb-2">${list.total.toLocaleString('en-IN')} room${list.total === 1 ? '' : 's'} match</div>
    <form method="post" action="/admin/rooms/bulk" id="rooms-bulk">
      <input type="hidden" name="tab" value="${esc(list.tab)}" />
      <input type="hidden" name="q" value="${esc(list.q)}" />
      <div class="flex flex-wrap items-center gap-2 mb-3">
        <span data-ticked class="text-xs text-zinc-400 mr-2">None ticked</span>
        ${buttons.join('')}
        <input type="text" name="reason" maxlength="${ROOM_REASON_MAX}" placeholder="Why (optional, the hosts are told)" class="flex-1 min-w-[14rem] bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-1.5 text-xs focus:outline-none focus:border-indigo-500" />
      </div>
      <div class="${CARD} overflow-x-auto">
        <table class="w-full text-sm">
          <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800"><tr>
            <th class="px-3 py-3 text-left w-8"><input type="checkbox" data-select-page aria-label="Tick every room on this page" class="accent-indigo-500 w-4 h-4" /></th>
            <th class="px-3 py-3 text-left">Room</th>
            <th class="px-3 py-3 text-left">Kind</th>
            <th class="px-3 py-3 text-left">In it</th>
            <th class="px-3 py-3 text-left">Host</th>
            <th class="px-3 py-3 text-left">Tournament (IST)</th>
            <th class="px-3 py-3 text-left">Created</th>
            <th class="px-3 py-3"></th>
          </tr></thead>
          <tbody>${rows || `<tr><td colspan="8" class="px-3 py-12 text-center text-zinc-500">${list.q ? 'No rooms match.' : 'None here.'}</td></tr>`}</tbody>
        </table>
      </div>
    </form>
    <p class="mt-2 text-[11px] text-zinc-500">Rooms don’t hold money: deleting one never changes anybody’s wallet, holdings or orders. Up to ${MAX_CHOSEN} can be ticked at once.</p>
    ${bulkScript('rooms-bulk')}
    ${renderPager(list.page, list.pages, (p) => href({}, p))}
    ${actionHistory(o.history, {
      title: 'Recent actions on rooms',
      empty: 'Nothing has been unpublished or deleted yet.',
    })}
  `;
}

// ─── One room ─────────────────────────────────────────────────────────

type RoomView = NonNullable<Awaited<ReturnType<AdminRoomsService['find']>>>;

/** Members shown on a room's page, best return first. */
const MEMBERS_SHOWN = 200;

function fact(label: string, valueHtml: string): string {
  return `<div><div class="${LABEL}">${esc(label)}</div><div class="text-sm">${valueHtml}</div></div>`;
}

function signedPct(n: number | null): string {
  if (n === null) return '<span class="text-zinc-600">—</span>';
  const cls =
    n > 0 ? 'text-emerald-300' : n < 0 ? 'text-rose-300' : 'text-zinc-300';
  return `<span class="${cls}">${n > 0 ? '+' : ''}${esc(n.toFixed(2))}%</span>`;
}

/** The pages' script (main.ts stamps the nonce on it): confirm prompts. */
const CONFIRM_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
})();
</script>`;

function reasonField(hint: string, told: string): string {
  return `<label class="block"><span class="${LABEL}">Why</span>
    <textarea name="reason" rows="3" minlength="5" maxlength="${ROOM_REASON_MAX}" required class="${INPUT}" placeholder="${esc(hint)}"></textarea>
    <span class="text-xs text-zinc-500">${esc(told)}</span>
  </label>`;
}

export function roomBody(o: {
  view: RoomView;
  history: AdminAuditLog[];
  notice: RoomsNotice | null;
}): string {
  const { room: r, host, others, members, frozen } = o.view;
  const base = `/admin/rooms/${esc(r.id)}`;
  const codeWorks = r.phase === 'open' || r.phase === 'upcoming';
  const people = members.length.toLocaleString('en-IN');

  const listing = r.unpublishedAt
    ? `<form method="post" action="${base}/publish" class="${CARD} p-5 space-y-3" data-confirm="Put this room back on the app's public list? The host is told.">
        <div class="font-bold">Publish again</div>
        <p class="text-sm text-zinc-400">Anyone can find it on the app’s public list${codeWorks ? ' and join' : ''} again.</p>
        <button class="${BTN_GOOD}" type="submit">↑ Publish again</button>
      </form>`
    : r.listed && r.phase !== 'ended'
      ? `<form method="post" action="${base}/unpublish" class="${CARD} p-5 space-y-4" data-confirm="Take this room off the app's public list? The host is told why.">
        <div class="font-bold">Unpublish</div>
        <p class="text-sm text-zinc-400">It leaves the app’s public list. Everyone in it keeps it${codeWorks ? ', and people can still join with its code' : ''}. You can publish it again.</p>
        ${reasonField('e.g. The name isn’t suitable for a public list.', 'The host is told this.')}
        <button class="${BTN_WARN}" type="submit">↓ Unpublish</button>
      </form>`
      : '';

  const remove = `<form method="post" action="${base}/delete" class="${CARD} p-5 space-y-4" data-confirm="Delete this room for good?${others ? ` ${others + 1} people are in it, and they're told why.` : ' The host is told why.'} This can't be undone.">
      <div class="font-bold">Delete</div>
      <p class="text-sm text-zinc-400">The room goes for ${others ? `the ${esc(people)} people in it` : 'its host'}, with its ranking. Nobody’s wallet, holdings or orders change. This can’t be undone.</p>
      ${reasonField(others ? 'e.g. It was used to share paid tips.' : 'e.g. Nobody joined it.', others ? 'Everyone in it is told this, on their phone too.' : 'The host is told this.')}
      <button class="${BTN_DANGER}" type="submit">✕ Delete the room</button>
    </form>`;

  const rows = members
    .slice(0, MEMBERS_SHOWN)
    .map(
      (m) => `<tr class="border-t border-zinc-800">
        <td class="px-4 py-2 font-bold">${m.rank ?? '—'}</td>
        <td class="px-4 py-2">${userLink(m.userId, m.name)}${m.isHost ? ` ${pill('HOST', 'warn')}` : ''}</td>
        <td class="px-4 py-2 text-right">${signedPct(m.returnPct)}</td>
        <td class="px-4 py-2 text-right whitespace-nowrap">${m.current === null ? '<span class="text-zinc-600">—</span>' : esc(inr(m.current))}</td>
        <td class="px-4 py-2 text-[11px] text-zinc-400 whitespace-nowrap">${esc(when(m.joinedAt))}</td>
      </tr>`,
    )
    .join('');
  const valued =
    members[0]?.rank == null
      ? 'Their holdings can’t be valued right now. Reload in a minute.'
      : frozen
        ? 'Final: fixed when the tournament ended.'
        : r.phase === 'upcoming'
          ? 'It hasn’t started, so everyone is at zero.'
          : 'Ranked by trading return since they joined, at live prices.';
  const hostStatus =
    host.status === 'ACTIVE' ? '' : ` ${pill(host.status, 'bad')}`;

  return `${noticeBox(o.notice)}
  <div class="mb-4"><a href="/admin/rooms" class="text-sm ${LINK}">← All rooms</a></div>
  <div class="grid lg:grid-cols-3 gap-6">
    <div class="lg:col-span-2 space-y-6">
      <div class="${CARD} p-6">
        <div class="flex items-start justify-between gap-4">
          <div class="text-2xl font-bold tracking-tight break-words min-w-0">${esc(r.name)}</div>
          <div class="text-right shrink-0 space-x-1">${pills({ isPublic: r.isPublic, unpublished: r.unpublishedAt !== null, phase: r.phase })}</div>
        </div>
        ${
          r.unpublishedAt
            ? `<div class="text-sm px-4 py-3 rounded-xl border border-amber-500/30 bg-amber-500/10 text-amber-200 mt-4">Taken off the public list on ${esc(when(r.unpublishedAt))} IST${r.unpublishedBy ? ` by ${esc(r.unpublishedBy)}` : ''}${r.unpublishedReason ? `: ${esc(r.unpublishedReason)}` : '.'}</div>`
            : ''
        }
        ${r.description ? `<div class="mt-4 text-sm whitespace-pre-wrap break-words">${esc(r.description)}</div>` : ''}
        <div class="grid sm:grid-cols-3 gap-5 mt-6">
          ${fact('Host', `${userLink(host.id, host.name)}${hostStatus}${host.email ? `<div class="text-xs text-zinc-500 break-all">${esc(host.email)}</div>` : ''}`)}
          ${fact('Invite code', `<span class="font-mono">${esc(r.code)}</span>${codeWorks ? '' : '<div class="text-xs text-zinc-500">joining has closed</div>'}`)}
          ${fact('In it', `${esc(people)}${r.maxMembers ? ` of ${esc(r.maxMembers.toLocaleString('en-IN'))}` : ''}${others ? '' : '<div class="text-xs text-amber-300/80">only the host</div>'}`)}
          ${fact('Who can join', r.listed ? (codeWorks ? 'Anyone, from the public list' : 'Was open to anyone') : 'People with the code')}
          ${fact('Created', `${esc(when(r.createdAt))} IST<div class="text-xs text-zinc-500">${esc(ago(r.createdAt))}</div>`)}
          ${r.isTournament ? fact('Tournament', `${r.startsAt ? esc(when(r.startsAt)) : '—'}<br />→ ${r.endsAt ? esc(when(r.endsAt)) : '—'} IST`) : ''}
        </div>
      </div>
      <div class="${CARD} overflow-hidden">
        <div class="px-5 py-4 border-b border-zinc-800 flex flex-wrap items-baseline justify-between gap-x-4">
          <div class="font-bold">People in it</div>
          <div class="text-xs text-zinc-500">${esc(valued)}</div>
        </div>
        <table class="w-full text-sm">
          <thead class="text-left text-xs uppercase tracking-wider text-zinc-500"><tr>
            <th class="px-4 py-3">#</th><th class="px-4 py-3">Person</th><th class="px-4 py-3 text-right">Return</th><th class="px-4 py-3 text-right">Account value</th><th class="px-4 py-3">Joined (IST)</th>
          </tr></thead>
          <tbody>${rows}</tbody>
        </table>
        ${members.length > MEMBERS_SHOWN ? `<div class="px-4 py-3 text-xs text-zinc-500 border-t border-zinc-800">and ${esc((members.length - MEMBERS_SHOWN).toLocaleString('en-IN'))} more</div>` : ''}
      </div>
    </div>
    <div class="space-y-6">${listing}${remove}</div>
  </div>
  ${actionHistory(o.history, {
    title: 'What admins did to this room',
    empty: 'Nothing yet.',
  })}
  ${CONFIRM_SCRIPT}`;
}
