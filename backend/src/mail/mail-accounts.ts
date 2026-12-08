import { AsyncLocalStorage } from 'node:async_hooks';
import type { MailLane } from './mail.types';

/// Several SMTP accounts can send the app's email (owner, 9 Dec 2026).
///
/// - The account in the server's .env (SMTP_HOST, SMTP_USER…) is always one
///   of them, so nothing changes until more are added.
/// - More can be set in the .env as numbered sets (SMTP_HOST1, SMTP_PORT1,
///   SMTP_SECURE1, SMTP_USER1, SMTP_PASS1, SMTP_FROM1, then …2, …3) or added
///   in the admin console (Email accounts), where every account's order,
///   limits and kinds of email are set, and how one is picked.
///
/// The rules here are pure (no I/O): the kinds of email, the saved list and
/// its form, merging it with the .env, the order accounts are tried in, and
/// reading an SMTP failure.

// ─── Kinds of email ("service-wise") ─────────────────────────────────

/** The kinds of email an account may send. */
export type MailGroup = 'codes' | 'account' | 'updates' | 'team';

export const MAIL_GROUPS: readonly MailGroup[] = [
  'codes',
  'account',
  'updates',
  'team',
];

export const MAIL_GROUP_INFO: Record<
  MailGroup,
  { title: string; hint: string }
> = {
  codes: {
    title: 'Sign-in and reset codes',
    hint: 'One-time codes: sign-up, sign-in, password reset, privacy requests, newsroom and admin sign-in.',
  },
  account: {
    title: 'Account and privacy',
    hint: 'Privacy request replies, account deleted, inactive account and privacy notice emails.',
  },
  updates: {
    title: 'Updates and reminders',
    hint: 'Daily trade summaries, sign-up reminders, referral and achievement emails, notifications.',
  },
  team: {
    title: 'Team and website',
    hint: 'Newsroom invitations and alerts, admin alerts, website contact messages and replies.',
  },
};

/** Each kind of email (mail-kinds.ts) and the group it belongs to. */
export const MAIL_KIND_GROUPS: Readonly<Record<string, MailGroup>> = {
  'verify-code': 'codes',
  'reset-code': 'codes',
  'privacy-code': 'codes',
  'staff-login-code': 'codes',
  'staff-reset-code': 'codes',
  'admin-login-code': 'codes',
  'privacy-received': 'account',
  'privacy-answer': 'account',
  'privacy-officer': 'account',
  'account-deleted': 'account',
  'inactivity-notice': 'account',
  'privacy-notice-update': 'account',
  'trade-summary': 'updates',
  'signup-reminder': 'updates',
  referral: 'updates',
  achievement: 'updates',
  notice: 'updates',
  'staff-invite': 'team',
  'editor-alert': 'team',
  'contact-message': 'team',
  'contact-ack': 'team',
  'contact-reply': 'team',
  'admin-alert': 'team',
};

/** The group of an email: by its kind, else by its lane (codes go on priority). */
export function mailGroupOf(
  kind: string | undefined,
  lane: MailLane,
): MailGroup {
  const group = kind ? MAIL_KIND_GROUPS[kind] : undefined;
  if (group) return group;
  return lane === 'priority' ? 'codes' : 'updates';
}

const sending = new AsyncLocalStorage<string>();

/**
 * Runs `send` knowing which kind of email it sends, so the transport can
 * pick an account for that kind without the message itself changing.
 */
export function sendingKind<T>(
  kind: string,
  send: () => Promise<T>,
): Promise<T> {
  return sending.run(kind, send);
}

/** The kind of email being sent now (see sendingKind). */
export function currentMailKind(): string | undefined {
  return sending.getStore();
}

// ─── How an account is picked ───────────────────────────────────────

export type MailStrategy = 'failover' | 'round-robin' | 'least-used';

export const MAIL_STRATEGIES: readonly MailStrategy[] = [
  'failover',
  'round-robin',
  'least-used',
];

export const MAIL_STRATEGY_INFO: Record<
  MailStrategy,
  { title: string; hint: string }
> = {
  failover: {
    title: 'In order (failover)',
    hint: 'Every email goes from the first account in the list that can send it. When it reaches a limit you set, or its provider refuses or slows it down, the next one takes over.',
  },
  'round-robin': {
    title: 'Take turns (round robin)',
    hint: 'The accounts take turns, one email each.',
  },
  'least-used': {
    title: 'Least used today',
    hint: 'Each email goes from the account that has sent the fewest today.',
  },
};

// ─── Accounts ───────────────────────────────────────────────────────

/** An account's own caps (null: none). Counted across the API and the worker. */
export interface MailLimits {
  perMinute: number | null;
  perHour: number | null;
  perDay: number | null;
}

export const NO_LIMITS: MailLimits = {
  perMinute: null,
  perHour: null,
  perDay: null,
};

/** Highest limit the form takes. */
export const MAX_LIMIT = 1_000_000;

/** What nodemailer needs to send from an account. */
export interface SmtpSettings {
  host: string;
  port: number;
  /** TLS from the start (port 465); otherwise STARTTLS. */
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}

/** An account added in the admin console, as saved: the password sealed. */
export interface StoredSmtp {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  passSealed: string;
  from: string;
}

/** One account in the saved list (site_config "mail.accounts"). */
export interface StoredMailAccount {
  /** "env-0" (SMTP_HOST…), "env-1" (SMTP_HOST1…), or a uuid for one added here. */
  id: string;
  label: string;
  enabled: boolean;
  limits: MailLimits;
  groups: MailGroup[];
  /** Accounts added in the console only. */
  smtp?: StoredSmtp;
}

export interface MailAccountsDoc {
  strategy: MailStrategy;
  accounts: StoredMailAccount[];
}

export const EMPTY_MAIL_DOC: MailAccountsDoc = {
  strategy: 'failover',
  accounts: [],
};

/** An account as the transport and the console see it. */
export interface MailAccount {
  id: string;
  label: string;
  source: 'env' | 'admin';
  /** For a .env account: 0 for SMTP_HOST…, n for SMTP_HOSTn…. */
  slot: number | null;
  enabled: boolean;
  limits: MailLimits;
  groups: MailGroup[];
  /** Where it sends from, without the password (null when not known). */
  server: Omit<SmtpSettings, 'pass'> | null;
  /** Null when it can't send (see `problem`). */
  smtp: SmtpSettings | null;
  /** Why it can't send, in words for the console. */
  problem: string | null;
}

/** An account's settings without its password. */
function serverOf(s: SmtpSettings): Omit<SmtpSettings, 'pass'> {
  return {
    host: s.host,
    port: s.port,
    secure: s.secure,
    user: s.user,
    from: s.from,
  };
}

/** An account that may send right now (paused ones and broken ones can't). */
export function canSend(a: MailAccount): boolean {
  return a.enabled && a.smtp !== null;
}

export const envAccountId = (slot: number) => `env-${slot}`;

export function envSlotOf(id: string): number | null {
  const m = /^env-(\d{1,2})$/.exec(id);
  return m ? Number(m[1]) : null;
}

/** An account set in the server's .env. */
export interface EnvSmtpAccount {
  slot: number;
  smtp: SmtpSettings | null;
  /** The variables it still needs (when `smtp` is null). */
  missing: string[];
}

type SmtpPart = 'HOST' | 'PORT' | 'SECURE' | 'USER' | 'PASS' | 'FROM';

/** SMTP_HOST (slot 0) or SMTP_HOST3 (slot 3). */
export function smtpVar(part: SmtpPart, slot: number) {
  return `SMTP_${part}${slot === 0 ? '' : slot}`;
}

/**
 * The numbered SMTP sets in the environment (SMTP_HOST1… up to 99), in
 * order. A set with only some of host, user and password is listed with
 * what it's missing; port defaults to 587, SMTP_SECUREn to "false", and the
 * sender to SMTP_FROM.
 */
export function numberedSmtpAccounts(
  env: Record<string, string | undefined>,
  defaultFrom: string,
): EnvSmtpAccount[] {
  const slots = new Set<number>();
  for (const key of Object.keys(env)) {
    const m = /^SMTP_(HOST|PORT|SECURE|USER|PASS|FROM)([1-9]\d?)$/.exec(key);
    if (m && (env[key] ?? '').trim()) slots.add(Number(m[2]));
  }
  return [...slots]
    .sort((a, b) => a - b)
    .map((slot) => {
      const get = (part: SmtpPart) => (env[smtpVar(part, slot)] ?? '').trim();
      const host = get('HOST');
      const user = get('USER');
      const pass = env[smtpVar('PASS', slot)] ?? '';
      const missing = [
        host ? null : smtpVar('HOST', slot),
        user ? null : smtpVar('USER', slot),
        pass ? null : smtpVar('PASS', slot),
      ].filter((v): v is string => v !== null);
      const port = Number(get('PORT') || '587');
      if (!Number.isInteger(port) || port < 1 || port > 65_535) {
        missing.push(`${smtpVar('PORT', slot)} (a port number)`);
      }
      if (missing.length > 0) return { slot, smtp: null, missing };
      return {
        slot,
        smtp: {
          host,
          port,
          secure: get('SECURE') === 'true',
          user,
          pass,
          from: get('FROM') || defaultFrom,
        },
        missing: [],
      };
    });
}

/** The .env account a slot-0 config describes (null when nothing is set). */
export function envDefaultAccount(smtp: {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  from: string;
}): EnvSmtpAccount | null {
  if (!smtp.host && !smtp.user && !smtp.pass) return null;
  const missing = [
    smtp.host ? null : 'SMTP_HOST',
    smtp.user ? null : 'SMTP_USER',
    smtp.pass ? null : 'SMTP_PASS',
  ].filter((v): v is string => v !== null);
  if (missing.length > 0) return { slot: 0, smtp: null, missing };
  return {
    slot: 0,
    smtp: {
      host: smtp.host,
      port: smtp.port,
      secure: smtp.secure,
      user: smtp.user,
      pass: smtp.pass,
      from: smtp.from,
    },
    missing: [],
  };
}

/** The name a .env account has until the admin gives it one. */
export function envAccountLabel(slot: number): string {
  return slot === 0 ? 'Server .env' : `Server .env set ${slot}`;
}

/** The password of a saved account couldn't be opened. */
export const UNREADABLE_PASSWORD =
  'Its password can’t be read (the server’s encryption key changed). Edit it and enter the password again.';

/**
 * The accounts in order: the saved list, with each .env account's settings
 * from the environment, then any .env account not saved yet (the default
 * one first, as before there was a list). `open` unseals a saved password
 * and throws when it can't; a console account saved without a sender uses
 * `defaultFrom` (SMTP_FROM).
 */
export function mergeMailAccounts(
  doc: MailAccountsDoc,
  env: EnvSmtpAccount[],
  open: (sealed: string) => string,
  defaultFrom: string,
): MailAccount[] {
  const out: MailAccount[] = [];
  const seen = new Set<string>();
  for (const stored of doc.accounts) {
    if (seen.has(stored.id)) continue;
    seen.add(stored.id);
    const slot = envSlotOf(stored.id);
    const base = {
      id: stored.id,
      label: stored.label,
      enabled: stored.enabled,
      limits: stored.limits,
      groups: stored.groups,
    };
    if (slot !== null) {
      const set = env.find((e) => e.slot === slot);
      out.push({
        ...base,
        source: 'env',
        slot,
        server: set?.smtp ? serverOf(set.smtp) : null,
        smtp: set?.smtp ?? null,
        problem: !set
          ? `Not in the server’s .env any more (${smtpVar('HOST', slot)}).`
          : set.smtp
            ? null
            : `Missing in the server’s .env: ${set.missing.join(', ')}.`,
      });
      continue;
    }
    if (!stored.smtp) continue;
    let pass: string | null;
    try {
      pass = open(stored.smtp.passSealed);
    } catch {
      pass = null;
    }
    const server = {
      host: stored.smtp.host,
      port: stored.smtp.port,
      secure: stored.smtp.secure,
      user: stored.smtp.user,
      from: stored.smtp.from || defaultFrom,
    };
    out.push({
      ...base,
      source: 'admin',
      slot: null,
      server,
      smtp: pass === null ? null : { ...server, pass },
      problem: pass === null ? UNREADABLE_PASSWORD : null,
    });
  }
  for (const set of env) {
    const id = envAccountId(set.slot);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: envAccountLabel(set.slot),
      source: 'env',
      slot: set.slot,
      enabled: true,
      limits: NO_LIMITS,
      groups: [...MAIL_GROUPS],
      server: set.smtp ? serverOf(set.smtp) : null,
      smtp: set.smtp,
      problem: set.smtp
        ? null
        : `Missing in the server’s .env: ${set.missing.join(', ')}.`,
    });
  }
  return out;
}

/**
 * The saved list with an entry for every .env account (added at the end,
 * with the defaults), so the console can change one that was never saved.
 */
export function withEnvEntries(
  doc: MailAccountsDoc,
  env: EnvSmtpAccount[],
): MailAccountsDoc {
  const have = new Set(doc.accounts.map((a) => a.id));
  const added: StoredMailAccount[] = env
    .filter((e) => !have.has(envAccountId(e.slot)))
    .map((e) => ({
      id: envAccountId(e.slot),
      label: envAccountLabel(e.slot),
      enabled: true,
      limits: NO_LIMITS,
      groups: [...MAIL_GROUPS],
    }));
  return added.length === 0
    ? doc
    : { ...doc, accounts: [...doc.accounts, ...added] };
}

// ─── The order accounts are tried in ────────────────────────────────

export interface MailPickInput {
  accounts: MailAccount[];
  group: MailGroup;
  strategy: MailStrategy;
  /** Emails an account sent today (for least-used). */
  sentToday: (id: string) => number;
  /** A shared counter that moves on by one per email (for round robin). */
  turn: number;
  /** Whether an account is resting after its provider refused or slowed it. */
  resting: (id: string) => boolean;
}

export interface MailPickPlan {
  /** Accounts to try, best first. */
  order: MailAccount[];
  /** Resting accounts of the same kind, in list order: a code's last resort. */
  resting: MailAccount[];
  /** True when no active account is set to send this kind, so any active one is used. */
  anyAccount: boolean;
}

/**
 * The accounts that may send an email of `group`, in the order to try them.
 * Only active accounts that can send are considered; of those, the ones set
 * to send this kind (if none is, any active one, so the email still goes).
 * Accounts resting after a refusal go last, separately. Limits are checked
 * when an account is about to be used.
 */
export function mailPickOrder(input: MailPickInput): MailPickPlan {
  const active = input.accounts.filter(canSend);
  const forGroup = active.filter((a) => a.groups.includes(input.group));
  const anyAccount = forGroup.length === 0 && active.length > 0;
  const pool = anyAccount ? active : forGroup;
  const ready = pool.filter((a) => !input.resting(a.id));
  const resting = pool.filter((a) => input.resting(a.id));
  let order = ready;
  if (input.strategy === 'round-robin' && ready.length > 1) {
    const start = ((input.turn % ready.length) + ready.length) % ready.length;
    order = [...ready.slice(start), ...ready.slice(0, start)];
  } else if (input.strategy === 'least-used') {
    order = ready
      .map((a, i) => ({ a, i, n: input.sentToday(a.id) }))
      .sort((x, y) => x.n - y.n || x.i - y.i)
      .map((x) => x.a);
  }
  return { order, resting, anyAccount };
}

// ─── Reading an SMTP failure ────────────────────────────────────────

/**
 * What a failed send says:
 * - `recipient`: about the address or the message; any account would get
 *   the same answer, so no other account is tried;
 * - `throttled`: the provider refuses or slows this account (rate or quota);
 * - `account`: this account's sign-in or sender address is refused;
 * - `connection`: the server couldn't be reached, or stopped answering;
 * - `other`: anything else; the next account is tried.
 */
export type SmtpFailureKind =
  'recipient' | 'throttled' | 'account' | 'connection' | 'other';

export interface SmtpFailure {
  kind: SmtpFailureKind;
  /** How long the account rests before it's tried again (0: not at all). */
  restMs: number;
}

export const REST_MS = {
  throttled: 10 * 60_000,
  /** A daily quota: an hour, then one email checks again. */
  throttledDaily: 60 * 60_000,
  account: 15 * 60_000,
  connection: 2 * 60_000,
} as const;

const NETWORK_CODES = new Set([
  'ECONNECTION',
  'ETIMEDOUT',
  'ESOCKET',
  'EDNS',
  'ETLS',
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'EAI_AGAIN',
  'EPIPE',
]);

const RATE_WORDS =
  /rate|quota|too many|limit(?:ed)? exceeded|exceeded|throttl|try again later|slow down/i;
const DAILY_WORDS = /daily|per day|24 ?h|day limit/i;
// 5.1.0–5.1.6 are about the destination address; 5.1.7 and 5.1.8 about the
// sender's (the account's), which another account may well get past.
const RECIPIENT_WORDS =
  /5\.1\.[0-6]|5\.2\.[12]|user unknown|no such user|unknown user|mailbox (?:unavailable|not found|full)|does not exist|invalid recipient|recipient (?:address )?rejected|undeliverable address|(?<!sender )address rejected/i;
const ACCOUNT_WORDS =
  /5\.7\.\d|5\.1\.[78]|not authori[sz]ed|authentication|sender (?:address )?(?:rejected|not allowed)|from address|relay(?:ing)? (?:denied|not permitted|access denied)|sender verify/i;

export function readSmtpFailure(err: unknown): SmtpFailure {
  const e = (err ?? {}) as {
    code?: string;
    responseCode?: number;
    response?: string;
    message?: string;
  };
  const text = `${e.response ?? ''} ${e.message ?? ''}`;
  const code = e.responseCode;
  if (e.code === 'EENVELOPE' && !RATE_WORDS.test(text)) {
    return ACCOUNT_WORDS.test(text) && !RECIPIENT_WORDS.test(text)
      ? { kind: 'account', restMs: REST_MS.account }
      : { kind: 'recipient', restMs: 0 };
  }
  if (e.code === 'EAUTH' || code === 530 || code === 534 || code === 535) {
    return { kind: 'account', restMs: REST_MS.account };
  }
  if (typeof code === 'number') {
    if (RATE_WORDS.test(text) || code === 421 || code === 454) {
      return {
        kind: 'throttled',
        restMs: DAILY_WORDS.test(text)
          ? REST_MS.throttledDaily
          : REST_MS.throttled,
      };
    }
    if (code >= 500 && code < 600) {
      if (RECIPIENT_WORDS.test(text)) return { kind: 'recipient', restMs: 0 };
      if (ACCOUNT_WORDS.test(text)) {
        return { kind: 'account', restMs: REST_MS.account };
      }
    }
    return { kind: 'other', restMs: 0 };
  }
  if (e.code && NETWORK_CODES.has(e.code)) {
    return { kind: 'connection', restMs: REST_MS.connection };
  }
  if (/timeout|timed out|connection closed|socket/i.test(text)) {
    return { kind: 'connection', restMs: REST_MS.connection };
  }
  return { kind: 'other', restMs: 0 };
}

/** Thrown when no account could take an email now: all paused, resting or at a limit. */
export class NoMailAccountFree extends Error {
  constructor(detail: string) {
    super(
      `No email account could send it now (${detail}); it will be tried again`,
    );
    this.name = 'NoMailAccountFree';
  }
}

// ─── The saved list, read back ──────────────────────────────────────

function limitOf(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= MAX_LIMIT
    ? v
    : null;
}

/** The saved list as stored, tolerating anything malformed (it's dropped). */
export function parseMailAccountsDoc(value: unknown): MailAccountsDoc {
  const v = (value ?? {}) as { strategy?: unknown; accounts?: unknown };
  const strategy = (MAIL_STRATEGIES as readonly unknown[]).includes(v.strategy)
    ? (v.strategy as MailStrategy)
    : 'failover';
  const accounts: StoredMailAccount[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(v.accounts) ? v.accounts : []) {
    const a = (raw ?? {}) as Record<string, unknown>;
    const id = typeof a.id === 'string' ? a.id : '';
    if (!id || seen.has(id) || id.length > 64) continue;
    const env = envSlotOf(id) !== null;
    const s = (a.smtp ?? null) as Record<string, unknown> | null;
    const smtp: StoredSmtp | undefined =
      !env &&
      s &&
      typeof s.host === 'string' &&
      typeof s.port === 'number' &&
      typeof s.user === 'string' &&
      typeof s.passSealed === 'string' &&
      typeof s.from === 'string'
        ? {
            host: s.host,
            port: s.port,
            secure: s.secure === true,
            user: s.user,
            passSealed: s.passSealed,
            from: s.from,
          }
        : undefined;
    if (!env && !smtp) continue;
    seen.add(id);
    const l = (a.limits ?? {}) as Record<string, unknown>;
    accounts.push({
      id,
      label:
        typeof a.label === 'string' && a.label.trim()
          ? a.label.trim().slice(0, 60)
          : env
            ? envAccountLabel(envSlotOf(id) ?? 0)
            : 'Email account',
      enabled: a.enabled !== false,
      limits: {
        perMinute: limitOf(l.perMinute),
        perHour: limitOf(l.perHour),
        perDay: limitOf(l.perDay),
      },
      groups: Array.isArray(a.groups)
        ? MAIL_GROUPS.filter((g) => (a.groups as unknown[]).includes(g))
        : [...MAIL_GROUPS],
      ...(smtp ? { smtp } : {}),
    });
  }
  return { strategy, accounts };
}

// ─── The console's form ─────────────────────────────────────────────

/** What the account form holds (the password only when one was typed). */
export interface MailAccountForm {
  label: string;
  enabled: boolean;
  limits: MailLimits;
  groups: MailGroup[];
  /** Console accounts only. */
  smtp?: {
    host: string;
    port: number;
    secure: boolean;
    user: string;
    /** Blank: keep the saved one. */
    pass: string;
    from: string;
  };
}

export interface FormProblem {
  field: string;
  message: string;
}

type Form = Record<string, unknown>;

const formText = (v: unknown) =>
  (Array.isArray(v)
    ? String(v[0] ?? '')
    : typeof v === 'string'
      ? v
      : ''
  ).trim();

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const HOST = /^(?=.{1,253}$)(?!-)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.?$/;
const IPV4 = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const FROM =
  /^(?:[^<>@]{0,120}<\s*[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+\s*>|[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+)$/;

function formLimit(
  form: Form,
  field: string,
  label: string,
  problems: FormProblem[],
): number | null {
  const raw = formText(form[field]).replace(/[,\s]/g, '');
  if (!raw || raw === '0') return null;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > MAX_LIMIT) {
    problems.push({
      field,
      message: `${label}: a whole number from 1 to ${MAX_LIMIT.toLocaleString('en-IN')}, or blank for no limit.`,
    });
    return null;
  }
  return n;
}

/** The kinds of email ticked on the form (`groups`, one value per box). */
function formGroups(form: Form): MailGroup[] {
  const raw = form.groups;
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  return MAIL_GROUPS.filter((g) => list.includes(g));
}

/**
 * Reads the account form. `kind` says which fields it has: a .env account's
 * form changes only its name, limits, kinds and whether it's active; a
 * console account's form has its SMTP settings too (`creating`: the
 * password is required).
 */
export function mailAccountFromForm(
  form: Form,
  kind: { source: 'env' } | { source: 'admin'; creating: boolean },
): { input: MailAccountForm; problems: FormProblem[] } {
  const problems: FormProblem[] = [];
  const label = formText(form.label);
  if (!label || label.length > 60 || CONTROL.test(label)) {
    problems.push({
      field: 'label',
      message: 'Name: 1 to 60 characters, so you can tell the accounts apart.',
    });
  }
  const limits: MailLimits = {
    perMinute: formLimit(form, 'perMinute', 'Per minute', problems),
    perHour: formLimit(form, 'perHour', 'Per hour', problems),
    perDay: formLimit(form, 'perDay', 'Per day', problems),
  };
  const groups = formGroups(form);
  if (groups.length === 0) {
    problems.push({
      field: 'groups',
      message:
        'Tick at least one kind of email. To stop an account sending, untick Active instead.',
    });
  }
  const input: MailAccountForm = {
    label: label.slice(0, 60),
    enabled:
      formText(form.enabled) === 'on' || formText(form.enabled) === 'true',
    limits,
    groups,
  };
  if (kind.source === 'env') return { input, problems };

  const host = formText(form.host).toLowerCase();
  if (!(HOST.test(host) || IPV4.test(host)) || /^\d+$/.test(host)) {
    problems.push({
      field: 'host',
      message:
        'Server: the SMTP host name only, like smtp.zoho.in (no https:// and no port).',
    });
  }
  const security = formText(form.security);
  const portRaw = formText(form.port) || (security === 'tls' ? '465' : '587');
  const port = Number(portRaw);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    problems.push({
      field: 'port',
      message: 'Port: a number such as 587 or 465.',
    });
  }
  const user = formText(form.user);
  if (!user || user.length > 320 || CONTROL.test(user)) {
    problems.push({
      field: 'user',
      message: 'User name: the account’s sign-in, usually its email address.',
    });
  }
  // A password may start or end with a space: kept as typed.
  const passRaw = form.pass;
  const pass = Array.isArray(passRaw)
    ? String(passRaw[0] ?? '')
    : typeof passRaw === 'string'
      ? passRaw
      : '';
  if (pass.length > 500 || /[\r\n]/.test(pass) || pass.includes('\u0000')) {
    problems.push({
      field: 'pass',
      message: 'Password: at most 500 characters, on one line.',
    });
  } else if (kind.creating && !pass) {
    problems.push({
      field: 'pass',
      message: 'Password: required for a new account.',
    });
  }
  const from = formText(form.from);
  if (from && (from.length > 200 || CONTROL.test(from) || !FROM.test(from))) {
    problems.push({
      field: 'from',
      message:
        'Sent as: an address, or a name and an address like StockVirtue <no-reply@stockvirtue.com>. Leave it blank to use SMTP_FROM.',
    });
  }
  input.smtp = {
    host,
    port: Number.isInteger(port) ? port : 587,
    secure: security === 'tls',
    user,
    pass,
    from,
  };
  return { input, problems };
}
