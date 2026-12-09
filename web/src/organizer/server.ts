import 'server-only';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { API_V1, clientFromHeaders, type ClientInfo } from '@/portal/backend';
import { isSessionEnd, ORGANIZER_COOKIE, ORGANIZER_HOME } from './session';
import type { OrganizerMe } from './types';

/**
 * Headers for the organizer API: the website's server key (so the API trusts
 * the browser's IP and user agent passed along) and the organizer session.
 */
export function organizerHeaders(
  token: string | undefined,
  client: ClientInfo,
  json: boolean,
): Record<string, string> {
  const h: Record<string, string> = {
    accept: 'application/json',
    'x-site-admin-key': process.env.SITE_ADMIN_KEY ?? '',
  };
  if (json) h['content-type'] = 'application/json';
  if (token) h['x-organizer-session'] = token;
  if (client.ip) h['x-client-ip'] = client.ip.slice(0, 64);
  if (client.userAgent) {
    h['x-client-user-agent'] = client.userAgent.slice(0, 500);
  }
  return h;
}

type MeResult = { me: OrganizerMe } | { me: null; reason: string };

/**
 * The signed-in organizer for this request, checked with the API (once per
 * request, shared by the layout and the page), so a suspension applies on
 * the very next page load.
 */
export const getOrganizer = cache(async (): Promise<MeResult> => {
  const token = (await cookies()).get(ORGANIZER_COOKIE)?.value;
  if (!token) return { me: null, reason: 'organizer_session_required' };
  const res = await fetch(`${API_V1}/organizer/auth/me`, {
    headers: organizerHeaders(token, clientFromHeaders(await headers()), false),
    cache: 'no-store',
    signal: AbortSignal.timeout(15_000),
  });
  if (res.ok) return { me: (await res.json()) as OrganizerMe };
  const body = (await res.json().catch(() => null)) as {
    message?: { code?: string };
  } | null;
  const code = body?.message?.code;
  if (res.status === 401 || isSessionEnd(code)) {
    return { me: null, reason: code ?? 'organizer_session_required' };
  }
  throw new Error(`The organizer API answered ${res.status}.`);
});

/** The signed-in organizer, or a redirect to the sign-in page. */
export async function requireOrganizer(): Promise<OrganizerMe> {
  const result = await getOrganizer();
  if (result.me) return result.me;
  const path = (await headers()).get('x-portal-path') ?? ORGANIZER_HOME;
  const params = new URLSearchParams({ next: path, reason: result.reason });
  redirect(`/organizer/login?${params.toString()}`);
}
