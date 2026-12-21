import 'server-only';
import { API_V1 } from '@/portal/backend';
import type { CertificateData, OrganizerPageData, TournamentPageData } from './types';

/** Every organizer and tournament page carries this tag; the API refreshes
 *  it when an organizer or an admin changes something on them. */
export const ORGANIZERS_TAG = 'organizers';

/** Live standings move, so these pages are redrawn every minute. */
const REVALIDATE = 60;

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const isSlug = (s: string) => s.length <= 80 && SLUG.test(s);

async function page<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_V1}/site/${path}`, {
    headers: { accept: 'application/json' },
    next: { revalidate: REVALIDATE, tags: [ORGANIZERS_TAG] },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`The API answered ${res.status} for ${path}`);
  return (await res.json()) as T;
}

/** An organizer with their tournaments, or null when there's no such page. */
export async function getOrganizer(slug: string): Promise<OrganizerPageData | null> {
  return isSlug(slug) ? page<OrganizerPageData>(`organizers/${slug}`) : null;
}

/** One tournament, with its standings when the organizer shows them. */
export async function getTournament(
  slug: string,
  key: string,
): Promise<TournamentPageData | null> {
  return isSlug(slug) && isSlug(key)
    ? page<TournamentPageData>(`organizers/${slug}/tournaments/${key}`)
    : null;
}

/** "7k2m 9qxr 4twa" → "7K2M-9QXR-4TWA"; null when it can't be a code. */
export function tidyCode(raw: string): string | null {
  if (raw.length > 60) return null;
  const code = raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
  return code.length === 12 ? code.replace(/(.{4})(?=.)/g, '$1-') : null;
}

export type CertificateAnswer =
  | { state: 'found'; certificate: CertificateData }
  | { state: 'missing' }
  | { state: 'unavailable' };

/**
 * What a certificate code stands for. Never cached: one can be withdrawn at
 * any time. The API being down isn't a "no": the page then says so.
 */
export async function checkCertificate(raw: string): Promise<CertificateAnswer> {
  const code = tidyCode(raw);
  if (!code) return { state: 'missing' };
  try {
    const res = await fetch(`${API_V1}/site/certificates/${code}`, {
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(10_000),
    });
    if (res.status === 404) return { state: 'missing' };
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { state: 'found', certificate: (await res.json()) as CertificateData };
  } catch (err) {
    console.warn(`Certificate check failed: ${(err as Error).message}`);
    return { state: 'unavailable' };
  }
}
