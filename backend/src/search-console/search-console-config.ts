import { createPrivateKey } from 'node:crypto';
import type { Prisma } from '@prisma/client';

/**
 * Google Search Console: whether Google has indexed each published story,
 * from its URL Inspection API. The setup (property, service account key,
 * daily limit) lives in one site_config row with the key sealed; how the
 * checks are going lives in another, written by the worker, so a check never
 * bumps the setup's version under someone editing it.
 */
export const SEARCH_CONSOLE_KEY = 'search_console.setup';
export const SEARCH_CONSOLE_STATUS_KEY = 'search_console.status';

/** Google answers 2,000 inspections a day per property (and 600 a minute). */
export const GOOGLE_DAILY_QUOTA = 2000;
export const DEFAULT_DAILY_LIMIT = 500;

/**
 * The verdict kept for a story the sweep sets aside: it asks search engines
 * not to index it, or names another page as the original.
 */
export const NOT_OFFERED = 'NOT_OFFERED';

/**
 * Stories Google hasn't answered about yet: never checked, or every check
 * failed. Stories set aside (NOT_OFFERED) aren't waiting for an answer.
 */
export const UNCHECKED_WHERE: Prisma.NewsArticleWhereInput = {
  OR: [
    { indexStatus: { is: null } },
    { indexStatus: { is: { indexed: null, error: { not: null } } } },
  ],
};

/** Read-only access: the key can look at Search Console data, never change it. */
export const SEARCH_CONSOLE_SCOPE =
  'https://www.googleapis.com/auth/webmasters.readonly';

export interface SearchConsoleSetup {
  /** "sc-domain:example.com" (Domain property) or "https://example.com/" (URL prefix). */
  property: string;
  /** The service account, added as a user of the property in Search Console. */
  clientEmail: string;
  /** Its private key (PEM), sealed ('search-console'). */
  privateKey: string;
  privateKeyId: string;
  /** The worker checks stories by itself. */
  enabled: boolean;
  /** Most inspections a day, at most GOOGLE_DAILY_QUOTA. */
  dailyLimit: number;
}

export interface SearchConsoleStatus {
  /** Why checks stopped: something in the setup needs fixing. */
  problem: string | null;
  problemAt: string | null;
  /** Google's limit was reached: checks wait until then. */
  pausedUntil: string | null;
  /** When Google last answered. */
  lastOkAt: string | null;
}

const obj = (v: unknown): Record<string, unknown> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const when = (v: unknown): string | null =>
  typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? v : null;

export function emptySetup(): SearchConsoleSetup {
  return {
    property: '',
    clientEmail: '',
    privateKey: '',
    privateKeyId: '',
    enabled: false,
    dailyLimit: DEFAULT_DAILY_LIMIT,
  };
}

export function readSetup(stored: unknown): SearchConsoleSetup {
  const s = obj(stored);
  const limit = typeof s.dailyLimit === 'number' ? s.dailyLimit : NaN;
  return {
    property: str(s.property),
    clientEmail: str(s.clientEmail),
    privateKey: str(s.privateKey),
    privateKeyId: str(s.privateKeyId),
    enabled: s.enabled === true,
    dailyLimit: Number.isInteger(limit)
      ? Math.min(GOOGLE_DAILY_QUOTA, Math.max(1, limit))
      : DEFAULT_DAILY_LIMIT,
  };
}

export function readStatus(stored: unknown): SearchConsoleStatus {
  const s = obj(stored);
  return {
    problem: str(s.problem) || null,
    problemAt: when(s.problemAt),
    pausedUntil: when(s.pausedUntil),
    lastOkAt: when(s.lastOkAt),
  };
}

/**
 * A property as Search Console names it: "sc-domain:example.com" for a
 * Domain property, or a URL prefix ending in "/". A bare domain is a Domain
 * property. Blank stays blank; null = not a property.
 */
export function normaliseProperty(input: string): string | null {
  const v = input.trim();
  if (!v) return '';
  const domain = /^(?:sc-domain:)?([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i.exec(v);
  if (domain) return `sc-domain:${domain[1].toLowerCase()}`;
  let url: URL;
  try {
    url = new URL(v);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (url.search || url.hash || url.username || url.password) return null;
  const path = url.pathname.endsWith('/') ? url.pathname : `${url.pathname}/`;
  return `${url.protocol}//${url.host.toLowerCase()}${path}`;
}

/** Whether a page belongs to the property: Google refuses to inspect others. */
export function propertyCovers(property: string, pageUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(pageUrl);
  } catch {
    return false;
  }
  if (property.startsWith('sc-domain:')) {
    const domain = property.slice('sc-domain:'.length);
    const host = url.hostname.toLowerCase();
    return host === domain || host.endsWith(`.${domain}`);
  }
  return url.href.startsWith(property);
}

export interface ServiceAccountKey {
  clientEmail: string;
  /** PEM. */
  privateKey: string;
  privateKeyId: string;
}

/**
 * The service account in the JSON key file Google Cloud downloads (Service
 * accounts › Keys › Add key › JSON), or why the pasted text isn't one.
 */
export function readKeyFile(
  text: string,
): { key: ServiceAccountKey } | { problem: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { problem: 'Paste the whole JSON key file, from { to }.' };
  }
  const o = obj(data);
  if (o.type !== 'service_account') {
    return {
      problem:
        'This isn’t a service account key. In Google Cloud, open the service account, then Keys › Add key › Create new key › JSON, and paste that file.',
    };
  }
  const clientEmail = str(o.client_email).trim();
  const privateKey = str(o.private_key);
  if (
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(clientEmail) ||
    !privateKey.includes('PRIVATE KEY')
  ) {
    return {
      problem:
        'The key file has no client_email or private_key. Paste the whole file.',
    };
  }
  try {
    createPrivateKey(privateKey);
  } catch {
    return {
      problem:
        'The key file’s private key can’t be read. Download a new JSON key and paste it.',
    };
  }
  return {
    key: {
      clientEmail,
      privateKey,
      privateKeyId: str(o.private_key_id).trim(),
    },
  };
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** A new story waits this long before its first check: Google needs time to crawl it. */
export const FIRST_CHECK_AFTER_MS = HOUR;

/** A setup problem pauses the sweep; it tries again after this, in case it was fixed in Google. */
export const PROBLEM_RETRY_MS = 6 * HOUR;

/** Google's limit reached: the sweep waits this long. */
export const QUOTA_PAUSE_MS = HOUR;

/**
 * When to ask Google about a story again. Indexed: in 30 days, as indexed
 * stories rarely drop out. Not yet: often while the story is new, since
 * Google decides within days, then less and less.
 */
export function nextCheckAfter(
  indexed: boolean,
  publishedAt: Date,
  now: Date,
): Date {
  if (indexed) return new Date(now.getTime() + 30 * DAY);
  const age = now.getTime() - publishedAt.getTime();
  const wait =
    age < 6 * HOUR
      ? 2 * HOUR
      : age < 2 * DAY
        ? 6 * HOUR
        : age < 7 * DAY
          ? DAY
          : age < 30 * DAY
            ? 3 * DAY
            : 14 * DAY;
  return new Date(now.getTime() + wait);
}

/** After a failed check: an hour, doubling with each failure in a row, at most a day. */
export function retryAfter(failures: number, now: Date): Date {
  const wait = Math.min(
    DAY,
    HOUR * 2 ** Math.max(0, Math.min(failures, 10) - 1),
  );
  return new Date(now.getTime() + wait);
}

/** Checks per sweep (every 10 minutes): the day's limit spread over the day. */
export function perSweep(dailyLimit: number): number {
  return Math.min(25, Math.max(1, Math.ceil(dailyLimit / 144)));
}

/** Google's quota day: the date in California (it resets at midnight Pacific time). */
export function quotaDay(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Los_Angeles',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
