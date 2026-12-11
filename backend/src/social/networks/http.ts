/**
 * The one way the social clients talk to the networks: fetch with a
 * timeout, the answer read as JSON when it is JSON, and failures sorted
 * into what the posting sweep does about them.
 */

export type FetchFn = typeof fetch;

/**
 * - auth: the network no longer accepts the account's sign-in (expired,
 *   revoked, a permission missing): it must be connected again.
 * - rate: too many posts or calls for now: try again later.
 * - temporary: the network (or the way to it) is having trouble: try again.
 * - rejected: the network refused this post: trying again won't help.
 */
export type SocialErrorKind = 'auth' | 'rate' | 'temporary' | 'rejected';

export class SocialApiError extends Error {
  constructor(
    message: string,
    readonly kind: SocialErrorKind,
    readonly status: number | null = null,
    /** When the network said how long to wait. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'SocialApiError';
  }
}

export interface HttpAnswer {
  status: number;
  ok: boolean;
  headers: Headers;
  /** The body as JSON, or null when it isn't JSON. */
  json: unknown;
  text: string;
}

export interface HttpRequest {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  /** Sent as application/x-www-form-urlencoded (undefined values left out). */
  form?: Record<string, string | undefined>;
  /** Sent as application/json. */
  json?: unknown;
  /** Raw bytes (an image upload). */
  bytes?: Uint8Array;
  timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 20_000;
/// Pictures fetched to upload (LinkedIn thumbnails) are at most this big.
const MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024;
const USER_AGENT = 'StockVirtue-Newsroom/1.0';

/** The host of an address, for messages (never the whole URL: some carry tokens). */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the network';
  }
}

export class SocialHttp {
  constructor(readonly fetchFn: FetchFn = (...a) => fetch(...a)) {}

  async request(url: string, req: HttpRequest = {}): Promise<HttpAnswer> {
    const headers: Record<string, string> = {
      accept: 'application/json',
      'user-agent': USER_AGENT,
      ...req.headers,
    };
    let body: BodyInit | undefined;
    if (req.form) {
      const params = new URLSearchParams();
      for (const [k, v] of Object.entries(req.form)) {
        if (v !== undefined) params.set(k, v);
      }
      body = params.toString();
      headers['content-type'] = 'application/x-www-form-urlencoded';
    } else if (req.json !== undefined) {
      body = JSON.stringify(req.json);
      headers['content-type'] = 'application/json';
    } else if (req.bytes) {
      body = req.bytes as unknown as BodyInit;
    }
    let res: Response;
    try {
      res = await this.fetchFn(url, {
        method: req.method ?? (body !== undefined ? 'POST' : 'GET'),
        headers,
        body,
        redirect: 'follow',
        signal: AbortSignal.timeout(req.timeoutMs ?? DEFAULT_TIMEOUT_MS),
      });
    } catch (err) {
      throw new SocialApiError(
        `Couldn’t reach ${hostOf(url)} (${reason(err)}).`,
        'temporary',
      );
    }
    let text = '';
    try {
      text = await res.text();
    } catch {
      // A body that breaks off: the status still says what happened.
    }
    let json: unknown = null;
    if (text) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return { status: res.status, ok: res.ok, headers: res.headers, json, text };
  }

  /** A file's bytes (a share picture to upload), or null when it can't be had. */
  async download(url: string): Promise<{ bytes: Buffer; type: string } | null> {
    try {
      const res = await this.fetchFn(url, {
        headers: { 'user-agent': USER_AGENT },
        redirect: 'follow',
        signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
      });
      if (!res.ok) return null;
      const bytes = Buffer.from(await res.arrayBuffer());
      if (bytes.length === 0 || bytes.length > MAX_DOWNLOAD_BYTES) return null;
      return {
        bytes,
        type: res.headers.get('content-type') ?? 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }
}

function reason(err: unknown): string {
  const e = err as {
    name?: string;
    message?: string;
    cause?: { code?: string };
  };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError')
    return 'timed out';
  return e?.cause?.code ?? e?.message ?? 'network error';
}

/** What a plain HTTP status means for a post. */
export function kindForStatus(status: number): SocialErrorKind {
  if (status === 401) return 'auth';
  if (status === 429) return 'rate';
  if (status >= 500 || status === 408) return 'temporary';
  return 'rejected';
}

/** Retry-After (seconds or a date) in milliseconds. */
export function retryAfterMs(headers: Headers): number | null {
  const v = headers.get('retry-after');
  if (!v) return null;
  const secs = Number(v);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(v);
  return Number.isNaN(at) ? null : Math.max(0, at - Date.now());
}

/** A message from a network's error body, cut to a sensible length. */
export function clip(message: string, max = 300): string {
  const one = message.replace(/\s+/g, ' ').trim();
  return one.length > max ? `${one.slice(0, max - 1)}…` : one;
}

/** Field of an unknown JSON value. */
export const field = (v: unknown, key: string): unknown =>
  v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined;

export const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** An id the network may send as a number or a string. */
export const idText = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : '';

/** Seconds from now as a date (an `expires_in`). */
export function expiresIn(v: unknown, now = Date.now()): Date | null {
  const secs = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(secs) && secs > 0 ? new Date(now + secs * 1000) : null;
}

/** Wait (tests pass a fake). */
export type Sleep = (ms: number) => Promise<void>;
export const realSleep: Sleep = (ms) =>
  new Promise((resolve) => setTimeout(resolve, ms));
