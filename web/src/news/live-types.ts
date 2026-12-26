import type { NewsCard, NewsImage, ReaderBlock } from './types';

/**
 * Live blogs on the website (/news/live). Types and addresses only, so the
 * browser's live page can use them as well as the server.
 */

export interface LiveCategory {
  slug: string;
  name: string;
}

/** A live blog in a list: the index, the "Live now" strip, a rail. */
export interface LiveCard {
  id: string;
  slug: string;
  title: string;
  summary: string;
  keyPoints: string[];
  status: 'LIVE' | 'ENDED';
  /** Running now (live and before its end time). */
  isLive: boolean;
  isFeatured: boolean;
  startsAt: string | null;
  /** While running: when it is planned to end (null: no end set). Once over: when it ended. */
  endsAt: string | null;
  publishedAt: string | null;
  lastUpdateAt: string | null;
  revision: number;
  category: LiveCategory | null;
  image: NewsImage | null;
  updateCount?: number;
  latest?: { text: string; publishedAt: string | null } | null;
}

interface LiveUpdateBase {
  id: string;
  title: string | null;
  isPinned: boolean;
  publishedAt: string;
  /** A later edit of a post (none for small fixes just after posting). */
  editedAt: string | null;
}

/** A post written in the newsroom's live desk, or a story added to the blog. */
export type LiveUpdate =
  | (LiveUpdateBase & { kind: 'POST'; blocks: ReaderBlock[]; text: string })
  | (LiveUpdateBase & { kind: 'STORY'; story: NewsCard });

export interface LiveBlog
  extends Omit<LiveCard, 'category' | 'updateCount' | 'latest'> {
  category: (LiveCategory & { parent: LiveCategory | null }) | null;
  author: { slug: string; name: string; avatarUrl: string | null } | null;
  updatedAt: string;
  seo: { title: string | null; description: string | null; noIndex: boolean };
  /** Every update readers can see (null on an "older updates" page). */
  updateCount: number | null;
  /** Pinned updates, kept above the timeline (first page only). */
  pinned: LiveUpdate[];
  /** Newest first. */
  updates: LiveUpdate[];
  hasMore: boolean;
  /** Pass as `before` for the next older page. */
  nextBefore: string | null;
}

export interface LiveListing {
  items: LiveCard[];
  page: number;
  pageSize: number;
  total: number;
}

/** What an open live page asks every half minute. */
export interface LiveRevision {
  revision: number;
  isLive: boolean;
  lastUpdateAt: string | null;
}

export interface LiveSitemap {
  blogs: {
    slug: string;
    title: string;
    isLive: boolean;
    publishedAt: string | null;
    lastUpdateAt: string | null;
    updatedAt: string;
    image: { url: string; alt: string } | null;
  }[];
}

export const livePath = {
  index: () => '/news/live',
  blog: (slug: string) => `/news/live/${slug}`,
  /** One update's own address (its anchor on the page). */
  update: (slug: string, id: string) => `/news/live/${slug}#update-${id}`,
};

/** The anchor id of an update on the page. */
export const updateAnchor = (id: string) => `update-${id}`;
