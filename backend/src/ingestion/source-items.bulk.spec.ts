import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { NewsItemStatus } from '@prisma/client';

// firebase-admin is ESM-only under Jest; nothing here touches it.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

import { itemBulkSkip, SourceItemsService } from './source-items.service';
import type { StaffPrincipal } from '../staff/staff-request';

const { NEW, DUPLICATE, DISMISSED, DRAFTED, DELETED } = NewsItemStatus;

function actor(permissions: string[], roles: string[] = []): StaffPrincipal {
  return {
    sessionId: 's1',
    staffId: 'staff-1',
    userId: 'user-1',
    email: 'desk@example.com',
    displayName: 'Desk',
    roles,
    permissions: new Set(permissions),
    ip: null,
    userAgent: null,
  };
}
const triage = actor(['sources.read', 'news.create']);
const editor = actor(['sources.read', 'news.create', 'sources.update']);
const client = { ip: '127.0.0.1', userAgent: 'jest' } as never;

/** A Prisma call's argument, as the tests read it back. */
type Query = {
  where: { status?: unknown } & Record<string, unknown>;
  data?: Record<string, unknown>;
  select?: unknown;
  include?: unknown;
};

function setup(
  items: Array<{
    id: string;
    status: NewsItemStatus;
    articleId?: string | null;
  }> = [],
) {
  const tx = {
    newsSourceItem: {
      updateMany: jest.fn<Promise<{ count: number }>, [args: Query]>(() =>
        Promise.resolve({ count: 0 }),
      ),
      findMany: jest.fn<Promise<Array<{ id: string }>>, [args: Query]>(() =>
        Promise.resolve([]),
      ),
      count: jest.fn<Promise<number>, [args: Query]>(() => Promise.resolve(0)),
    },
  };
  const prisma = {
    newsSourceItem: {
      findMany: jest.fn<Promise<unknown[]>, [args: Query]>(() =>
        Promise.resolve(
          items.map((i) => ({
            id: i.id,
            title: `Headline ${i.id}`,
            status: i.status,
            articleId: i.articleId ?? null,
          })),
        ),
      ),
      findFirst: jest.fn<Promise<unknown>, [args: Query]>(() =>
        Promise.resolve(null),
      ),
      findUnique: jest.fn<Promise<unknown>, [args: Query]>(() =>
        Promise.resolve(null),
      ),
      count: jest.fn<Promise<number>, [args: Query]>(() => Promise.resolve(0)),
      groupBy: jest.fn<Promise<unknown[]>, [args: Query]>(() =>
        Promise.resolve([]),
      ),
    },
    aiJob: { findFirst: jest.fn(() => Promise.resolve(null)) },
    $transaction: jest.fn<
      Promise<unknown>,
      [fn: (t: typeof tx) => unknown, opts?: unknown]
    >((fn) => Promise.resolve(fn(tx))),
  };
  const audit = {
    record: jest.fn<Promise<void>, [entry: unknown, db?: unknown]>(() =>
      Promise.resolve(),
    ),
  };
  const svc = new SourceItemsService(
    prisma as never,
    audit as never,
    {} as never,
    {} as never,
    {} as never,
  );
  return { svc, prisma, tx, audit };
}

describe('itemBulkSkip', () => {
  it('never touches an item a story was started from', () => {
    for (const action of ['dismiss', 'restore', 'delete'] as const) {
      expect(
        itemBulkSkip(action, { status: DRAFTED, articleId: 'a1' }),
      ).toMatch(/story was started/);
      // Linked to a story even if its status says otherwise.
      expect(
        itemBulkSkip(action, { status: DISMISSED, articleId: 'a1' }),
      ).toMatch(/story was started/);
    }
  });

  it('skips what is already in the wanted state', () => {
    expect(
      itemBulkSkip('dismiss', { status: DISMISSED, articleId: null }),
    ).toBe('Already dismissed.');
    expect(itemBulkSkip('restore', { status: NEW, articleId: null })).toBe(
      'Not dismissed.',
    );
    expect(
      itemBulkSkip('dismiss', { status: DUPLICATE, articleId: null }),
    ).toBeNull();
    expect(
      itemBulkSkip('delete', { status: DISMISSED, articleId: null }),
    ).toBeNull();
    expect(itemBulkSkip('delete', { status: NEW, articleId: null })).toBeNull();
  });
});

describe('SourceItemsService.bulk', () => {
  it('needs news.create, and sources.update to delete', async () => {
    const { svc, prisma } = setup([{ id: 'a', status: NEW }]);
    await expect(
      svc.bulk(
        actor(['sources.read']),
        { action: 'dismiss', ids: ['a'] },
        client,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      svc.bulk(triage, { action: 'delete', ids: ['a'] }, client),
    ).rejects.toThrow('sources.update');
    await expect(
      svc.bulkAll(triage, { action: 'delete', status: 'NEW' } as never, client),
    ).rejects.toThrow('sources.update');
    expect(prisma.newsSourceItem.findMany).not.toHaveBeenCalled();
    // Super Admins hold every permission.
    await expect(
      svc.bulk(
        actor([], ['SUPER_ADMIN']),
        { action: 'delete', ids: ['a'] },
        client,
      ),
    ).resolves.toBeDefined();
  });

  it('applies the action to the items it fits, in the order asked', async () => {
    const { svc, tx, audit } = setup([
      { id: 'a', status: NEW },
      { id: 'b', status: DRAFTED, articleId: 'art-1' },
      { id: 'c', status: DISMISSED },
      { id: 'e', status: DELETED },
      { id: 'f', status: DUPLICATE },
    ]);
    // "f" was changed by someone else between the read and the write.
    tx.newsSourceItem.findMany.mockResolvedValueOnce([{ id: 'a' }]);
    const { results } = await svc.bulk(
      triage,
      { action: 'dismiss', ids: ['f', 'a', 'b', 'c', 'd', 'e'] },
      client,
    );
    expect(results).toEqual([
      {
        id: 'f',
        title: 'Headline f',
        outcome: 'failed',
        message: 'Someone changed it meanwhile.',
      },
      { id: 'a', title: 'Headline a', outcome: 'done' },
      {
        id: 'b',
        title: 'Headline b',
        outcome: 'skipped',
        message: 'A story was started from it.',
      },
      {
        id: 'c',
        title: 'Headline c',
        outcome: 'skipped',
        message: 'Already dismissed.',
      },
      {
        id: 'd',
        title: null,
        outcome: 'failed',
        message: 'It’s no longer in the incoming list.',
      },
      {
        id: 'e',
        title: null,
        outcome: 'failed',
        message: 'It’s no longer in the incoming list.',
      },
    ]);
    const [dismissed] = tx.newsSourceItem.updateMany.mock.calls[0];
    expect(dismissed.where).toEqual({
      id: { in: ['f', 'a'] },
      status: { in: [NEW, DUPLICATE] },
    });
    expect(dismissed.data).toMatchObject({
      status: DISMISSED,
      handledById: 'staff-1',
    });
    expect(tx.newsSourceItem.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['f', 'a'] }, status: DISMISSED },
      select: { id: true },
    });
    // One audit entry, written in the same transaction.
    expect(audit.record).toHaveBeenCalledTimes(1);
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'news.item.dismiss',
        entityType: 'NewsSourceItem',
        entityId: 'a',
        meta: { count: 1, ids: ['a'], bulk: true },
      }),
      tx,
    );
  });

  it('deletes by keeping only what stops the feed bringing it back', async () => {
    const { svc, tx } = setup([
      { id: 'a', status: NEW },
      { id: 'c', status: DISMISSED },
    ]);
    tx.newsSourceItem.findMany.mockResolvedValueOnce([
      { id: 'a' },
      { id: 'c' },
    ]);
    await svc.bulk(editor, { action: 'delete', ids: ['a', 'c'] }, client);
    const [arg] = tx.newsSourceItem.updateMany.mock.calls[0];
    expect(arg.where).toEqual({
      id: { in: ['a', 'c'] },
      status: { in: [NEW, DUPLICATE, DISMISSED] },
      articleId: null,
    });
    const { handledAt, ...data } = arg.data ?? {};
    expect(handledAt).toBeInstanceOf(Date);
    expect(data).toEqual({
      status: DELETED,
      handledById: 'staff-1',
      summary: null,
      content: null,
      imageUrl: null,
      author: null,
      feedCategories: [],
      stocks: [],
      stockRefs: [],
      topics: [],
      suggestedCategoryId: null,
    });
    // The fingerprint stays: headline, link and their hashes.
    for (const kept of [
      'title',
      'titleKey',
      'url',
      'urlHash',
      'externalHash',
    ]) {
      expect(arg.data).not.toHaveProperty(kept);
    }
  });

  it('restores only dismissed items, as new', async () => {
    const { svc, tx } = setup([
      { id: 'a', status: NEW },
      { id: 'c', status: DISMISSED },
    ]);
    tx.newsSourceItem.findMany.mockResolvedValueOnce([{ id: 'c' }]);
    const { results } = await svc.bulk(
      triage,
      { action: 'restore', ids: ['a', 'c'] },
      client,
    );
    expect(results.map((r) => r.outcome)).toEqual(['skipped', 'done']);
    expect(tx.newsSourceItem.updateMany).toHaveBeenCalledWith({
      where: { id: { in: ['c'] }, status: { in: [DISMISSED] } },
      data: { status: NEW, handledById: null, handledAt: null },
    });
  });

  it('opens no transaction when nothing applies', async () => {
    const { svc, prisma, audit } = setup([
      { id: 'b', status: DRAFTED, articleId: 'x' },
    ]);
    const { results } = await svc.bulk(
      editor,
      { action: 'delete', ids: ['b'] },
      client,
    );
    expect(results[0].outcome).toBe('skipped');
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('SourceItemsService.remove', () => {
  it('deletes one item', async () => {
    const { svc, tx } = setup([{ id: 'a', status: DUPLICATE }]);
    tx.newsSourceItem.findMany.mockResolvedValueOnce([{ id: 'a' }]);
    await expect(svc.remove(editor, 'a', client)).resolves.toEqual({
      id: 'a',
      deleted: true,
    });
  });

  it('refuses an item behind a story, and says why', async () => {
    const { svc } = setup([{ id: 'b', status: DRAFTED, articleId: 'x' }]);
    const err = await svc.remove(editor, 'b', client).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ConflictException);
    expect((err as Error).message).toMatch(/stays as the story’s source/);
  });

  it('is not found when already gone', async () => {
    const { svc } = setup([{ id: 'e', status: DELETED }]);
    await expect(svc.remove(editor, 'e', client)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    await expect(svc.remove(editor, 'zz', client)).rejects.toBeInstanceOf(
      NotFoundException,
    );
  });
});

describe('SourceItemsService.bulkAll', () => {
  it('acts on what the filters matched when the list was counted', async () => {
    const { svc, prisma, tx, audit } = setup();
    tx.newsSourceItem.count.mockResolvedValueOnce(12);
    tx.newsSourceItem.updateMany.mockResolvedValueOnce({ count: 10 });
    const before = '2026-12-07T10:00:00.000Z';
    const r = await svc.bulkAll(
      triage,
      {
        action: 'dismiss',
        status: 'NEW',
        q: ' rbi ',
        sourceId: 'src-1',
        before,
      } as never,
      client,
    );
    expect(r).toEqual({ changed: 10, left: 2 });
    const matching = {
      AND: [
        {
          status: NEW,
          sourceId: 'src-1',
          title: { contains: 'rbi', mode: 'insensitive' },
        },
        { fetchedAt: { lte: new Date(before) } },
      ],
    };
    expect(tx.newsSourceItem.count).toHaveBeenCalledWith({ where: matching });
    const [changed] = tx.newsSourceItem.updateMany.mock.calls[0];
    expect(changed.where).toEqual({
      AND: [matching, { status: { in: [NEW, DUPLICATE] } }],
    });
    expect(changed.data).toMatchObject({ status: DISMISSED });
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({ timeout: 60_000 });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'news.item.dismiss',
        meta: {
          count: 10,
          everythingMatching: {
            status: 'NEW',
            sourceId: 'src-1',
            q: ' rbi ',
            before,
          },
        },
      }),
      tx,
    );
  });

  it('"delete all" on the All tab never reaches deleted or story items', async () => {
    const { svc, tx, audit } = setup();
    tx.newsSourceItem.count.mockResolvedValueOnce(3);
    tx.newsSourceItem.updateMany.mockResolvedValueOnce({ count: 0 });
    const r = await svc.bulkAll(
      editor,
      { action: 'delete', status: 'ALL' } as never,
      client,
    );
    expect(r).toEqual({ changed: 0, left: 3 });
    const [arg] = tx.newsSourceItem.updateMany.mock.calls[0] as unknown as [
      { where: { AND: [{ AND: [object, object] }, object] }; data: object },
    ];
    expect(arg.where.AND[0].AND[0]).toEqual({ status: { not: DELETED } });
    expect(arg.where.AND[1]).toEqual({
      status: { in: [NEW, DUPLICATE, DISMISSED] },
      articleId: null,
    });
    expect(arg.data).toMatchObject({ status: DELETED, content: null });
    // Nothing changed, nothing to audit.
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('deleted items are gone from the desk', () => {
  it('lists without them and stamps when the list was counted', async () => {
    const { svc, prisma } = setup();
    prisma.newsSourceItem.groupBy.mockResolvedValueOnce([
      { status: NEW, _count: { _all: 4 } },
      { status: DELETED, _count: { _all: 9 } },
    ] as never);
    const page = await svc.list({ status: 'ALL' } as never);
    expect(page.counts).toEqual({
      NEW: 4,
      DRAFTED: 0,
      DUPLICATE: 0,
      DISMISSED: 0,
    });
    expect(Date.parse(page.asOf)).not.toBeNaN();
    const [listed] = prisma.newsSourceItem.findMany.mock.calls[0];
    expect(listed.where.status).toEqual({ not: DELETED });
    const [grouped] = prisma.newsSourceItem.groupBy.mock.calls[0];
    expect(grouped.where.status).toEqual({ not: DELETED });
  });

  it('shows the New tab by default', async () => {
    const { svc, prisma } = setup();
    await svc.list({});
    const [counted] = prisma.newsSourceItem.count.mock.calls[0];
    expect(counted.where.status).toBe(NEW);
  });

  it('cannot open or start a story from a deleted item', async () => {
    const { svc, prisma } = setup();
    await expect(svc.get('e')).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.newsSourceItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'e', status: { not: DELETED } },
      }),
    );
    prisma.newsSourceItem.findUnique.mockResolvedValueOnce({
      id: 'e',
      status: DELETED,
    });
    await expect(
      svc.startStory(triage, 'e', {}, client),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
