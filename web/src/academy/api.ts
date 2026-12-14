import 'server-only';
import { API_V1 } from '@/portal/backend';
import type { AcademyIndex, AcademyLesson } from './types';

/** Every Academy fetch carries this tag; the API refreshes it on each edit. */
export const ACADEMY_TAG = 'academy';

/** At most this stale if the API's refresh call is lost. */
export const ACADEMY_REVALIDATE = 300;

const EMPTY: AcademyIndex = { version: '', modules: [] };

async function get<T>(path: string): Promise<T | null> {
  const res = await fetch(`${API_V1}/site/academy${path}`, {
    headers: { accept: 'application/json' },
    next: { revalidate: ACADEMY_REVALIDATE, tags: [ACADEMY_TAG] },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Academy API answered ${res.status} for ${path || '/'}`);
  return (await res.json()) as T;
}

/**
 * The published modules and lessons, in order. Empty when the API can't
 * answer (down, or a release from before the Academy came to the website):
 * the pages then say the lessons are on their way, never fail.
 */
export async function getAcademy(): Promise<AcademyIndex> {
  try {
    return (await get<AcademyIndex>('')) ?? EMPTY;
  } catch (err) {
    console.warn(`Academy unavailable (${(err as Error).message}).`);
    return EMPTY;
  }
}

/** One published lesson with its cards, or null when there's no such lesson. */
export async function getLesson(id: string): Promise<AcademyLesson | null> {
  if (!/^[a-z][a-z0-9_]{1,39}$/.test(id)) return null;
  return get<AcademyLesson>(`/lessons/${id}`);
}
