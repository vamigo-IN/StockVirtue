import { ApiError } from '@/portal/api';
import { isSessionEnd } from './session';

export { ApiError };

/** One field's problem, from the API's check of the tournament form. */
export interface FieldProblem {
  field: string;
  message: string;
}

/**
 * The API wraps errors as { statusCode, message } where message is a string,
 * a validation list, or { message, code } / { message, problems }.
 */
function readError(body: unknown, status: number) {
  let msg: unknown = (body as { message?: unknown } | null)?.message;
  let code: string | undefined;
  if (msg && typeof msg === 'object' && !Array.isArray(msg)) {
    const inner = msg as { message?: unknown; code?: unknown };
    code = typeof inner.code === 'string' ? inner.code : undefined;
    msg = inner.message;
  }
  if (Array.isArray(msg)) msg = msg[0];
  if (typeof msg === 'string' && msg.trim()) return { message: msg, code };
  if (status === 429) {
    return { message: 'Too many requests. Wait a moment and try again.', code };
  }
  if (status >= 500) {
    return {
      message: 'Something went wrong on our side. Try again in a moment.',
      code,
    };
  }
  return { message: `The request failed (${status}).`, code };
}

/** The per-field problems in a failed save, if the API sent any. */
export function problemsOf(err: unknown): FieldProblem[] {
  if (!(err instanceof ApiError)) return [];
  const inner = (err.body as { message?: { problems?: unknown } } | null)
    ?.message?.problems;
  if (!Array.isArray(inner)) return [];
  return inner.filter(
    (p): p is FieldProblem =>
      !!p &&
      typeof (p as FieldProblem).field === 'string' &&
      typeof (p as FieldProblem).message === 'string',
  );
}

let leaving = false;

/** The session is over: back to sign-in, then return to this page. */
function endSession(code: string) {
  if (leaving || typeof window === 'undefined') return;
  leaving = true;
  const next = window.location.pathname + window.location.search;
  window.location.assign(
    `/organizer/login?${new URLSearchParams({ reason: code, next }).toString()}`,
  );
}

/**
 * Calls the organizer API through this website's server (the BFF at
 * /organizer/api), which adds the session from its httpOnly cookie.
 */
export async function orgApi<T>(
  path: string,
  opts: {
    method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE';
    body?: unknown;
    /** A picture to send as it is (the logo), instead of a JSON body. */
    upload?: Blob;
    /** Sign-in pages handle session errors themselves. */
    signInFlow?: boolean;
  } = {},
): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/organizer/api/${path}`, {
      method: opts.method ?? 'GET',
      headers: {
        'x-sv-organizer': '1',
        ...(opts.upload
          ? { 'content-type': opts.upload.type }
          : opts.body !== undefined
            ? { 'content-type': 'application/json' }
            : {}),
      },
      body:
        opts.upload ??
        (opts.body !== undefined ? JSON.stringify(opts.body) : undefined),
      cache: 'no-store',
      credentials: 'same-origin',
    });
  } catch {
    throw new ApiError(
      0,
      "Couldn't reach StockVirtue. Check your connection and try again.",
    );
  }
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const { message, code } = readError(data, res.status);
    if (isSessionEnd(code) && !opts.signInFlow) endSession(code);
    throw new ApiError(res.status, message, code, data);
  }
  return data as T;
}

export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  return 'Something went wrong. Try again.';
}
