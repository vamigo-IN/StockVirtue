'use client';

import {
  useInfiniteQuery,
  useQuery,
  type QueryClient,
} from '@tanstack/react-query';
import { api } from './api';

/**
 * Live blogs in the newsroom portal (/admin/live): the desk API's shapes
 * (backend/src/newsroom/live/live-blogs.service.ts) and the queries that
 * read them.
 */

export type LiveStatus = 'DRAFT' | 'SCHEDULED' | 'LIVE' | 'ENDED';

/** What the signed-in person may do on the live desk. */
export interface LiveCan {
  /** live.manage: set blogs up, start, schedule, end, resume, delete. */
  manage: boolean;
  /** live.update: post, edit and pin updates; add stories. */
  update: boolean;
  /** live.manage + news.feature: Featured, notifications. */
  feature: boolean;
}

export interface LiveListItem {
  id: string;
  slug: string;
  title: string;
  status: LiveStatus;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
  endedAt: string | null;
  lastUpdateAt: string | null;
  isFeatured: boolean;
  updatedAt: string;
  category: { slug: string; name: string } | null;
  /** Live and before its end time: readers see it as running. */
  isRunning: boolean;
  /** Every update, published or not. */
  updates: number;
}

export interface LiveListPage {
  items: LiveListItem[];
  page: number;
  pageSize: number;
  total: number;
  /** Per status, and `all`. */
  counts: Record<string, number>;
  can: LiveCan;
}

export interface LiveImage {
  url: string;
  width: number | null;
  height: number | null;
  alt: string;
  credit: string | null;
  variants: { url: string; width: number }[];
}

export interface LiveCampaign {
  id: string;
  title: string;
  body: string;
  status: string;
  scheduledAt: string | null;
  sentAt: string | null;
  recipients: number | null;
  note: string | null;
  createdAt: string;
}

export interface LiveDetail {
  id: string;
  slug: string;
  /** The public address, e.g. /news/live/gold-silver-today. */
  path: string;
  title: string;
  summary: string;
  keyPoints: string[];
  status: LiveStatus;
  isRunning: boolean;
  startsAt: string | null;
  endsAt: string | null;
  publishedAt: string | null;
  endedAt: string | null;
  lastUpdateAt: string | null;
  revision: number;
  category: { id: string; slug: string; name: string } | null;
  author: { id: string; slug: string; name: string } | null;
  featuredImage: LiveImage | null;
  featuredImageId: string | null;
  featuredImageAlt: string;
  /** More subjects whose stories may be added (besides the category). */
  topics: { categoryIds: string[]; tagIds: string[] };
  /** The topic tags' names. */
  topicTags: { id: string; name: string; slug: string }[];
  isFeatured: boolean;
  notifyOnLive: boolean;
  seo: { title: string; description: string; noIndex: boolean };
  wordCount: number;
  minIndexWords: number;
  indexable: boolean;
  /** "Before it goes live, add …", or null when it can go live. */
  missing: string | null;
  counts: { posts: number; stories: number; pinned: number };
  notifications: LiveCampaign[];
  /** When the next notification may go (one an hour). */
  notifyFrom: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  createdAt: string;
  updatedAt: string;
  serverNow: string;
  can: LiveCan;
}

/** An update as the desk sees it. */
export interface LiveDeskUpdate {
  id: string;
  kind: 'POST' | 'STORY';
  title: string | null;
  /** The post's TipTap document (null for a story). */
  content: Record<string, unknown> | null;
  excerpt: string;
  isPinned: boolean;
  /** Null: a story waiting to be published. */
  publishedAt: string | null;
  createdAt: string;
  updatedAt: string;
  edited: boolean;
  createdBy: string | null;
  updatedBy: string | null;
  story: {
    id: string;
    slug: string;
    title: string;
    status: string;
    /** Out on the website now. */
    listed: boolean;
  } | null;
}

export interface LiveUpdatesPage {
  items: LiveDeskUpdate[];
  hasMore: boolean;
}

/** The story editor's "Live blog" card. */
export interface StoryLiveBlogs {
  /** The person may add or remove the story (live.update, story not closed). */
  canAdd: boolean;
  blogs: {
    id: string;
    slug: string;
    path: string;
    title: string;
    status: LiveStatus;
    category: string | null;
    isRunning: boolean;
    added: boolean;
    addedAt: string | null;
    /** Added, but it joins the timeline when the story is published. */
    waiting: boolean;
  }[];
}

export interface LiveListFilters {
  status?: string;
  q?: string;
  page?: number;
}

export const liveKeys = {
  all: ['live'] as const,
  list: (f: LiveListFilters) => ['live', 'list', f] as const,
  blog: (id: string) => ['live', 'blog', id] as const,
  updates: (id: string) => ['live', 'updates', id] as const,
  story: (articleId: string) => ['live', 'story', articleId] as const,
};

export const useLiveBlogs = (f: LiveListFilters) =>
  useQuery({
    queryKey: liveKeys.list(f),
    queryFn: () =>
      api<LiveListPage>('staff/live-blogs', {
        query: {
          status: f.status && f.status !== 'all' ? f.status : undefined,
          q: f.q,
          page: f.page,
        },
      }),
    placeholderData: (prev) => prev,
  });

export const useLiveBlog = (id: string) =>
  useQuery({
    queryKey: liveKeys.blog(id),
    queryFn: () => api<LiveDetail>(`staff/live-blogs/${id}`),
    // Follows the scheduler (start, end) and colleagues' changes.
    refetchInterval: 30_000,
  });

/** The desk's timeline, newest first, 30 at a time. */
export const useLiveUpdates = (id: string) =>
  useInfiniteQuery({
    queryKey: liveKeys.updates(id),
    queryFn: ({ pageParam }) =>
      api<LiveUpdatesPage>(`staff/live-blogs/${id}/updates`, {
        query: { before: pageParam },
      }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (last) =>
      last.hasMore ? last.items[last.items.length - 1]?.id : undefined,
    // Colleagues post too.
    refetchInterval: 30_000,
  });

/**
 * Running live blogs this story fits (and the ones it is in). Asked again
 * when the saved category or tags change.
 */
export const useStoryLiveBlogs = (
  articleId: string,
  subject: string,
  enabled = true,
) =>
  useQuery({
    queryKey: [...liveKeys.story(articleId), subject],
    queryFn: () => api<StoryLiveBlogs>(`staff/articles/${articleId}/live-blogs`),
    enabled,
    staleTime: 15_000,
  });

export function invalidateLive(qc: QueryClient) {
  return qc.invalidateQueries({ queryKey: liveKeys.all });
}

export const LIVE_STATUS_LABEL: Record<LiveStatus, string> = {
  DRAFT: 'Draft',
  SCHEDULED: 'Scheduled',
  LIVE: 'Live',
  ENDED: 'Ended',
};

const IST = 'Asia/Kolkata';
const IST_MS = 330 * 60_000;

/** The IST calendar date of an instant, as y/m/d numbers (m 1-12). */
function istParts(at: Date) {
  const d = new Date(at.getTime() + IST_MS);
  return {
    y: d.getUTCFullYear(),
    m: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

/** 23:59:59 IST on y-m-d (month 1-12; day 0 = the last day of the month before). */
const istEndOfDay = (y: number, m: number, day: number) =>
  new Date(Date.UTC(y, m - 1, day, 23, 59, 59) - IST_MS);

export type CoveragePreset = 'day' | 'week' | 'month' | 'year';

/**
 * When a daily, weekly, monthly or yearly live blog ends: the end of
 * today, this week (Sunday), this month or this year, India time.
 */
export function coverageEndFor(preset: CoveragePreset, now = new Date()): Date {
  const { y, m, day, weekday } = istParts(now);
  switch (preset) {
    case 'day':
      return istEndOfDay(y, m, day);
    case 'week':
      return istEndOfDay(y, m, day + ((7 - weekday) % 7));
    case 'month':
      return istEndOfDay(y, m + 1, 0);
    case 'year':
      return istEndOfDay(y, 12, 31);
  }
}

export const COVERAGE_PRESETS: { value: CoveragePreset; label: string }[] = [
  { value: 'day', label: 'Today' },
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'year', label: 'This year' },
];

/** A datetime-local value for an instant, in the browser's time zone. */
export function toLocalInput(iso: string | Date | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "Fri 26 Dec, 23:59 IST" for coverage times. */
export function coverageLabel(iso: string | null): string {
  if (!iso) return 'No end set: runs until you end it';
  return `${new Intl.DateTimeFormat('en-IN', {
    timeZone: IST,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(iso))} IST`;
}
