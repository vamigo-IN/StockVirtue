import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NewsStatus } from '@prisma/client';
import { ArticleWorkflowService } from './articles/article-workflow.service';
import {
  BREAKING_HOURS,
  BREAKING_MS,
  breakingAtForSwitch,
  breakingAtOnPublish,
  breakingEndedWhere,
  breakingSince,
  breakingUntil,
  breakingWhere,
  isBreakingNow,
} from './breaking';
import { CardRow, toCard } from './public/public-articles';
import { ArticlePublisher } from './publishing/article-publisher';

Logger.overrideLogger(false);

const H = 3_600_000;
const T0 = new Date('2026-11-06T09:00:00Z');
const at = (hours: number) => new Date(T0.getTime() + hours * H);
/** A story's stored updatedAt, which the newsroom switches keep. */
const STORED = new Date('2026-11-05T20:26:48.716Z');

// Owner, 6 Nov 2026: "after 24 hours remove that breaking tag from the news".
describe('breaking news lasts 24 hours from when it became breaking', () => {
  const marked = { isBreaking: true, breakingAt: T0, publishedAt: at(-72) };

  it('is 24 hours', () => {
    expect(BREAKING_HOURS).toBe(24);
    expect(BREAKING_MS).toBe(24 * H);
  });

  it('counts from breakingAt, not from publication', () => {
    expect(breakingSince(marked)).toEqual(T0);
    expect(breakingUntil(marked)).toEqual(at(24));
    expect(isBreakingNow(marked, at(0))).toBe(true);
    expect(isBreakingNow(marked, at(23.99))).toBe(true);
  });

  it('ends exactly 24 hours later', () => {
    expect(isBreakingNow(marked, new Date(at(24).getTime() - 1))).toBe(true);
    expect(isBreakingNow(marked, at(24))).toBe(false);
    expect(isBreakingNow(marked, at(25))).toBe(false);
  });

  it('is never breaking with the switch off, whatever the times say', () => {
    const off = { isBreaking: false, breakingAt: T0, publishedAt: T0 };
    expect(breakingSince(off)).toBeNull();
    expect(breakingUntil(off)).toBeNull();
    expect(isBreakingNow(off, at(1))).toBe(false);
  });

  it('counts from publication when no time was recorded (older stories, a racing publish)', () => {
    const legacy = { isBreaking: true, breakingAt: null, publishedAt: T0 };
    expect(breakingSince(legacy)).toEqual(T0);
    expect(isBreakingNow(legacy, at(23))).toBe(true);
    expect(isBreakingNow(legacy, at(24))).toBe(false);
  });

  it('has not started for a story marked before it is out', () => {
    const draft = { isBreaking: true, breakingAt: null, publishedAt: null };
    expect(breakingSince(draft)).toBeNull();
    expect(breakingUntil(draft)).toBeNull();
    expect(isBreakingNow(draft, at(1))).toBe(false);
  });

  it('selects stories inside their time for the /news banner', () => {
    const cutoff = at(-24);
    expect(breakingWhere(T0)).toEqual({
      isBreaking: true,
      OR: [
        { breakingAt: { gt: cutoff } },
        { breakingAt: null, publishedAt: { gt: cutoff } },
      ],
    });
  });

  it('selects the ones whose time is up for the sweep, the exact complement', () => {
    const cutoff = at(-24);
    expect(breakingEndedWhere(T0)).toEqual({
      isBreaking: true,
      OR: [
        { breakingAt: { lte: cutoff } },
        { breakingAt: null, publishedAt: { lte: cutoff } },
      ],
    });
  });
});

describe('when the 24 hours start', () => {
  const off = { isBreaking: false, breakingAt: null };

  it('switched on for a live story: now', () => {
    expect(breakingAtForSwitch(off, true, true, T0)).toEqual(T0);
  });

  it('switched on before it is out: at publication', () => {
    expect(breakingAtForSwitch(off, true, false, T0)).toBeNull();
    expect(breakingAtOnPublish({ isBreaking: true, breakingAt: null }, at(5))).toEqual({
      breakingAt: at(5),
    });
  });

  it('switched on again while on: keeps its start, so it is never extended', () => {
    const on = { isBreaking: true, breakingAt: at(-3) };
    expect(breakingAtForSwitch(on, true, true, T0)).toEqual(at(-3));
  });

  it('switched off: no start (switching on later starts a new 24 hours)', () => {
    const on = { isBreaking: true, breakingAt: at(-3) };
    expect(breakingAtForSwitch(on, false, true, T0)).toBeNull();
    expect(breakingAtForSwitch(off, true, true, at(2))).toEqual(at(2));
  });

  it('publishing a story that is not marked, or already has a start, changes nothing', () => {
    expect(breakingAtOnPublish({ isBreaking: false, breakingAt: null }, T0)).toEqual({});
    expect(breakingAtOnPublish({ isBreaking: true, breakingAt: at(-2) }, T0)).toEqual({});
  });
});

describe('readers (website, app, feeds) see the label only inside the 24 hours', () => {
  const row = (over: Partial<CardRow>): CardRow =>
    ({
      id: '0b5a0d0e-0000-4000-8000-000000000001',
      slug: 'sensex-falls',
      title: 'Sensex falls',
      subtitle: null,
      summary: 'Summary',
      publishedAt: at(-30),
      updatedAt: at(-30),
      readingMinutes: 2,
      isBreaking: true,
      breakingAt: T0,
      isFeatured: false,
      isAiGenerated: false,
      category: null,
      author: null,
      featuredImage: null,
      ...over,
    }) as CardRow;
  const noImage = () => null;

  it('reports breaking, and since when, while inside', () => {
    const card = toCard(row({}), noImage, at(2));
    expect(card.isBreaking).toBe(true);
    expect(card.breakingAt).toEqual(T0);
  });

  it('stops at the end even if the stored switch is still on', () => {
    const card = toCard(row({}), noImage, at(24));
    expect(card.isBreaking).toBe(false);
    expect(card.breakingAt).toBeNull();
  });

  it('a story switched on today, though published days ago, is breaking', () => {
    const card = toCard(row({ publishedAt: at(-96) }), noImage, at(1));
    expect(card.isBreaking).toBe(true);
  });

  it('a story never marked is never breaking', () => {
    const card = toCard(row({ isBreaking: false, breakingAt: null }), noImage, at(1));
    expect(card.isBreaking).toBe(false);
    expect(card.breakingAt).toBeNull();
  });
});

describe('the newsroom switch records when breaking started', () => {
  const actor = {
    sessionId: 's',
    staffId: 'staff-1',
    userId: 'user-1',
    email: 'chief@sv.test',
    displayName: 'Chief',
    roles: ['SUPER_ADMIN'],
    permissions: new Set<string>(),
    ip: null,
    userAgent: null,
  };
  const client = { ip: null, userAgent: null };

  function setup(article: {
    status: NewsStatus;
    isBreaking: boolean;
    breakingAt: Date | null;
  }) {
    const updates: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }[] = [];
    const audits: { action: string; after: Record<string, unknown> }[] = [];
    // The switch writes conditionally and keeps the stored updatedAt (K, 6 Nov
    // 2026: placement switches are not edits; article-workflow.flags.spec.ts).
    const tx = {
      newsArticle: {
        findUnique: () => Promise.resolve({ updatedAt: STORED }),
        updateMany: (args: {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }) => {
          updates.push(args);
          return Promise.resolve({ count: 1 });
        },
      },
    };
    const prisma = {
      $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
    };
    const audit = {
      record: (e: { action: string; after: Record<string, unknown> }) => {
        audits.push(e);
        return Promise.resolve();
      },
    };
    const invalidated: string[] = [];
    const cache = {
      invalidate: (r: string) => {
        invalidated.push(r);
        return Promise.resolve();
      },
    };
    const articles = {
      loadAccess: () =>
        Promise.resolve({
          id: 'a1',
          createdById: 'someone-else',
          firstPublishedAt: null,
          assignments: [],
          ...article,
        }),
      get: () => Promise.resolve({ id: 'a1' }),
    };
    // The service's own fields by name, so a new constructor dependency
    // (which setFlags doesn't use) never breaks this spec.
    const svc = Object.assign(
      Object.create(ArticleWorkflowService.prototype) as ArticleWorkflowService,
      { prisma, audit, articles, cache },
    );
    return { svc, updates, audits, invalidated };
  }

  beforeEach(() => jest.useFakeTimers({ now: T0 }));
  afterEach(() => jest.useRealTimers());

  it('on, for a live story: breakingAt is now, and the site refreshes', async () => {
    const s = setup({ status: NewsStatus.PUBLISHED, isBreaking: false, breakingAt: null });
    await s.svc.setFlags(actor, 'a1', { isBreaking: true }, client);
    expect(s.updates[0].data).toEqual({
      isBreaking: true,
      breakingAt: T0,
      updatedAt: STORED,
    });
    expect(s.updates[0].where).toEqual({ id: 'a1', updatedAt: STORED });
    expect(s.audits[0].action).toBe('news.article.flags');
    expect(s.audits[0].after).toEqual({ isBreaking: true, breakingAt: T0 });
    expect(s.invalidated).toEqual(['flags']);
  });

  it('on, for a draft: no start until it is published', async () => {
    const s = setup({ status: NewsStatus.DRAFT, isBreaking: false, breakingAt: null });
    await s.svc.setFlags(actor, 'a1', { isBreaking: true }, client);
    expect(s.updates[0].data).toEqual({
      isBreaking: true,
      breakingAt: null,
      updatedAt: STORED,
    });
    expect(s.invalidated).toEqual([]);
  });

  it('off: clears the start', async () => {
    const s = setup({ status: NewsStatus.PUBLISHED, isBreaking: true, breakingAt: at(-2) });
    await s.svc.setFlags(actor, 'a1', { isBreaking: false }, client);
    expect(s.updates[0].data).toEqual({
      isBreaking: false,
      breakingAt: null,
      updatedAt: STORED,
    });
  });

  it('featured alone leaves breaking and its start alone', async () => {
    const s = setup({ status: NewsStatus.PUBLISHED, isBreaking: true, breakingAt: at(-2) });
    await s.svc.setFlags(actor, 'a1', { isFeatured: true }, client);
    expect(s.updates[0].data).toEqual({ isFeatured: true, updatedAt: STORED });
  });
});

describe('a story that goes out already marked starts its 24 hours at publication', () => {
  const actor = {
    sessionId: 's',
    staffId: 'staff-1',
    userId: 'user-1',
    email: 'chief@sv.test',
    displayName: 'Chief',
    roles: ['SUPER_ADMIN'],
    permissions: new Set<string>(),
    ip: null,
    userAgent: null,
  };

  /** A transaction that records the publish update and answers recordVersion. */
  function tx(row: Record<string, unknown>) {
    const updates: { data: Record<string, unknown> }[] = [];
    const t = {
      newsArticle: {
        findUnique: () => Promise.resolve(row),
        updateMany: (args: { data: Record<string, unknown> }) => {
          updates.push(args);
          return Promise.resolve({ count: 1 });
        },
        findUniqueOrThrow: () =>
          Promise.resolve({ version: 2, tags: [], related: [], stocks: [] }),
      },
      newsVersion: { create: () => Promise.resolve({}) },
      auditLog: { create: () => Promise.resolve({}) },
    };
    return { t, updates };
  }
  const audit = { record: () => Promise.resolve() };
  const cache = { invalidate: () => Promise.resolve() };

  async function publishNow(marked: { isBreaking: boolean; breakingAt: Date | null }) {
    const { t, updates } = tx({});
    const row = {
      id: 'a1',
      status: NewsStatus.APPROVED,
      version: 3,
      createdById: 'someone-else',
      firstPublishedAt: null,
      scheduledAt: null,
      summary: 'Summary',
      contentText: 'Text',
      categoryId: 'c1',
      assignments: [],
      ...marked,
    };
    const svc = Object.assign(
      Object.create(ArticleWorkflowService.prototype) as ArticleWorkflowService,
      {
        prisma: { $transaction: (fn: (x: typeof t) => Promise<unknown>) => fn(t) },
        audit,
        cache,
        articles: { loadAccess: () => Promise.resolve(row), get: () => Promise.resolve({}) },
        publishing: { cancel: () => Promise.resolve() },
      },
    );
    await svc.publish(actor, 'a1', 3, { ip: null, userAgent: null });
    return updates[0].data;
  }

  async function publishScheduled(marked: { isBreaking: boolean; breakingAt: Date | null }) {
    const { t, updates } = tx({
      status: NewsStatus.SCHEDULED,
      scheduledAt: at(-0.01),
      firstPublishedAt: null,
      ...marked,
    });
    const publisher = new ArticlePublisher(
      { $transaction: (fn: (x: typeof t) => Promise<unknown>) => fn(t) } as never,
      audit as never,
      cache as never,
    );
    expect(await publisher.publishScheduled('a1', T0)).toBe(true);
    return updates[0].data;
  }

  beforeEach(() => jest.useFakeTimers({ now: T0 }));
  afterEach(() => jest.useRealTimers());

  it('publish now: marked with no start gets breakingAt = publication', async () => {
    const data = await publishNow({ isBreaking: true, breakingAt: null });
    expect(data).toMatchObject({ publishedAt: T0, breakingAt: T0 });
  });

  it('publish now: not marked, or already started (taken down and back), is left alone', async () => {
    expect(await publishNow({ isBreaking: false, breakingAt: null })).not.toHaveProperty('breakingAt');
    expect(await publishNow({ isBreaking: true, breakingAt: at(-5) })).not.toHaveProperty('breakingAt');
  });

  it('scheduled publish (worker, also auto-stories): the same rule', async () => {
    expect(await publishScheduled({ isBreaking: true, breakingAt: null })).toMatchObject({
      publishedAt: T0,
      breakingAt: T0,
    });
    expect(await publishScheduled({ isBreaking: false, breakingAt: null })).not.toHaveProperty(
      'breakingAt',
    );
  });
});
