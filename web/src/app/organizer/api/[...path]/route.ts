import { NextResponse, type NextRequest } from 'next/server';
import { API_V1, clientFromHeaders } from '@/portal/backend';
import { organizerHeaders } from '@/organizer/server';
import {
  isSessionEnd,
  ORGANIZER_COOKIE,
  sessionCookieOptions,
} from '@/organizer/session';

/**
 * The organizer portal's only door to the API (backend-for-frontend). The
 * browser calls /organizer/api/organizer/...; this handler
 *  - accepts only same-origin calls carrying the portal's own header, so
 *    other sites can't drive it (on top of the SameSite=Strict cookie);
 *  - swaps the httpOnly session cookie for the API's x-organizer-session
 *    header and keeps the raw token out of every response body;
 *  - forwards nothing but /api/v1/organizer/... and never the browser's
 *    own headers.
 * The API checks the session and ownership on every call. A logo's bytes
 * (PUT organizer/profile/logo) pass through unchanged.
 */
export const dynamic = 'force-dynamic';

type Ctx = { params: Promise<{ path: string[] }> };

const SEGMENT = /^[A-Za-z0-9_-]{1,100}$/;
/** The largest request is a tournament with 5,000 characters of rules. */
const MAX_BODY_BYTES = 64 * 1024;
/** The organizer's logo, as an image. The API has the same limit. */
const LOGO_ROUTE = 'organizer/profile/logo';
const MAX_LOGO_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPE = /^image\/(jpeg|png|webp)$/;

function fail(status: number, message: string) {
  return NextResponse.json(
    { statusCode: status, message },
    { status, headers: { 'cache-control': 'no-store' } },
  );
}

/** Hosts a portal page may legitimately be served from. */
function allowedHosts(req: NextRequest): Set<string> {
  const hosts = new Set<string>();
  for (const h of [
    req.headers.get('host'),
    req.headers.get('x-forwarded-host'),
  ]) {
    if (h) hosts.add(h.split(',')[0].trim());
  }
  try {
    const site = new URL(process.env.NEXT_PUBLIC_SITE_URL ?? '');
    hosts.add(site.host);
    hosts.add(
      site.host.startsWith('www.') ? site.host.slice(4) : `www.${site.host}`,
    );
  } catch {
    // No configured site URL: the request's own host is the only one allowed.
  }
  return hosts;
}

function fromPortal(req: NextRequest): boolean {
  if (req.headers.get('x-sv-organizer') !== '1') return false;
  const fetchSite = req.headers.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin') return false;
  if (req.method === 'GET') return true;
  const origin = req.headers.get('origin');
  if (!origin) return false;
  try {
    return allowedHosts(req).has(new URL(origin).host);
  } catch {
    return false;
  }
}

function clearCookie(res: NextResponse) {
  res.cookies.set(ORGANIZER_COOKIE, '', {
    ...sessionCookieOptions(new Date(0)),
    maxAge: 0,
  });
}

async function handle(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (path[0] !== 'organizer' || !path.every((s) => SEGMENT.test(s))) {
    return fail(404, 'Not found.');
  }
  if (!fromPortal(req)) {
    return fail(403, 'This request did not come from the organizer portal.');
  }
  // Without the server key the API can't tell organizers apart by IP, so
  // every sign-in would share one rate limit. Refuse loudly instead.
  if (!process.env.SITE_ADMIN_KEY) {
    return fail(
      503,
      "The organizer portal isn't set up on this server yet (SITE_ADMIN_KEY is missing).",
    );
  }
  const route = path.join('/');
  const token = req.cookies.get(ORGANIZER_COOKIE)?.value;
  const logo = req.method === 'PUT';
  if (logo && route !== LOGO_ROUTE) return fail(404, 'Not found.');
  const hasBody = req.method !== 'GET' && req.method !== 'DELETE';
  const headers = organizerHeaders(
    token,
    clientFromHeaders(req.headers),
    hasBody && !logo,
  );
  let body: string | ArrayBuffer | undefined;
  if (logo) {
    // No session, no reason to take the file in.
    if (!token) {
      return NextResponse.json(
        {
          statusCode: 401,
          message: {
            message: 'Sign in to continue.',
            code: 'organizer_session_required',
          },
        },
        { status: 401, headers: { 'cache-control': 'no-store' } },
      );
    }
    const declared = Number(req.headers.get('content-length'));
    if (!Number.isFinite(declared) || declared <= 0) {
      return fail(411, 'Send the file with its size.');
    }
    if (declared > MAX_LOGO_BYTES) {
      return fail(413, 'A logo can be up to 5 MB.');
    }
    const type = (req.headers.get('content-type') ?? '').toLowerCase();
    if (!IMAGE_TYPE.test(type)) {
      return fail(415, 'Upload a JPEG, PNG or WebP picture of your logo.');
    }
    body = await req.arrayBuffer();
    if (body.byteLength !== declared) {
      return fail(400, 'The upload was cut short. Try again.');
    }
    headers['content-type'] = type;
  } else {
    if (Number(req.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
      return fail(413, 'That request is too large.');
    }
    body = hasBody ? await req.text() : undefined;
    if (body && body.length > MAX_BODY_BYTES) {
      return fail(413, 'That request is too large.');
    }
  }

  let upstream: Response;
  try {
    upstream = await fetch(`${API_V1}/${route}${req.nextUrl.search}`, {
      method: req.method,
      headers,
      body: body || undefined,
      cache: 'no-store',
      signal: AbortSignal.timeout(logo ? 60_000 : 20_000),
    });
  } catch {
    return fail(
      502,
      "StockVirtue isn't reachable right now. Try again in a minute.",
    );
  }

  const text = await upstream.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    return fail(502, 'StockVirtue sent an unreadable reply.');
  }

  // Signing in: keep the token in the httpOnly cookie, never in the page.
  if (route === 'organizer/auth/verify' && upstream.ok) {
    const { token: newToken, ...rest } = data as {
      token: string;
      expiresAt: string;
    };
    const res = NextResponse.json(rest, {
      headers: { 'cache-control': 'no-store' },
    });
    res.cookies.set(
      ORGANIZER_COOKIE,
      newToken,
      sessionCookieOptions(new Date(rest.expiresAt)),
    );
    return res;
  }

  const res =
    upstream.status === 204 || upstream.status === 205
      ? new NextResponse(null, {
          status: upstream.status,
          headers: { 'cache-control': 'no-store' },
        })
      : NextResponse.json(data, {
          status: upstream.status,
          headers: { 'cache-control': 'no-store' },
        });
  const code = (data as { message?: { code?: unknown } } | null)?.message
    ?.code;
  // Signing out, a dead session, or a new password (every session ends).
  if (
    route === 'organizer/auth/logout' ||
    (route === 'organizer/auth/password/set' && upstream.ok) ||
    isSessionEnd(code)
  ) {
    clearCookie(res);
  }
  return res;
}

export {
  handle as GET,
  handle as POST,
  handle as PATCH,
  handle as PUT,
  handle as DELETE,
};
