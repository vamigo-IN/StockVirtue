import type { MailAccountUse } from '../mail/mail-account-state';
import {
  MAIL_GROUP_INFO,
  MAIL_GROUPS,
  MAIL_STRATEGIES,
  MAIL_STRATEGY_INFO,
  type MailAccount,
  type MailAccountForm,
  type MailStrategy,
  type SmtpSettings,
  smtpVar,
} from '../mail/mail-accounts';
import {
  BROKER_SERVICE_INFO,
  BROKER_SERVICES,
  BROKER_STRATEGIES,
  BROKER_STRATEGY_INFO,
  type BrokerAccountForm,
  type BrokerAccountInfo,
  type BrokerStrategy,
  brokerVar,
  maskClientCode,
} from '../smartapi/broker-accounts';
import type { RateBucket } from '../smartapi/smartapi.rate-limiter';
import type { BrokerAccountStatus } from '../smartapi/smartapi.service';
import { esc, istIso } from './admin-views';

/// The admin console's sending accounts (owner, 9 Dec 2026): the email
/// accounts emails go out through, and the Angel One SmartAPI accounts the
/// market data comes from. Each page lists its accounts in order, says how
/// one is picked, and has a form per account. Server-rendered like every
/// other page; passwords and keys are never written into a page.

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
const LINK = 'text-indigo-300 hover:underline';

/** What the last action did, shown at the top. */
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
  return `<span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider uppercase ${cls}">${esc(text)}</span>`;
}

function chip(text: string): string {
  return `<span class="text-xs px-2 py-0.5 rounded-md bg-indigo-500/10 text-indigo-200 border border-indigo-500/20">${esc(text)}</span>`;
}

function notices(
  notice: Notice | null,
  problems: { message: string }[],
  warnings: string[] = [],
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
  for (const w of warnings) {
    out.push(
      `<div class="text-sm px-4 py-3 rounded-xl border bg-amber-500/10 text-amber-200 border-amber-500/30">${esc(w)}</div>`,
    );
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
  return `<form method="post" action="${esc(action)}" class="inline"${confirm}>${fields}<button type="submit" class="${cls}">${esc(label)}</button></form>`;
}

function when(ms: number): string {
  return `${istIso(ms).replace('T', ' ').slice(0, 16)} IST`;
}

function clock(ms: number): string {
  return `${istIso(ms).slice(11, 16)} IST`;
}

function count(n: number): string {
  return n.toLocaleString('en-IN');
}

function duration(seconds: number): string {
  if (seconds < 90) return `${Math.max(1, Math.round(seconds))} s`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 90) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

function checked(on: boolean): string {
  return on ? 'checked' : '';
}

/** The strategy radios, saved with the list's version. */
function strategyForm<T extends string>(o: {
  action: string;
  version: number;
  current: T;
  options: readonly T[];
  info: Record<T, { title: string; hint: string }>;
  note: string;
}): string {
  const radios = o.options
    .map(
      (
        s,
      ) => `<label class="flex gap-3 items-start p-3 rounded-xl border border-zinc-800 hover:border-indigo-500/40 cursor-pointer">
        <input type="radio" name="strategy" value="${esc(s)}" ${checked(s === o.current)} class="mt-1" />
        <span><span class="font-semibold">${esc(o.info[s].title)}</span>
        <span class="block text-xs text-zinc-400 mt-0.5">${esc(o.info[s].hint)}</span></span>
      </label>`,
    )
    .join('');
  return `<section class="${CARD} p-6 mb-6">
    <h2 class="font-bold mb-1">How an account is picked</h2>
    <p class="text-xs text-zinc-400 mb-4">${esc(o.note)}</p>
    <form method="post" action="${esc(o.action)}" class="space-y-2">
      <input type="hidden" name="version" value="${o.version}" />
      ${radios}
      <div class="pt-2"><button type="submit" class="${BTN}">Save</button></div>
    </form>
  </section>`;
}

/** Move up / down buttons for the card at [index] of [total]. */
function moveButtons(
  base: string,
  version: number,
  index: number,
  total: number,
): string {
  const out: string[] = [];
  if (index > 0) {
    out.push(
      postButton(`${base}/move`, '↑ Up', BTN_QUIET, {
        fields: { direction: 'up', version: String(version) },
      }),
    );
  }
  if (index < total - 1) {
    out.push(
      postButton(`${base}/move`, '↓ Down', BTN_QUIET, {
        fields: { direction: 'down', version: String(version) },
      }),
    );
  }
  return out.join('');
}

/** The pages' script (main.ts stamps the nonce on it): confirm prompts. */
const PAGE_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
  document.querySelectorAll('select[data-port-for]').forEach(function(s){
    s.addEventListener('change',function(){
      var p=document.querySelector('input[name="'+s.getAttribute('data-port-for')+'"]');
      if(p&&(p.value===''||p.value==='465'||p.value==='587')) p.value=s.value==='tls'?'465':'587';
    });
  });
})();
</script>`;

// ─── Email accounts ───────────────────────────────────────────────────

export interface MailRow {
  account: MailAccount;
  use: MailAccountUse | null;
  removable: boolean;
}

function mailLimits(a: MailAccount): string {
  const parts = [
    a.limits.perMinute ? `${count(a.limits.perMinute)} a minute` : null,
    a.limits.perHour ? `${count(a.limits.perHour)} an hour` : null,
    a.limits.perDay ? `${count(a.limits.perDay)} a day` : null,
  ].filter(Boolean);
  return parts.length
    ? esc(parts.join(' · '))
    : '<span class="text-zinc-500">None set</span>';
}

function mailStatus(row: MailRow, now: number): string {
  const { account: a, use } = row;
  if (!a.smtp) return pill('Can’t send', 'bad');
  if (!a.enabled) return pill('Paused', 'idle');
  if (use?.restingUntil && use.restingUntil > now)
    return pill('Resting', 'warn');
  return pill('Active', 'good');
}

function mailCard(
  row: MailRow,
  index: number,
  total: number,
  version: number,
  now: number,
): string {
  const { account: a, use } = row;
  const base = `/admin/email-accounts/${encodeURIComponent(a.id)}`;
  const s = a.server;
  const server = s
    ? `${esc(s.host)}:${s.port} <span class="text-zinc-500">(${s.secure ? 'TLS' : 'STARTTLS'})</span> · ${esc(s.user)}`
    : '<span class="text-zinc-500">—</span>';
  const source =
    a.source === 'env'
      ? pill(a.slot === 0 ? '.env' : `.env set ${a.slot}`, 'idle')
      : pill('Added here', 'idle');
  const resting = use?.restingUntil && use.restingUntil > now ? use : null;
  const lines: string[] = [
    `<div><span class="text-zinc-500">Server</span> ${server}</div>`,
    `<div><span class="text-zinc-500">Sent as</span> ${s ? esc(s.from) : '—'}</div>`,
    `<div class="flex flex-wrap gap-1 items-center"><span class="text-zinc-500 mr-1">Sends</span> ${a.groups.map((g) => chip(MAIL_GROUP_INFO[g].title)).join('')}</div>`,
    `<div><span class="text-zinc-500">Its limits</span> ${mailLimits(a)}</div>`,
  ];
  if (use) {
    lines.push(
      `<div><span class="text-zinc-500">Sent</span> ${count(use.sentToday)} today · ${count(use.sentThisHour)} this hour · ${count(use.sentThisMinute)} this minute` +
        `${use.failedToday ? ` · <span class="text-rose-300">${count(use.failedToday)} failed today</span>` : ''}` +
        `${use.lastSentAt ? ` · last at ${esc(clock(use.lastSentAt))}` : ''}</div>`,
    );
  }
  if (resting?.restingUntil) {
    lines.push(
      `<div class="text-amber-200">Resting until ${esc(clock(resting.restingUntil))}${resting.restReason ? `: ${esc(resting.restReason)}` : ''}. Emails go from the other accounts first meanwhile.</div>`,
    );
  }
  if (use?.lastFailure) {
    lines.push(
      `<div class="text-xs text-zinc-400">Last failure ${esc(when(use.lastFailure.at))}: ${esc(use.lastFailure.text)}</div>`,
    );
  }
  if (a.problem) {
    lines.push(`<div class="text-rose-300">${esc(a.problem)}</div>`);
  }
  const actions = [
    `<a href="${esc(base)}" class="${BTN_QUIET}">Edit</a>`,
    a.enabled
      ? postButton(`${base}/enabled`, 'Pause', BTN_QUIET, {
          fields: { enabled: 'false', version: String(version) },
        })
      : postButton(`${base}/enabled`, 'Resume', BTN_QUIET, {
          fields: { enabled: 'true', version: String(version) },
        }),
    moveButtons(base, version, index, total),
    a.smtp
      ? postButton(`${base}/test`, 'Send a test email to me', BTN_QUIET)
      : '',
    resting ? postButton(`${base}/wake`, 'Use it again now', BTN_QUIET) : '',
    row.removable
      ? postButton(`${base}/delete`, 'Delete', BTN_DANGER, {
          fields: { version: String(version) },
          confirm: `Delete the email account “${a.label}”? Emails stop going through it at once.`,
        })
      : '',
  ].filter(Boolean);
  return `<article class="${CARD} p-5">
    <div class="flex flex-wrap items-center gap-2 mb-3">
      <span class="text-zinc-500 text-sm font-bold">${index + 1}.</span>
      <h3 class="font-bold">${esc(a.label)}</h3>
      ${source} ${mailStatus(row, now)}
    </div>
    <div class="space-y-1.5 text-sm">${lines.join('')}</div>
    <div class="flex flex-wrap gap-2 mt-4">${actions.join('')}</div>
  </article>`;
}

export function emailAccountsBody(o: {
  strategy: MailStrategy;
  version: number;
  rows: MailRow[];
  warnings: string[];
  notice: Notice | null;
  now: number;
}): string {
  const cards = o.rows
    .map((row, i) => mailCard(row, i, o.rows.length, o.version, o.now))
    .join('');
  return `${notices(o.notice, [], o.warnings)}
  <section class="${CARD} p-6 mb-6">
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div class="max-w-3xl text-sm text-zinc-300 space-y-2">
        <p>Every email the app and the website send goes out through one of these accounts: sign-in codes, trade summaries, reminders, newsroom mail. The account in the server’s .env (SMTP_HOST and the rest) is always here, so nothing changes until you add more.</p>
        <p class="text-zinc-400">More can be added here, or in the .env as numbered sets: ${esc(smtpVar('HOST', 1))}, ${esc(smtpVar('PORT', 1))}, ${esc(smtpVar('SECURE', 1))}, ${esc(smtpVar('USER', 1))}, ${esc(smtpVar('PASS', 1))}, ${esc(smtpVar('FROM', 1))}, then …2 (the API and the worker read those at start). Limits you set are counted across the API and the worker, per calendar minute, hour and day (IST).</p>
      </div>
      <a href="/admin/email-accounts/new" class="${BTN}">+ Add an email account</a>
    </div>
  </section>
  ${strategyForm({
    action: '/admin/email-accounts/strategy',
    version: o.version,
    current: o.strategy,
    options: MAIL_STRATEGIES,
    info: MAIL_STRATEGY_INFO,
    note: 'Among the active accounts set to send that kind of email. Whatever the choice, an account at one of its limits, or one its provider just refused or slowed down, is passed over for the next; one that rests is still used when no other can send.',
  })}
  <section class="space-y-4">${cards || '<div class="text-sm text-zinc-400">No email accounts yet.</div>'}</section>
  ${PAGE_SCRIPT}`;
}

export function emailAccountFormBody(o: {
  creating: boolean;
  id: string | null;
  source: 'env' | 'admin';
  slot: number | null;
  /** A .env account's settings (shown, not editable). */
  envServer: Omit<SmtpSettings, 'pass'> | null;
  input: MailAccountForm;
  version: number;
  problems: { field: string; message: string }[];
  notice: Notice | null;
  defaultFrom: string;
}): string {
  const i = o.input;
  const action = o.creating
    ? '/admin/email-accounts'
    : `/admin/email-accounts/${encodeURIComponent(o.id ?? '')}`;
  const limit = (name: 'perMinute' | 'perHour' | 'perDay', label: string) =>
    `<div><label class="${LABEL}" for="${name}">${label}</label>
      <input id="${name}" name="${name}" inputmode="numeric" value="${i.limits[name] ?? ''}" placeholder="No limit" class="${INPUT}" /></div>`;
  const groups = MAIL_GROUPS.map(
    (g) => `<label class="flex gap-3 items-start">
      <input type="checkbox" name="groups" value="${g}" ${checked(i.groups.includes(g))} class="mt-1" />
      <span><span class="font-semibold text-sm">${esc(MAIL_GROUP_INFO[g].title)}</span>
      <span class="block text-xs text-zinc-400">${esc(MAIL_GROUP_INFO[g].hint)}</span></span>
    </label>`,
  ).join('');
  let server: string;
  if (o.source === 'env') {
    const slot = o.slot ?? 0;
    const s = o.envServer;
    server = `<div class="text-sm text-zinc-300 space-y-1">
      <p class="text-zinc-400">This account’s server, user name and password come from the server’s .env (${esc(smtpVar('HOST', slot))}, ${esc(smtpVar('PORT', slot))}, ${esc(smtpVar('SECURE', slot))}, ${esc(smtpVar('USER', slot))}, ${esc(smtpVar('PASS', slot))}, ${esc(smtpVar('FROM', slot))}). Change them there and restart the API and the worker.</p>
      ${s ? `<p><span class="text-zinc-500">Server</span> ${esc(s.host)}:${s.port} (${s.secure ? 'TLS' : 'STARTTLS'}) · ${esc(s.user)}</p><p><span class="text-zinc-500">Sent as</span> ${esc(s.from)}</p>` : '<p class="text-rose-300">Not complete in the .env, so it can’t send.</p>'}
    </div>`;
  } else {
    const s = i.smtp ?? {
      host: '',
      port: 587,
      secure: false,
      user: '',
      pass: '',
      from: '',
    };
    server = `<div class="grid md:grid-cols-2 gap-4">
      <div><label class="${LABEL}" for="host">SMTP server</label>
        <input id="host" name="host" value="${esc(s.host)}" placeholder="smtp.zoho.in" autocomplete="off" class="${INPUT}" /></div>
      <div class="grid grid-cols-2 gap-3">
        <div><label class="${LABEL}" for="security">Security</label>
          <select id="security" name="security" data-port-for="port" class="${INPUT}">
            <option value="starttls" ${s.secure ? '' : 'selected'}>STARTTLS (port 587)</option>
            <option value="tls" ${s.secure ? 'selected' : ''}>TLS (port 465)</option>
          </select></div>
        <div><label class="${LABEL}" for="port">Port</label>
          <input id="port" name="port" inputmode="numeric" value="${s.port}" class="${INPUT}" /></div>
      </div>
      <div><label class="${LABEL}" for="user">User name</label>
        <input id="user" name="user" value="${esc(s.user)}" autocomplete="off" class="${INPUT}" /></div>
      <div><label class="${LABEL}" for="pass">Password</label>
        <input id="pass" name="pass" type="password" value="" autocomplete="new-password" placeholder="${o.creating ? 'The account’s SMTP or app password' : 'Saved. Leave blank to keep it'}" class="${INPUT}" /></div>
      <div class="md:col-span-2"><label class="${LABEL}" for="from">Sent as</label>
        <input id="from" name="from" value="${esc(s.from)}" placeholder="${esc(o.defaultFrom)}" class="${INPUT}" />
        <p class="text-xs text-zinc-500 mt-1">A name and an address, like StockVirtue &lt;no-reply@stockvirtue.com&gt;. Blank: SMTP_FROM. Most providers only send as the account’s own address or a domain verified with them.</p></div>
    </div>`;
  }
  return `${notices(o.notice, o.problems)}
  <form method="post" action="${esc(action)}" class="space-y-6 max-w-4xl" autocomplete="off">
    <input type="hidden" name="version" value="${o.version}" />
    <section class="${CARD} p-6 space-y-4">
      <div class="grid md:grid-cols-[1fr_auto] gap-4 items-end">
        <div><label class="${LABEL}" for="label">Name</label>
          <input id="label" name="label" value="${esc(i.label)}" maxlength="60" placeholder="Zoho no-reply" class="${INPUT}" /></div>
        <label class="flex items-center gap-2 text-sm pb-2"><input type="checkbox" name="enabled" ${checked(i.enabled)} /> Active</label>
      </div>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-4">Server</h2>
      ${server}
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">What it sends</h2>
      <p class="text-xs text-zinc-400 mb-4">An email goes from an account set to send its kind. When no active account is, it goes from any active account.</p>
      <div class="grid md:grid-cols-2 gap-4">${groups}</div>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">Its limits</h2>
      <p class="text-xs text-zinc-400 mb-4">Set them a little under your provider’s sending limits. At a limit the account is passed over until the next minute, hour or day (IST). Blank: no limit.</p>
      <div class="grid md:grid-cols-3 gap-4">
        ${limit('perMinute', 'Per minute')}
        ${limit('perHour', 'Per hour')}
        ${limit('perDay', 'Per day')}
      </div>
    </section>
    <div class="flex gap-3 items-center">
      <button type="submit" class="${BTN}">${o.creating ? 'Add the account' : 'Save'}</button>
      <a href="/admin/email-accounts" class="${LINK} text-sm">Cancel</a>
    </div>
  </form>
  ${PAGE_SCRIPT}`;
}

// ─── SmartAPI accounts ────────────────────────────────────────────────

const LANES: { bucket: RateBucket; title: string }[] = [
  { bucket: 'ltp', title: 'Prices' },
  { bucket: 'quote', title: 'Quotes' },
  { bucket: 'candles', title: 'Charts' },
  { bucket: 'marketData', title: 'F&O data' },
  { bucket: 'margin', title: 'Margins' },
];

export interface BrokerRow {
  account: BrokerAccountInfo;
  /** Null when the account isn't in use here (it can't sign in). */
  status: BrokerAccountStatus | null;
  removable: boolean;
}

function brokerStatus(row: BrokerRow): string {
  const a = row.account;
  if (!a.creds) return pill('Can’t sign in', 'bad');
  if (!a.enabled) return pill('Paused', 'idle');
  if (row.status?.pauses.some((p) => p.pausedForMs > 0)) {
    return pill('Held back', 'warn');
  }
  return pill('Active', 'good');
}

function laneTable(status: BrokerAccountStatus): string {
  if (!status.lanes) return '';
  const lanes = status.lanes;
  const cells = LANES.map(({ bucket, title }) => {
    const l = lanes[bucket];
    const perMinute = l.limit.perMinute
      ? ` of ${count(l.limit.perMinute)}`
      : '';
    const hour =
      l.hourBudgetLeft === null
        ? ''
        : `<div class="text-zinc-500">${count(l.hourBudgetLeft)} left this hour</div>`;
    return `<div class="px-3 py-2 rounded-lg bg-zinc-950/60 border border-zinc-800 text-xs">
      <div class="font-semibold text-zinc-300">${esc(title)}</div>
      <div>${count(l.lastMinute)}${perMinute} in the last minute</div>${hour}
    </div>`;
  }).join('');
  return `<div class="grid grid-cols-2 md:grid-cols-5 gap-2 mt-3">${cells}</div>`;
}

function brokerCard(
  row: BrokerRow,
  index: number,
  total: number,
  version: number,
): string {
  const { account: a, status } = row;
  const base = `/admin/smartapi-accounts/${encodeURIComponent(a.id)}`;
  const source =
    a.source === 'env'
      ? pill(a.slot === 0 ? '.env' : `.env set ${a.slot}`, 'idle')
      : pill('Added here', 'idle');
  const lines: string[] = [
    `<div><span class="text-zinc-500">Client code</span> ${esc(maskClientCode(a.clientCode))}</div>`,
    `<div class="flex flex-wrap gap-1 items-center"><span class="text-zinc-500 mr-1">Serves</span> ${a.services.map((s) => chip(BROKER_SERVICE_INFO[s].title)).join('')}</div>`,
  ];
  if (status) {
    lines.push(
      `<div><span class="text-zinc-500">Session</span> ${
        status.signedIn
          ? `signed in${status.sessionTtlSeconds ? ` (renewed in ${esc(duration(status.sessionTtlSeconds))})` : ''}`
          : 'not signed in'
      }${status.carriesFeed ? ` · ${pill('Carries the live feed', 'good')}` : ''}</div>`,
    );
    if (status.lastOkAt) {
      lines.push(
        `<div><span class="text-zinc-500">Last answer from Angel One</span> ${esc(when(status.lastOkAt))}</div>`,
      );
    }
    const held = status.pauses.filter((p) => p.pausedForMs > 0);
    if (held.length) {
      lines.push(
        `<div class="text-amber-200">Held back after Angel One refused: ${held
          .map(
            (p) =>
              `${esc(p.bucket)} for ${esc(duration(p.pausedForMs / 1000))}`,
          )
          .join(', ')}. Its calls go to the other accounts meanwhile.</div>`,
      );
    }
    if (status.lastError) {
      lines.push(
        `<div class="text-xs text-zinc-400">Last failure ${esc(when(status.lastError.at))}: ${esc(status.lastError.text)}</div>`,
      );
    }
  }
  if (a.problem)
    lines.push(`<div class="text-rose-300">${esc(a.problem)}</div>`);
  const actions = [
    `<a href="${esc(base)}" class="${BTN_QUIET}">Edit</a>`,
    a.enabled
      ? postButton(`${base}/enabled`, 'Pause', BTN_QUIET, {
          fields: { enabled: 'false', version: String(version) },
        })
      : postButton(`${base}/enabled`, 'Resume', BTN_QUIET, {
          fields: { enabled: 'true', version: String(version) },
        }),
    moveButtons(base, version, index, total),
    a.creds
      ? postButton(
          `${base}/check`,
          'Check: sign in and fetch the Nifty 50',
          BTN_QUIET,
        )
      : '',
    row.removable
      ? postButton(`${base}/delete`, 'Delete', BTN_DANGER, {
          fields: { version: String(version) },
          confirm: `Delete the SmartAPI account “${a.label}”? Calls stop going to it at once.`,
        })
      : '',
  ].filter(Boolean);
  return `<article class="${CARD} p-5">
    <div class="flex flex-wrap items-center gap-2 mb-3">
      <span class="text-zinc-500 text-sm font-bold">${index + 1}.</span>
      <h3 class="font-bold">${esc(a.label)}</h3>
      ${source} ${brokerStatus(row)}
    </div>
    <div class="space-y-1.5 text-sm">${lines.join('')}</div>
    ${status ? laneTable(status) : ''}
    <div class="flex flex-wrap gap-2 mt-4">${actions.join('')}</div>
  </article>`;
}

export function smartapiAccountsBody(o: {
  strategy: BrokerStrategy;
  version: number;
  rows: BrokerRow[];
  warnings: string[];
  notice: Notice | null;
}): string {
  const cards = o.rows
    .map((row, i) => brokerCard(row, i, o.rows.length, o.version))
    .join('');
  return `${notices(o.notice, [], o.warnings)}
  <section class="${CARD} p-6 mb-6">
    <div class="flex flex-wrap items-start justify-between gap-4">
      <div class="max-w-3xl text-sm text-zinc-300 space-y-2">
        <p>The market data (prices, charts, F&amp;O data, margins and the live price feed) comes from Angel One through these SmartAPI accounts. Angel One counts its limits per account, so each account has its own session, pacing and pauses. The account in the server’s .env (SMARTAPI_KEY and the rest) is always here, so nothing changes until you add more.</p>
        <p class="text-zinc-400">More can be added here, or in the .env as numbered sets: ${esc(brokerVar('KEY', 1))}, ${esc(brokerVar('CLIENT_CODE', 1))}, ${esc(brokerVar('PIN', 1))}, ${esc(brokerVar('TOTP_SECRET', 1))}, then …2 (the API reads those at start). Use only accounts you’re allowed to use for this app. The live feed runs on one account at a time and moves to the next when it can’t.</p>
      </div>
      <a href="/admin/smartapi-accounts/new" class="${BTN}">+ Add a SmartAPI account</a>
    </div>
  </section>
  ${strategyForm({
    action: '/admin/smartapi-accounts/strategy',
    version: o.version,
    current: o.strategy,
    options: BROKER_STRATEGIES,
    info: BROKER_STRATEGY_INFO,
    note: 'Among the active accounts set to serve that kind of call. Whatever the choice, an account that is full for the moment, held back after Angel One refused it, or unable to sign in is passed over for the next.',
  })}
  <section class="space-y-4">${cards || '<div class="text-sm text-zinc-400">No SmartAPI accounts yet.</div>'}</section>
  ${PAGE_SCRIPT}`;
}

export function smartapiAccountFormBody(o: {
  creating: boolean;
  id: string | null;
  source: 'env' | 'admin';
  slot: number | null;
  /** A .env account's client code (shown masked). */
  envClientCode: string | null;
  input: BrokerAccountForm;
  version: number;
  problems: { field: string; message: string }[];
  notice: Notice | null;
}): string {
  const i = o.input;
  const action = o.creating
    ? '/admin/smartapi-accounts'
    : `/admin/smartapi-accounts/${encodeURIComponent(o.id ?? '')}`;
  const services = BROKER_SERVICES.map(
    (s) => `<label class="flex gap-3 items-start">
      <input type="checkbox" name="services" value="${s}" ${checked(i.services.includes(s))} class="mt-1" />
      <span><span class="font-semibold text-sm">${esc(BROKER_SERVICE_INFO[s].title)}</span>
      <span class="block text-xs text-zinc-400">${esc(BROKER_SERVICE_INFO[s].hint)}</span></span>
    </label>`,
  ).join('');
  let keys: string;
  if (o.source === 'env') {
    const slot = o.slot ?? 0;
    keys = `<div class="text-sm text-zinc-300 space-y-1">
      <p class="text-zinc-400">This account’s keys come from the server’s .env (${esc(brokerVar('KEY', slot))}, ${esc(brokerVar('CLIENT_CODE', slot))}, ${esc(brokerVar('PIN', slot))}, ${esc(brokerVar('TOTP_SECRET', slot))}). Change them there and restart the API.</p>
      <p><span class="text-zinc-500">Client code</span> ${esc(maskClientCode(o.envClientCode))}</p>
    </div>`;
  } else {
    const c = i.creds ?? {
      clientCode: '',
      apiKey: '',
      pin: '',
      totpSecret: '',
    };
    const keep = o.creating ? '' : 'Saved. Leave blank to keep it';
    keys = `<div class="grid md:grid-cols-2 gap-4">
      <div><label class="${LABEL}" for="clientCode">Client code</label>
        <input id="clientCode" name="clientCode" value="${esc(c.clientCode)}" autocomplete="off" placeholder="The Angel One client ID" class="${INPUT}" /></div>
      <div><label class="${LABEL}" for="apiKey">API key</label>
        <input id="apiKey" name="apiKey" type="password" value="" autocomplete="new-password" placeholder="${esc(keep || 'The SmartAPI app’s key')}" class="${INPUT}" /></div>
      <div><label class="${LABEL}" for="pin">PIN</label>
        <input id="pin" name="pin" type="password" inputmode="numeric" value="" autocomplete="new-password" placeholder="${esc(keep || 'The account’s 4-digit PIN')}" class="${INPUT}" /></div>
      <div><label class="${LABEL}" for="totpSecret">TOTP secret</label>
        <input id="totpSecret" name="totpSecret" type="password" value="" autocomplete="new-password" placeholder="${esc(keep || 'The secret behind the authenticator codes')}" class="${INPUT}" />
        <p class="text-xs text-zinc-500 mt-1">The code shown when TOTP was enabled for SmartAPI, not a 6-digit code.</p></div>
    </div>`;
  }
  return `${notices(o.notice, o.problems)}
  <form method="post" action="${esc(action)}" class="space-y-6 max-w-4xl" autocomplete="off">
    <input type="hidden" name="version" value="${o.version}" />
    <section class="${CARD} p-6 space-y-4">
      <div class="grid md:grid-cols-[1fr_auto] gap-4 items-end">
        <div><label class="${LABEL}" for="label">Name</label>
          <input id="label" name="label" value="${esc(i.label)}" maxlength="60" placeholder="Second account" class="${INPUT}" /></div>
        <label class="flex items-center gap-2 text-sm pb-2"><input type="checkbox" name="enabled" ${checked(i.enabled)} /> Active</label>
      </div>
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-4">Keys</h2>
      ${keys}
    </section>
    <section class="${CARD} p-6">
      <h2 class="font-bold mb-1">What it serves</h2>
      <p class="text-xs text-zinc-400 mb-4">A call goes to an account set to serve its kind. When no active account is, it goes to any active account.</p>
      <div class="grid md:grid-cols-2 gap-4">${services}</div>
    </section>
    <div class="flex gap-3 items-center">
      <button type="submit" class="${BTN}">${o.creating ? 'Add the account' : 'Save'}</button>
      <a href="/admin/smartapi-accounts" class="${LINK} text-sm">Cancel</a>
    </div>
  </form>
  ${PAGE_SCRIPT}`;
}
