import type { RateBucket } from './smartapi.rate-limiter';

/// Several Angel One SmartAPI accounts can serve the market data (owner,
/// 9 Dec 2026). Angel One counts its limits per account (client code), so
/// each account has its own pacing, pauses and session.
///
/// - The account in the server's .env (SMARTAPI_KEY, SMARTAPI_CLIENT_CODE,
///   SMARTAPI_PIN, SMARTAPI_TOTP_SECRET) is always one of them, so nothing
///   changes until more are added.
/// - More can be set in the .env as numbered sets (SMARTAPI_KEY1,
///   SMARTAPI_CLIENT_CODE1, SMARTAPI_PIN1, SMARTAPI_TOTP_SECRET1, then …2)
///   or added in the admin console (SmartAPI accounts), where each account's
///   order and the calls it serves are set, and how one is picked.
///
/// The rules here are pure (no I/O).

// ─── What an account serves ("service-wise") ────────────────────────

export type BrokerService =
  'quotes' | 'candles' | 'marketData' | 'margin' | 'feed' | 'website';

export const BROKER_SERVICES: readonly BrokerService[] = [
  'quotes',
  'candles',
  'marketData',
  'margin',
  'feed',
  'website',
];

export const BROKER_SERVICE_INFO: Record<
  BrokerService,
  { title: string; hint: string }
> = {
  quotes: {
    title: 'Prices and quotes',
    hint: 'LTP and quote calls: portfolio, watchlists, orders, the home lists.',
  },
  candles: {
    title: 'Charts',
    hint: 'Historical candles, with open interest for F&O.',
  },
  marketData: {
    title: 'F&O data',
    hint: 'Gainers and losers, OI build-up, put-call ratio, option greeks.',
  },
  margin: {
    title: 'Margins',
    hint: 'Margin previews for F&O orders.',
  },
  feed: {
    title: 'Live price feed',
    hint: 'The live price stream (WebSocket). One account carries it at a time; the next one takes over if it can’t.',
  },
  website: {
    title: 'Website pages',
    hint: 'Calls made for the public website’s market pages.',
  },
};

/** The service a kind of REST call belongs to (null: the login, every account's own). */
export function serviceOfBucket(bucket: RateBucket): BrokerService | null {
  switch (bucket) {
    case 'ltp':
    case 'quote':
      return 'quotes';
    case 'candles':
      return 'candles';
    case 'marketData':
      return 'marketData';
    case 'margin':
      return 'margin';
    default:
      return null;
  }
}

// ─── How an account is picked ───────────────────────────────────────

export type BrokerStrategy = 'failover' | 'round-robin' | 'least-used';

export const BROKER_STRATEGIES: readonly BrokerStrategy[] = [
  'failover',
  'round-robin',
  'least-used',
];

export const BROKER_STRATEGY_INFO: Record<
  BrokerStrategy,
  { title: string; hint: string }
> = {
  failover: {
    title: 'In order (failover)',
    hint: 'Calls go to the first account in the list. When its limits are full for the moment, or Angel One refuses it, the next account takes the call.',
  },
  'round-robin': {
    title: 'Take turns (round robin)',
    hint: 'Calls go to each account in turn.',
  },
  'least-used': {
    title: 'Most room left (least used)',
    hint: 'Each call goes to the account with the most of its hourly allowance left for that kind of call.',
  },
};

/** A wait up to this long counts as "now" when accounts are compared. */
export const SOON_MS = 250;

/** One account as a candidate for a call. */
export interface BrokerCandidate<T> {
  account: T;
  /** Its place in the list. */
  index: number;
  /** How long the call would wait for its slot (null: it can't take it now). */
  waitMs: number | null;
  /** Calls its hourly allowance would let start at once (null: no hourly cap). */
  hourLeft: number | null;
}

/**
 * The order to try accounts for one call. Accounts that can start it now
 * (within SOON_MS) come first, ordered by the strategy: in list order,
 * from the round-robin turn on, or by most hourly allowance left. Then
 * those that would have to wait, shortest wait first. Accounts that can't
 * take it now go last (they refuse at once, saying when to try again).
 */
export function brokerPickOrder<T>(
  candidates: BrokerCandidate<T>[],
  strategy: BrokerStrategy,
  turn: number,
): T[] {
  const soon = candidates.filter(
    (c) => c.waitMs !== null && c.waitMs <= SOON_MS,
  );
  const later = candidates
    .filter((c) => c.waitMs !== null && c.waitMs > SOON_MS)
    .sort((a, b) => a.waitMs! - b.waitMs! || a.index - b.index);
  const blocked = candidates.filter((c) => c.waitMs === null);
  let first = soon;
  if (strategy === 'round-robin' && soon.length > 1) {
    const start = ((turn % soon.length) + soon.length) % soon.length;
    first = [...soon.slice(start), ...soon.slice(0, start)];
  } else if (strategy === 'least-used') {
    const left = (c: BrokerCandidate<T>) =>
      c.hourLeft ?? Number.POSITIVE_INFINITY;
    first = [...soon].sort((a, b) => left(b) - left(a) || a.index - b.index);
  }
  return [...first, ...later, ...blocked].map((c) => c.account);
}

// ─── Accounts ───────────────────────────────────────────────────────

/** What signing in to an account takes. */
export interface BrokerCredentials {
  apiKey: string;
  clientCode: string;
  /** The account's PIN (MPIN). */
  pin: string;
  /** The base32 secret behind its authenticator codes. */
  totpSecret: string;
}

/** An account added in the console, as saved: everything but the client code sealed. */
export interface StoredBrokerCredentials {
  clientCode: string;
  apiKeySealed: string;
  pinSealed: string;
  totpSealed: string;
}

export interface StoredBrokerAccount {
  /** "env-0" (SMARTAPI_*), "env-1" (SMARTAPI_*1), or a uuid for one added here. */
  id: string;
  label: string;
  enabled: boolean;
  services: BrokerService[];
  /** Accounts added in the console only. */
  creds?: StoredBrokerCredentials;
}

export interface BrokerAccountsDoc {
  strategy: BrokerStrategy;
  accounts: StoredBrokerAccount[];
}

export const EMPTY_BROKER_DOC: BrokerAccountsDoc = {
  strategy: 'failover',
  accounts: [],
};

/** An account as the service and the console see it. */
export interface BrokerAccountInfo {
  id: string;
  label: string;
  source: 'env' | 'admin';
  /** For a .env account: 0 for SMARTAPI_*, n for SMARTAPI_*n. */
  slot: number | null;
  enabled: boolean;
  services: BrokerService[];
  /** Shown (masked) so the accounts can be told apart; null when not known. */
  clientCode: string | null;
  /** Null when it can't sign in (see `problem`). */
  creds: BrokerCredentials | null;
  problem: string | null;
}

export const envBrokerId = (slot: number) => `env-${slot}`;

export function brokerSlotOf(id: string): number | null {
  const m = /^env-(\d{1,2})$/.exec(id);
  return m ? Number(m[1]) : null;
}

/** The default account's id: the .env's SMARTAPI_* set. */
export const PRIMARY_BROKER_ID = envBrokerId(0);

const BROKER_PARTS = ['KEY', 'CLIENT_CODE', 'PIN', 'TOTP_SECRET'] as const;
type BrokerPart = (typeof BROKER_PARTS)[number];

/** SMARTAPI_KEY (slot 0) or SMARTAPI_KEY2 (slot 2). */
export function brokerVar(part: BrokerPart, slot: number): string {
  return `SMARTAPI_${part}${slot === 0 ? '' : slot}`;
}

/** An account set in the server's .env. */
export interface EnvBrokerAccount {
  slot: number;
  /** What's known even when it can't sign in. */
  apiKey: string;
  clientCode: string;
  creds: BrokerCredentials | null;
  missing: string[];
}

function envSet(
  slot: number,
  get: (part: BrokerPart) => string,
): EnvBrokerAccount {
  const values = {
    apiKey: get('KEY'),
    clientCode: get('CLIENT_CODE'),
    pin: get('PIN'),
    totpSecret: get('TOTP_SECRET'),
  };
  const missing = BROKER_PARTS.filter((p) => !get(p)).map((p) =>
    brokerVar(p, slot),
  );
  return {
    slot,
    apiKey: values.apiKey,
    clientCode: values.clientCode,
    creds: missing.length === 0 ? values : null,
    missing,
  };
}

/** The default .env account (slot 0), from the SmartAPI config. */
export function envDefaultBroker(cfg: {
  apiKey?: string;
  clientCode?: string;
  pin?: string;
  totpSecret?: string;
}): EnvBrokerAccount | null {
  const parts: Record<BrokerPart, string> = {
    KEY: (cfg.apiKey ?? '').trim(),
    CLIENT_CODE: (cfg.clientCode ?? '').trim(),
    PIN: (cfg.pin ?? '').trim(),
    TOTP_SECRET: (cfg.totpSecret ?? '').trim(),
  };
  if (!parts.KEY && !parts.CLIENT_CODE) return null;
  return envSet(0, (p) => parts[p]);
}

/** The numbered SmartAPI sets in the environment (SMARTAPI_KEY1… up to 99). */
export function numberedBrokerAccounts(
  env: Record<string, string | undefined>,
): EnvBrokerAccount[] {
  const slots = new Set<number>();
  for (const key of Object.keys(env)) {
    const m = /^SMARTAPI_(KEY|CLIENT_CODE|PIN|TOTP_SECRET)([1-9]\d?)$/.exec(
      key,
    );
    if (m && (env[key] ?? '').trim()) slots.add(Number(m[2]));
  }
  return [...slots]
    .sort((a, b) => a - b)
    .map((slot) => envSet(slot, (p) => (env[brokerVar(p, slot)] ?? '').trim()));
}

export function envBrokerLabel(slot: number): string {
  return slot === 0 ? 'Server .env' : `Server .env set ${slot}`;
}

/** "A1•••89": enough to tell accounts apart. */
export function maskClientCode(code: string | null): string {
  if (!code) return '—';
  if (code.length <= 4) return `${code[0]}•••`;
  return `${code.slice(0, 2)}•••${code.slice(-2)}`;
}

export const UNREADABLE_BROKER =
  'Its saved keys can’t be read (the server’s encryption key changed). Edit it and enter them again.';

/**
 * The accounts in order: the saved list, with each .env account's keys
 * from the environment, then any .env account not saved yet (the default
 * first). `open` unseals a saved key and throws when it can't.
 */
export function mergeBrokerAccounts(
  doc: BrokerAccountsDoc,
  env: EnvBrokerAccount[],
  open: (sealed: string) => string,
): BrokerAccountInfo[] {
  const out: BrokerAccountInfo[] = [];
  const seen = new Set<string>();
  for (const stored of doc.accounts) {
    if (seen.has(stored.id)) continue;
    const slot = brokerSlotOf(stored.id);
    const base = {
      id: stored.id,
      label: stored.label,
      enabled: stored.enabled,
      services: stored.services,
    };
    if (slot !== null) {
      seen.add(stored.id);
      const set = env.find((e) => e.slot === slot);
      out.push({
        ...base,
        source: 'env',
        slot,
        clientCode: set?.clientCode || null,
        creds: set?.creds ?? null,
        problem: !set
          ? `Not in the server’s .env any more (${brokerVar('KEY', slot)}).`
          : set.creds
            ? null
            : `Missing in the server’s .env: ${set.missing.join(', ')}.`,
      });
      continue;
    }
    if (!stored.creds) continue;
    seen.add(stored.id);
    let creds: BrokerCredentials | null;
    try {
      creds = {
        apiKey: open(stored.creds.apiKeySealed),
        clientCode: stored.creds.clientCode,
        pin: open(stored.creds.pinSealed),
        totpSecret: open(stored.creds.totpSealed),
      };
    } catch {
      creds = null;
    }
    out.push({
      ...base,
      source: 'admin',
      slot: null,
      clientCode: stored.creds.clientCode,
      creds,
      problem: creds ? null : UNREADABLE_BROKER,
    });
  }
  for (const set of env) {
    const id = envBrokerId(set.slot);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({
      id,
      label: envBrokerLabel(set.slot),
      source: 'env',
      slot: set.slot,
      enabled: true,
      services: [...BROKER_SERVICES],
      clientCode: set.clientCode || null,
      creds: set.creds,
      problem: set.creds
        ? null
        : `Missing in the server’s .env: ${set.missing.join(', ')}.`,
    });
  }
  return out;
}

/** The saved list with an entry for every .env account (added at the end). */
export function withEnvBrokerEntries(
  doc: BrokerAccountsDoc,
  env: EnvBrokerAccount[],
): BrokerAccountsDoc {
  const have = new Set(doc.accounts.map((a) => a.id));
  const added: StoredBrokerAccount[] = env
    .filter((e) => !have.has(envBrokerId(e.slot)))
    .map((e) => ({
      id: envBrokerId(e.slot),
      label: envBrokerLabel(e.slot),
      enabled: true,
      services: [...BROKER_SERVICES],
    }));
  return added.length === 0
    ? doc
    : { ...doc, accounts: [...doc.accounts, ...added] };
}

/** The saved list as stored, tolerating anything malformed (it's dropped). */
export function parseBrokerAccountsDoc(value: unknown): BrokerAccountsDoc {
  const v = (value ?? {}) as { strategy?: unknown; accounts?: unknown };
  const strategy = (BROKER_STRATEGIES as readonly unknown[]).includes(
    v.strategy,
  )
    ? (v.strategy as BrokerStrategy)
    : 'failover';
  const accounts: StoredBrokerAccount[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(v.accounts) ? v.accounts : []) {
    const a = (raw ?? {}) as Record<string, unknown>;
    const id = typeof a.id === 'string' ? a.id : '';
    if (!id || seen.has(id) || id.length > 64) continue;
    const env = brokerSlotOf(id) !== null;
    const c = (a.creds ?? null) as Record<string, unknown> | null;
    const creds: StoredBrokerCredentials | undefined =
      !env &&
      c &&
      typeof c.clientCode === 'string' &&
      typeof c.apiKeySealed === 'string' &&
      typeof c.pinSealed === 'string' &&
      typeof c.totpSealed === 'string'
        ? {
            clientCode: c.clientCode,
            apiKeySealed: c.apiKeySealed,
            pinSealed: c.pinSealed,
            totpSealed: c.totpSealed,
          }
        : undefined;
    if (!env && !creds) continue;
    seen.add(id);
    accounts.push({
      id,
      label:
        typeof a.label === 'string' && a.label.trim()
          ? a.label.trim().slice(0, 60)
          : env
            ? envBrokerLabel(brokerSlotOf(id) ?? 0)
            : 'SmartAPI account',
      enabled: a.enabled !== false,
      services: Array.isArray(a.services)
        ? BROKER_SERVICES.filter((s) => (a.services as unknown[]).includes(s))
        : [...BROKER_SERVICES],
      ...(creds ? { creds } : {}),
    });
  }
  return { strategy, accounts };
}

// ─── The console's form ─────────────────────────────────────────────

export interface BrokerAccountForm {
  label: string;
  enabled: boolean;
  services: BrokerService[];
  /** Console accounts only; a blank secret keeps the saved one. */
  creds?: {
    clientCode: string;
    apiKey: string;
    pin: string;
    totpSecret: string;
  };
}

export interface BrokerFormProblem {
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

/** A TOTP secret as typed: spaces and dashes dropped, upper case. */
export function cleanTotpSecret(raw: string): string {
  return raw.replace(/[\s-]/g, '').toUpperCase().replace(/=+$/, '');
}

/**
 * Reads the account form. A .env account's form changes only its name,
 * services and whether it's active; a console account's has its keys too
 * (`creating`: all of them required; otherwise a blank one is kept).
 */
export function brokerAccountFromForm(
  form: Form,
  kind: { source: 'env' } | { source: 'admin'; creating: boolean },
): { input: BrokerAccountForm; problems: BrokerFormProblem[] } {
  const problems: BrokerFormProblem[] = [];
  const label = formText(form.label);
  if (!label || label.length > 60 || CONTROL.test(label)) {
    problems.push({
      field: 'label',
      message: 'Name: 1 to 60 characters, so you can tell the accounts apart.',
    });
  }
  const raw = form.services;
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const services = BROKER_SERVICES.filter((s) => list.includes(s));
  if (services.length === 0) {
    problems.push({
      field: 'services',
      message:
        'Tick at least one kind of call. To stop using an account, untick Active instead.',
    });
  }
  const input: BrokerAccountForm = {
    label: label.slice(0, 60),
    enabled:
      formText(form.enabled) === 'on' || formText(form.enabled) === 'true',
    services,
  };
  if (kind.source === 'env') return { input, problems };

  const creating = kind.creating;
  const clientCode = formText(form.clientCode).toUpperCase();
  if (!/^[A-Z0-9]{2,20}$/.test(clientCode)) {
    problems.push({
      field: 'clientCode',
      message: 'Client code: the Angel One client ID, letters and digits only.',
    });
  }
  const apiKey = formText(form.apiKey);
  if (apiKey ? !/^[A-Za-z0-9_-]{4,64}$/.test(apiKey) : creating) {
    problems.push({
      field: 'apiKey',
      message: 'API key: the SmartAPI app’s key, letters and digits.',
    });
  }
  const pin = formText(form.pin);
  if (pin ? !/^\d{4,8}$/.test(pin) : creating) {
    problems.push({
      field: 'pin',
      message: 'PIN: the account’s 4-digit PIN (MPIN).',
    });
  }
  const totpSecret = cleanTotpSecret(formText(form.totpSecret));
  if (totpSecret ? !/^[A-Z2-7]{16,128}$/.test(totpSecret) : creating) {
    problems.push({
      field: 'totpSecret',
      message:
        'TOTP secret: the code shown when you enabled TOTP for SmartAPI (letters A–Z and digits 2–7), not a 6-digit code.',
    });
  }
  input.creds = { clientCode, apiKey, pin, totpSecret };
  return { input, problems };
}
