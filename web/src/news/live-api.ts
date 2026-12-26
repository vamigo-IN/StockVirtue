import 'server-only';
import { API_V1 } from '@/portal/backend';
import { NewsNotFound } from './api';
import type { LiveBlog, LiveListing, LiveSitemap } from './live-types';

/**
 * The website's cache tag for live blogs: the API asks for it to be
 * refreshed on every change to a live blog (its own tag, so a busy live blog
 * never throws away every cached story page).
 */
export const LIVE_TAG = 'live';

/** Longest a live response is reused if the API's refresh call is lost. */
export const LIVE_REVALIDATE = 30;

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API_V1}/news/live${path}`, {
    headers: { accept: 'application/json' },
    next: { revalidate: LIVE_REVALIDATE, tags: [LIVE_TAG] },
    signal: AbortSignal.timeout(10_000),
  });
  if (res.status === 404) throw new NewsNotFound(path);
  if (!res.ok) throw new Error(`Live API answered ${res.status} for ${path}`);
  return (await res.json()) as T;
}

const EMPTY: LiveListing = { items: [], page: 1, pageSize: 0, total: 0 };

/** One live blog with its first page of updates, or null if there's none. */
export async function getLiveBlog(slug: string): Promise<LiveBlog | null> {
  try {
    return await get<LiveBlog>(`/${encodeURIComponent(slug)}?format=web`);
  } catch (err) {
    if (err instanceof NewsNotFound) return null;
    throw err;
  }
}

/**
 * Live blogs, running ones first. Empty on any error (an API without live
 * blogs yet, or one that is down), so a page simply leaves its live strip
 * out rather than failing.
 */
export async function getLiveList(
  params: {
    status?: 'live' | 'all';
    category?: string;
    featured?: boolean;
    page?: number;
    limit?: number;
  } = {},
): Promise<LiveListing> {
  const q = new URLSearchParams();
  if (params.status) q.set('status', params.status);
  if (params.category) q.set('category', params.category);
  if (params.featured) q.set('featured', 'true');
  if (params.page && params.page > 1) q.set('page', String(params.page));
  if (params.limit) q.set('limit', String(params.limit));
  const s = q.toString();
  try {
    return await get<LiveListing>(s ? `?${s}` : '');
  } catch {
    return EMPTY;
  }
}

/** Live blogs for the sitemaps; none on any error. */
export async function getLiveSitemap(): Promise<LiveSitemap> {
  try {
    return await get<LiveSitemap>('/sitemap');
  } catch {
    return { blogs: [] };
  }
}
