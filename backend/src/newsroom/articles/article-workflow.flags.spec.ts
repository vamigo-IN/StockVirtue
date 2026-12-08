/* eslint-disable @typescript-eslint/require-await */
// ^ the fakes mirror async APIs.
import 'reflect-metadata';
import { ConflictException, Logger } from '@nestjs/common';
import { NewsStatus } from '@prisma/client';
import { SYSTEM_ROLES } from '../../rbac/rbac.catalog';
import { StaffPrincipal } from '../../staff/staff-request';
import { BreakingExpiry } from '../publishing/breaking-expiry';
import {
  ArticleWorkflowService,
  updateKeepingUpdatedAt,
} from './article-workflow.service';

// K (6 Nov 2026): the Featured and Breaking switches are placement, not edits.
// A live story's byline says "Updated <time>" when updatedAt is more than five
// minutes after its first publication (web news/format.ts wasUpdated), and
// Prisma's @updatedAt stamps every write, so the switches (like the breaking
// sweep and the notification actions) must keep the stored updatedAt.

Logger.overrideLogger(false);

const H = 3_600_000;
const NOW = new Date('2026-11-06T10:00:00.000Z');
/** When the story was last really edited (and first published, a minute before). */
const EDITED = new Date('2026-11-06T06:01:00.000Z');
const FIRST = new Date('2026-11-06T06:00:00.000Z');
/** An editor's save that lands while a switch is being written. */
const SAVED_MEANWHILE = new Date('2026-11-06T09:59:59.500Z');

function staff(role: string): StaffPrincipal {
  const def = SYSTEM_ROLES.find((r) => r.key === role);
  if (!def) throw new Error(role);
  return {
    sessionId: 's',
    staffId: `${role}-id`,
    userId: `${role}-user`,
    email: `${role.toLowerCase()}@sv.test`,
    displayName: role,
    roles: [role],
    permissions: new Set<string>(def.permissions),
    ip: null,
    userAgent: null,
  };
}
const chief = staff('MANAGING_EDITOR');
const client = { ip: '127.0.0.1', userAgent: 'jest' };

interface Row {
  id: string;
  status: NewsStatus;
  title: string;
  createdById: string;
  isFeatured: boolean;
  isBreaking: boolean;
  breakingAt: Date | null;
  notifyOnPublish: boolean;
  publishedAt: Date | null;
  firstPublishedAt: Date | null;
  retractedAt: Date | null;
  updatedAt: Date;
  assignments: { assigneeId: string; role: string; status: string }[];
}

const sameValue = (a: unknown, b: unknown) =>
  a instanceof Date && b instanceof Date
    ? a.getTime() === b.getTime()
    : a === b;

/** Plain equality on the row's own fields; operators (lt, OR …) are the callers' filters. */
function matches(r: Row, where: Record<string, unknown> | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, v]) => {
    if (k === 'AND') {
      return (v as Record<string, unknown>[]).every((w) => matches(r, w));
    }
    if (!(k in r)) return true;
    if (v instanceof Date || v === null || typeof v !== 'object') {
      return sameValue(r[k as keyof Row], v);
    }
    return true;
  });
}

/**
 * A one-story database that behaves like Prisma's @updatedAt: every write
 * stamps updatedAt with the current time unless the write sets it itself.
 */
function setup(over: Partial<Row> = {}) {
  const row: Row = {
    id: 'a1',
    status: NewsStatus.PUBLISHED,
    title: 'Sensex ends 600 points higher',
    createdById: 'someone-else',
    isFeatured: false,
    isBreaking: false,
    breakingAt: null,
    notifyOnPublish: false,
    publishedAt: FIRST,
    firstPublishedAt: FIRST,
    retractedAt: null,
    updatedAt: EDITED,
    assignments: [],
    ...over,
  };
  const write = (data: Partial<Row>) => {
    Object.assign(row, data);
    if (!('updatedAt' in data)) row.updatedAt = new Date(); // @updatedAt
  };
  /** Runs before a conditional write is matched (an editor saving at that moment). */
  let beforeConditionalWrite: (() => void) | null = null;
  const writes: Partial<Row>[] = [];
  const db = {
    newsArticle: {
      findUnique: async () => ({ ...row, pushCampaigns: [] }),
      findMany: async () => [{ ...row }],
      update: async ({ data }: { data: Partial<Row> }) => {
        writes.push(data);
        write(data);
        return { ...row };
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<Row>;
      }) => {
        beforeConditionalWrite?.();
        if (!matches(row, where)) return { count: 0 };
        writes.push(data);
        write(data);
        return { count: 1 };
      },
    },
    notificationCampaign: {
      create: async () => ({ id: 'campaign-1' }),
    },
  };
  const prisma = {
    ...db,
    $transaction: async <T>(fn: (tx: typeof db) => Promise<T>) => fn(db),
  };
  const audits: Record<string, unknown>[] = [];
  const audit = {
    record: async (e: Record<string, unknown>) => void audits.push(e),
  };
  const invalidated: string[] = [];
  const cache = {
    invalidate: async (reason: string) => void invalidated.push(reason),
  };
  const articles = {
    loadAccess: async () => ({ ...row }),
    get: async () => ({ id: row.id }),
  };
  const svc = new ArticleWorkflowService(
    prisma as never,
    audit as never,
    articles as never,
    {} as never,
    cache as never,
  );
  const sweep = new BreakingExpiry(
    prisma as never,
    audit as never,
    cache as never,
  );
  return {
    svc,
    sweep,
    row,
    db,
    writes,
    audits,
    invalidated,
    /** The next `times` conditional writes each find a fresh save (1 ms apart). */
    editMeanwhile: (times = 1) => {
      let saves = 0;
      beforeConditionalWrite = () => {
        if (saves < times) {
          row.title = `Edited ${saves}`;
          row.updatedAt = new Date(SAVED_MEANWHILE.getTime() + saves);
          saves++;
        }
      };
    },
  };
}

beforeEach(() => jest.useFakeTimers({ now: NOW }));
afterEach(() => jest.useRealTimers());

describe('the fake database', () => {
  it('stamps updatedAt on an ordinary write, as Prisma does', async () => {
    const t = setup();
    await t.db.newsArticle.update({ data: { title: 'An edit' } });
    expect(t.row.updatedAt).toEqual(NOW);
  });
});

describe('the Featured and Breaking switches keep a live story’s updated time', () => {
  const cases: {
    name: string;
    before: Partial<Row>;
    flags: { isFeatured?: boolean; isBreaking?: boolean };
    after: Partial<Row>;
  }[] = [
    {
      name: 'Featured on',
      before: {},
      flags: { isFeatured: true },
      after: { isFeatured: true },
    },
    {
      name: 'Featured off',
      before: { isFeatured: true },
      flags: { isFeatured: false },
      after: { isFeatured: false },
    },
    {
      name: 'Breaking on',
      before: {},
      flags: { isBreaking: true },
      after: { isBreaking: true, breakingAt: NOW },
    },
    {
      name: 'Breaking off',
      before: { isBreaking: true, breakingAt: new Date(NOW.getTime() - 2 * H) },
      flags: { isBreaking: false },
      after: { isBreaking: false, breakingAt: null },
    },
  ];
  it.each(cases)('$name', async ({ before, flags, after }) => {
    const t = setup(before);
    await t.svc.setFlags(chief, 'a1', flags, client);
    expect(t.row).toMatchObject(after);
    // The byline's "Updated" time is untouched: only real edits move it.
    expect(t.row.updatedAt).toEqual(EDITED);
    expect(t.writes).toEqual([{ ...after, updatedAt: EDITED }]);
    // The audit row records the switch, not the kept time.
    expect(t.audits).toEqual([
      expect.objectContaining({
        action: 'news.article.flags',
        entityId: 'a1',
        after,
      }),
    ]);
    // Readers' pages refresh for the new placement.
    expect(t.invalidated).toEqual(['flags']);
  });

  it('both switches at once', async () => {
    const t = setup();
    await t.svc.setFlags(
      chief,
      'a1',
      { isFeatured: true, isBreaking: true },
      client,
    );
    expect(t.row).toMatchObject({
      isFeatured: true,
      isBreaking: true,
      breakingAt: NOW,
      updatedAt: EDITED,
    });
  });

  it('a story that isn’t live keeps it too, and nothing is refreshed', async () => {
    const t = setup({
      status: NewsStatus.DRAFT,
      publishedAt: null,
      firstPublishedAt: null,
    });
    await t.svc.setFlags(chief, 'a1', { isFeatured: true }, client);
    expect(t.row.isFeatured).toBe(true);
    expect(t.row.updatedAt).toEqual(EDITED);
    expect(t.invalidated).toEqual([]);
  });

  it('an edit saved at the same moment keeps its own time', async () => {
    const t = setup();
    t.editMeanwhile(1);
    await t.svc.setFlags(chief, 'a1', { isFeatured: true }, client);
    expect(t.row.isFeatured).toBe(true);
    expect(t.row.title).toBe('Edited 0');
    // Neither rolled back to the old time nor stamped with the switch's.
    expect(t.row.updatedAt).toEqual(SAVED_MEANWHILE);
  });

  it('gives up in plain words if the story keeps changing', async () => {
    const t = setup();
    t.editMeanwhile(3);
    await expect(
      t.svc.setFlags(chief, 'a1', { isFeatured: true }, client),
    ).rejects.toThrow(ConflictException);
    t.editMeanwhile(3);
    await expect(
      updateKeepingUpdatedAt(t.db as never, 'a1', { isFeatured: true }),
    ).rejects.toThrow('Try the switch again.');
    expect(t.row.isFeatured).toBe(false);
    expect(t.audits).toEqual([]);
  });
});

describe('the other changes that aren’t edits keep it as well', () => {
  it('the breaking sweep (24 hours after the switch)', async () => {
    const t = setup({
      isBreaking: true,
      breakingAt: new Date(NOW.getTime() - 25 * H),
    });
    expect(await t.sweep.expireDue(NOW)).toBe(1);
    expect(t.row).toMatchObject({ isBreaking: false, breakingAt: null });
    expect(t.row.updatedAt).toEqual(EDITED);
  });

  it('"Send a notification when published" on a story before it goes live', async () => {
    const t = setup({
      status: NewsStatus.SCHEDULED,
      publishedAt: null,
      firstPublishedAt: null,
    });
    await t.svc.setNotify(chief, 'a1', true, client);
    expect(t.row.notifyOnPublish).toBe(true);
    expect(t.row.updatedAt).toEqual(EDITED);
  });

  it('"Send notification now" on a live story (the story isn’t written)', async () => {
    const t = setup({
      publishedAt: new Date(NOW.getTime() - H),
      firstPublishedAt: new Date(NOW.getTime() - H),
    });
    await t.svc.notifyNow(chief, 'a1', client);
    expect(t.writes).toEqual([]);
    expect(t.row.updatedAt).toEqual(EDITED);
  });
});
