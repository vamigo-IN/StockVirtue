import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { NewsStatus } from '@prisma/client';
import { breakingEndedWhere } from '../breaking';
import { BREAKING_EXPIRY_EVERY_MS, BreakingExpiry } from './breaking-expiry';
import { PublishingProcessor, PublishingScheduler } from './publishing.processor';

Logger.overrideLogger(false);

const H = 3_600_000;
const NOW = new Date('2026-11-07T09:05:00Z');
const ago = (hours: number) => new Date(NOW.getTime() - hours * H);

interface Row {
  id: string;
  status: NewsStatus;
  isBreaking: boolean;
  breakingAt: Date | null;
  publishedAt: Date | null;
  updatedAt: Date;
}

/** A tiny stand-in for the database: the sweep's two queries, nothing else. */
function setup(rows: Row[], opts: { changedSinceRead?: string[] } = {}) {
  const db = new Map(rows.map((r) => [r.id, { ...r }]));
  const finds: unknown[] = [];
  const updates: { where: unknown; data: Record<string, unknown> }[] = [];
  const audits: Record<string, unknown>[] = [];
  const invalidated: string[] = [];
  const tx = {
    newsArticle: {
      updateMany: (args: { where: unknown; data: Record<string, unknown> }) => {
        updates.push(args);
        const id = (args.where as { AND: [unknown, { id: string }] }).AND[1].id;
        // Someone re-marked or edited it between the sweep's read and write.
        if (opts.changedSinceRead?.includes(id)) return Promise.resolve({ count: 0 });
        Object.assign(db.get(id)!, args.data);
        return Promise.resolve({ count: 1 });
      },
    },
  };
  const prisma = {
    newsArticle: {
      findMany: (args: { where: unknown }) => {
        finds.push(args.where);
        // What breakingEndedWhere(NOW) matches, written out for the fake.
        const cutoff = NOW.getTime() - 24 * H;
        return Promise.resolve(
          [...db.values()]
            .filter((r) => {
              if (!r.isBreaking) return false;
              const since = r.breakingAt ?? r.publishedAt;
              return since !== null && since.getTime() <= cutoff;
            })
            // Fresh objects, as Prisma returns.
            .map((r) => ({ ...r })),
        );
      },
    },
    $transaction: (fn: (t: typeof tx) => Promise<unknown>) => fn(tx),
  };
  const audit = {
    record: (e: Record<string, unknown>) => {
      audits.push(e);
      return Promise.resolve();
    },
  };
  const cache = {
    invalidate: (reason: string) => {
      invalidated.push(reason);
      return Promise.resolve();
    },
  };
  const sweep = new BreakingExpiry(prisma as never, audit as never, cache as never);
  return { sweep, db, finds, updates, audits, invalidated };
}

const row = (id: string, over: Partial<Row>): Row => ({
  id,
  status: NewsStatus.PUBLISHED,
  isBreaking: true,
  breakingAt: ago(1),
  publishedAt: ago(30),
  updatedAt: ago(2),
  ...over,
});

describe('the breaking-news sweep (worker, every 2 minutes)', () => {
  it('runs every two minutes', () => {
    expect(BREAKING_EXPIRY_EVERY_MS).toBe(2 * 60_000);
  });

  it('switches off stories past their 24 hours and leaves the rest', async () => {
    const s = setup([
      row('over', { breakingAt: ago(25) }),
      row('just-over', { breakingAt: ago(24) }),
      row('inside', { breakingAt: ago(23.9) }),
      row('old-story-marked-today', { breakingAt: ago(2), publishedAt: ago(300) }),
      row('never', { isBreaking: false, breakingAt: null }),
    ]);
    expect(await s.sweep.expireDue(NOW)).toBe(2);
    expect(s.finds[0]).toEqual(breakingEndedWhere(NOW));
    expect(s.db.get('over')).toMatchObject({ isBreaking: false, breakingAt: null });
    expect(s.db.get('just-over')).toMatchObject({ isBreaking: false, breakingAt: null });
    expect(s.db.get('inside')).toMatchObject({ isBreaking: true, breakingAt: ago(23.9) });
    expect(s.db.get('old-story-marked-today')!.isBreaking).toBe(true);
  });

  it('keeps the story as it was: same updated time, no new version', async () => {
    const s = setup([row('over', { breakingAt: ago(30), updatedAt: ago(29) })]);
    await s.sweep.expireDue(NOW);
    expect(s.updates[0].data).toEqual({
      isBreaking: false,
      breakingAt: null,
      updatedAt: ago(29),
    });
    // Only if nothing changed since it was read, and only if still due.
    expect(s.updates[0].where).toEqual({
      AND: [
        breakingEndedWhere(NOW),
        { id: 'over', breakingAt: ago(30), updatedAt: ago(29) },
      ],
    });
  });

  it('writes one audit row per story, as the scheduler', async () => {
    const s = setup([row('over', { breakingAt: ago(26) })]);
    await s.sweep.expireDue(NOW);
    expect(s.audits).toEqual([
      {
        actor: { userId: null, email: 'scheduler' },
        action: 'news.article.breaking_expired',
        entityType: 'NewsArticle',
        entityId: 'over',
        before: { isBreaking: true, breakingAt: ago(26).toISOString() },
        after: { isBreaking: false, breakingAt: null },
        meta: { hours: 24, endedAt: ago(2).toISOString() },
      },
    ]);
  });

  it('counts a story with no recorded start from its publication', async () => {
    const s = setup([row('legacy', { breakingAt: null, publishedAt: ago(48) })]);
    expect(await s.sweep.expireDue(NOW)).toBe(1);
    expect(s.audits[0].before).toEqual({
      isBreaking: true,
      breakingAt: ago(48).toISOString(),
    });
  });

  it('never ends a story marked before it is out', async () => {
    const s = setup([
      row('draft', { status: NewsStatus.DRAFT, breakingAt: null, publishedAt: null }),
    ]);
    expect(await s.sweep.expireDue(NOW)).toBe(0);
    expect(s.db.get('draft')!.isBreaking).toBe(true);
  });

  it('refreshes the API cache and the website once, when readers had seen one', async () => {
    const s = setup([
      row('a', { breakingAt: ago(25) }),
      row('b', { breakingAt: ago(26) }),
    ]);
    await s.sweep.expireDue(NOW);
    expect(s.invalidated).toEqual(['breaking expired']);
  });

  it('switches off a taken-down story too, without refreshing the site', async () => {
    const s = setup([
      row('down', { status: NewsStatus.DRAFT, breakingAt: ago(25), publishedAt: null }),
    ]);
    expect(await s.sweep.expireDue(NOW)).toBe(1);
    expect(s.invalidated).toEqual([]);
  });

  it('leaves a story re-marked or edited since it was read for the next run', async () => {
    const s = setup([row('busy', { breakingAt: ago(25) })], { changedSinceRead: ['busy'] });
    expect(await s.sweep.expireDue(NOW)).toBe(0);
    expect(s.audits).toEqual([]);
    expect(s.invalidated).toEqual([]);
  });

  it('does nothing when nothing is due', async () => {
    const s = setup([row('inside', { breakingAt: ago(1) })]);
    expect(await s.sweep.expireDue(NOW)).toBe(0);
    expect(s.updates).toEqual([]);
    expect(s.invalidated).toEqual([]);
  });
});

describe('the worker runs it', () => {
  it('registers the 2-minute job next to the publishing sweep', async () => {
    const schedulers: { id: string; every: number; name: string }[] = [];
    const queue = {
      upsertJobScheduler: (id: string, repeat: { every: number }, tpl: { name: string }) => {
        schedulers.push({ id, every: repeat.every, name: tpl.name });
        return Promise.resolve();
      },
    };
    await new PublishingScheduler(queue as never).onApplicationBootstrap();
    expect(schedulers).toEqual([
      { id: 'publish-sweep-every-minute', every: 60_000, name: 'publish-sweep' },
      { id: 'breaking-expiry-every-2-minutes', every: 120_000, name: 'breaking-expiry' },
    ]);
  });

  it('routes the job to the sweep', async () => {
    const calls: string[] = [];
    const processor = new PublishingProcessor(
      { publishDue: () => (calls.push('publish'), Promise.resolve(0)) } as never,
      { expireDue: () => (calls.push('breaking'), Promise.resolve(3)) } as never,
    );
    expect(await processor.process({ name: 'breaking-expiry', data: {} } as never)).toEqual({
      expired: 3,
    });
    expect(calls).toEqual(['breaking']);
  });
});
