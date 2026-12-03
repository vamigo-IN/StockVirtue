import { NewsStatus, Prisma } from '@prisma/client';
import type { PermissionKey } from '../../rbac/rbac.catalog';

/**
 * Bulk actions (the portal's article list): one action on many stories,
 * each story by the same rules as the single action
 * (ArticleWorkflowService.bulk). Add an action here, in its permission and
 * skip rule, and in the workflow's switch.
 */
export const BULK_ACTIONS = [
  'unpublish',
  'archive',
  'feature',
  'unfeature',
] as const;
export type BulkAction = (typeof BULK_ACTIONS)[number];

/// Stories one bulk request may change; the portal sends bigger selections in batches.
export const BULK_MAX = 100;

/// Most stories "select all that match" returns at once.
export const SELECT_ALL_MAX = 1000;

/** The permission each action needs, checked once for the whole request. */
export const BULK_PERMISSION: Record<BulkAction, PermissionKey> = {
  unpublish: 'news.unpublish',
  archive: 'news.archive',
  feature: 'news.feature',
  unfeature: 'news.feature',
};

/** What happened to one story in a bulk action. */
export interface BulkOutcome {
  id: string;
  /** Null when the story couldn't be found (or read). */
  title: string | null;
  /** done: changed; skipped: nothing to do; failed: not allowed, or it changed meanwhile. */
  outcome: 'done' | 'skipped' | 'failed';
  /** Why it was skipped or failed. */
  message?: string;
}

/**
 * Why a story is left as it is: the action would change nothing, or its
 * state rules it out in a way a person would expect (not a failure). Null
 * when the action applies.
 */
export function bulkSkip(
  action: BulkAction,
  a: { status: NewsStatus; isFeatured: boolean },
): string | null {
  switch (action) {
    case 'unpublish':
      return a.status === NewsStatus.PUBLISHED ? null : 'Not published.';
    case 'archive':
      if (a.status === NewsStatus.ARCHIVED) return 'Already archived.';
      if (a.status === NewsStatus.IN_REVIEW) {
        return 'In review: withdraw it or decide on it first.';
      }
      if (a.status === NewsStatus.SCHEDULED) {
        return 'Scheduled: unschedule it first.';
      }
      return null;
    case 'feature':
      return a.isFeatured ? 'Already featured.' : null;
    case 'unfeature':
      return a.isFeatured ? null : 'Not featured.';
  }
}

/**
 * Made by a news source's automation, not by a person: a story started from
 * an incoming item that no staff member created (auto-stories.service.ts
 * leaves createdById empty; a person starting one from an item sets it).
 */
export const MADE_AUTOMATICALLY: Prisma.NewsArticleWhereInput = {
  createdById: null,
  sourceItems: { some: {} },
};
