import { LiveBlogStatus, LiveUpdateKind, Prisma } from '@prisma/client';
import { listedWhere } from '../public/public-articles';

/**
 * Live blogs: the rules shared by the portal's desk, the public API, the
 * worker's sweep and the story editor's "Add to live blog". Pure, so every
 * process can load it.
 */

const S = LiveBlogStatus;

/// Most key points at the top of a live blog, and the longest one.
export const MAX_KEY_POINTS = 8;
export const MAX_KEY_POINT_LENGTH = 240;
/// Most updates pinned above the timeline at once.
export const MAX_PINNED = 3;
/// Longest a live blog may be planned to run in one go (it can be extended).
export const MAX_COVERAGE_MS = 5 * 366 * 86_400_000;
/// Updates a public page (or one "older updates" step) carries.
export const LIVE_PAGE_SIZE = 30;
/// A live blog's key-update notifications are at least this far apart.
export const LIVE_PUSH_GAP_MS = 60 * 60_000;
/// A queued live blog notification still goes out within this long.
export const LIVE_PUSH_WINDOW_MS = 2 * 3600_000;
/// The first line of the notification sent when a live blog goes live.
export const LIVE_START_TITLE = 'Live now';

/**
 * Addresses under /news/live that belong to the section itself (the API's
 * /news/live/sitemap, the website's /news/live/page/2), so no live blog
 * may take them.
 */
export const RESERVED_LIVE_SLUGS: ReadonlySet<string> = new Set([
  'feed',
  'page',
  'rss',
  'sitemap',
]);

/** Seen by readers: running, or over and kept as a record. */
export const PUBLIC_STATUSES: LiveBlogStatus[] = [S.LIVE, S.ENDED];

export function isPublicStatus(status: LiveBlogStatus): boolean {
  return PUBLIC_STATUSES.includes(status);
}

/**
 * The updates readers see: posts that are out, and stories that are out and
 * still listed (a story taken down or retracted drops out of every live blog
 * by itself).
 */
export function publicUpdateWhere(
  now = new Date(),
): Prisma.LiveBlogUpdateWhereInput {
  return {
    publishedAt: { lte: now },
    OR: [
      { kind: LiveUpdateKind.POST },
      { kind: LiveUpdateKind.STORY, article: listedWhere(now) },
    ],
  };
}

/** Key points as stored: trimmed, non-empty strings, at most MAX_KEY_POINTS. */
export function cleanKeyPoints(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((p): p is string => typeof p === 'string')
    .map((p) => p.replace(/\s+/g, ' ').trim().slice(0, MAX_KEY_POINT_LENGTH))
    .filter((p) => p.length > 0)
    .slice(0, MAX_KEY_POINTS);
}

export interface LiveTopics {
  /** Further categories whose stories (and subcategories') may be added. */
  categoryIds: string[];
  /** Tags whose stories may be added. */
  tagIds: string[];
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseTopics(raw: unknown): LiveTopics {
  const o =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const ids = (v: unknown) =>
    Array.isArray(v)
      ? [
          ...new Set(
            v.filter(
              (x): x is string => typeof x === 'string' && UUID_RE.test(x),
            ),
          ),
        ]
      : [];
  return { categoryIds: ids(o.categoryIds), tagIds: ids(o.tagIds) };
}

/**
 * Whether a story is on a live blog's subject: its category is the blog's
 * category, one of the blog's further categories, or below one of them; or
 * it carries one of the blog's tags. A gold story fits a Gold & Silver blog
 * and a Commodity Market blog; a crude oil story fits only the second.
 */
export function storyFits(
  blog: { categoryId: string | null; topics: LiveTopics },
  story: { categoryId: string | null; tagIds: string[] },
  parentOf: ReadonlyMap<string, string | null>,
): boolean {
  const wanted = new Set(
    [blog.categoryId, ...blog.topics.categoryIds].filter(
      (x): x is string => !!x,
    ),
  );
  // The story's category and the ones above it (the tree is shallow; the
  // bound only guards against a loop in bad data).
  let at = story.categoryId;
  for (let depth = 0; at && depth < 8; depth++) {
    if (wanted.has(at)) return true;
    at = parentOf.get(at) ?? null;
  }
  return story.tagIds.some((t) => blog.topics.tagIds.includes(t));
}

/** Words in a text: runs of non-space characters (like stories' wordCount). */
export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/** Words of the blog's own text: its summary and key points. */
export function headWords(summary: string, keyPoints: string[]): number {
  return countWords(summary) + keyPoints.reduce((n, p) => n + countWords(p), 0);
}

/** When the coverage ends for readers: when it was ended, else its end time. */
export function coverageEnd(b: {
  endedAt: Date | null;
  endsAt: Date | null;
}): Date | null {
  return b.endedAt ?? b.endsAt;
}

/**
 * What a live blog needs before it can be seen: a headline, a summary and a
 * category. Null when ready, else what is missing, in words.
 */
export function missingToPublish(b: {
  title: string;
  summary: string;
  categoryId: string | null;
}): string | null {
  const missing: string[] = [];
  if (b.title.trim().length < 3) missing.push('a headline');
  if (!b.summary.trim()) missing.push('a summary');
  if (!b.categoryId) missing.push('a category');
  if (!missing.length) return null;
  const list =
    missing.length === 1
      ? missing[0]
      : `${missing.slice(0, -1).join(', ')} and ${missing[missing.length - 1]}`;
  return `Before it goes live, add ${list}.`;
}

/** Checks a coverage window; throws with a message a person understands. */
export function coverageProblem(
  startsAt: Date | null,
  endsAt: Date | null,
  now = new Date(),
): string | null {
  if (endsAt && endsAt.getTime() <= now.getTime()) {
    return 'Pick an end time in the future, or leave it to run until you end it.';
  }
  const from = startsAt ?? now;
  if (endsAt && endsAt.getTime() <= from.getTime()) {
    return 'The end has to come after the start.';
  }
  if (endsAt && endsAt.getTime() - from.getTime() > MAX_COVERAGE_MS) {
    return 'A live blog can be planned for up to five years at a time. Extend it later if it keeps going.';
  }
  return null;
}

/** The plain text a push or a search result shows for an update. */
export function updateExcerpt(
  u: { title: string | null; contentText: string },
  max = 160,
): string {
  const title = u.title?.trim();
  if (title) return title.slice(0, max);
  const text = u.contentText.replace(/\s+/g, ' ').trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}
