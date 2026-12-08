import { BadRequestException } from '@nestjs/common';
import { Prisma, UserStatus } from '@prisma/client';
import { EMPTY_ACCOUNT } from '../users/signup-stage';
import { AdminUsersService, MAX_DELETE_ALL } from './admin-users.service';

function sqlOf(call: unknown[]): { text: string; values: unknown[] } {
  const [strings, ...values] = call as [TemplateStringsArray, ...unknown[]];
  const sql = Prisma.sql(strings, ...(values as never[]));
  return { text: sql.text, values: sql.values };
}

function setup() {
  const tx = {
    user: {
      findMany: jest.fn(),
      deleteMany: jest.fn(),
    },
  };
  const prisma = {
    $queryRaw: jest.fn<Promise<unknown>, unknown[]>(),
    $transaction: jest.fn<
      Promise<unknown>,
      [fn: (t: typeof tx) => unknown, opts?: unknown]
    >((fn) => Promise.resolve(fn(tx))),
    user: { findMany: jest.fn() },
  };
  const queue = {
    add: jest.fn<
      Promise<unknown>,
      [name: string, data: unknown, opts?: unknown]
    >(() => Promise.resolve({})),
    getJobs: jest.fn(() => Promise.resolve([])),
  };
  const svc = new AdminUsersService(prisma as never, queue as never);
  return { svc, prisma, queue, tx };
}

const filter = (stage: string, q = '', reminded = 'any') =>
  ({ stage, q, reminded }) as never;

describe('AdminUsersService.remind', () => {
  it('only for the stages a reminder can help', async () => {
    const { svc, queue } = setup();
    for (const stage of ['all', 'no-contact', 'empty', 'deleted']) {
      await expect(svc.remind(filter(stage), null, 'a')).rejects.toBeInstanceOf(
        BadRequestException,
      );
    }
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('queues nothing when the one-a-day rule leaves nobody', async () => {
    const { svc, prisma, queue } = setup();
    prisma.$queryRaw.mockResolvedValueOnce([
      { matched: 3, reachable: 0, recent: 3 },
    ]);
    const r = await svc.remind(filter('unverified'), null, 'a');
    expect(r).toEqual({ queued: null, matched: 3, reachable: 0, recent: 3 });
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('queues one send for everyone matching, with the filters', async () => {
    const { svc, prisma, queue } = setup();
    prisma.$queryRaw.mockResolvedValueOnce([
      { matched: 10, reachable: 8, recent: 2 },
    ]);
    const r = await svc.remind(
      filter('incomplete', 'gmail', 'never'),
      null,
      'owner@example.com',
    );
    expect(r).toMatchObject({ matched: 10, reachable: 8, recent: 2 });
    expect(r.queued).toMatch(/^signup-\d+-[0-9a-f]{6}$/);
    expect(queue.add).toHaveBeenCalledWith(
      'send',
      {
        stage: 'incomplete',
        q: 'gmail',
        reminded: 'never',
        by: 'owner@example.com',
      },
      expect.objectContaining({
        jobId: r.queued,
        attempts: 3,
      }),
    );
    // Custom BullMQ ids can't contain ":".
    expect(r.queued).not.toContain(':');
    const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
    expect(text).toContain(`u.status = 'ACTIVE'`);
    expect(values).toContain('%gmail%');
  });

  it('queues the ticked people by id, within the stage', async () => {
    const { svc, prisma, queue } = setup();
    prisma.$queryRaw.mockResolvedValueOnce([
      { matched: 2, reachable: 2, recent: 0 },
    ]);
    await svc.remind(filter('unverified', 'ignored'), ['u1', 'u2'], 'a');
    expect(queue.add.mock.calls[0][1]).toEqual({
      stage: 'unverified',
      ids: ['u1', 'u2'],
      by: 'a',
    });
    const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
    expect(text).toContain('u.id IN (');
    expect(values).toEqual(expect.arrayContaining(['u1', 'u2']));
    expect(values).not.toContain('%ignored%');
  });
});

describe('AdminUsersService.deleteEmpty', () => {
  it('only from the no-contact and empty filters', async () => {
    const { svc, prisma } = setup();
    for (const stage of ['all', 'unverified', 'incomplete', 'deleted']) {
      await expect(
        svc.deleteEmpty(filter(stage), ['u1']),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('deletes only accounts that pass the empty check, in one statement', async () => {
    const { svc, prisma, tx } = setup();
    tx.user.findMany.mockResolvedValueOnce([{ id: 'u1' }]);
    tx.user.deleteMany.mockResolvedValueOnce({ count: 1 });
    const r = await svc.deleteEmpty(filter('no-contact'), ['u1', 'u2']);
    expect(r).toEqual({ deleted: ['u1'], kept: 1 });
    // Room for thousands of cascading deletes.
    expect(prisma.$transaction.mock.calls[0][1]).toEqual({ timeout: 60_000 });
    expect(tx.user.findMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1', 'u2'] }, ...EMPTY_ACCOUNT },
      select: { id: true },
    });
    expect(tx.user.deleteMany).toHaveBeenCalledWith({
      where: { id: { in: ['u1'] }, ...EMPTY_ACCOUNT },
    });
  });

  it('rolls back when an account changed between the check and the delete', async () => {
    const { svc, tx } = setup();
    tx.user.findMany.mockResolvedValueOnce([{ id: 'u1' }, { id: 'u2' }]);
    tx.user.deleteMany.mockResolvedValueOnce({ count: 1 });
    await expect(
      svc.deleteEmpty(filter('empty'), ['u1', 'u2']),
    ).rejects.toThrow('Nothing was deleted');
  });

  it('"delete all" takes the empty ones the filters match, capped', async () => {
    const { svc, prisma, tx } = setup();
    prisma.$queryRaw.mockResolvedValueOnce([{ id: 'u7' }]);
    tx.user.findMany.mockResolvedValueOnce([{ id: 'u7' }]);
    tx.user.deleteMany.mockResolvedValueOnce({ count: 1 });
    const r = await svc.deleteEmpty(filter('no-contact', 'trader'), null);
    expect(r).toEqual({ deleted: ['u7'], kept: 0 });
    const { text, values } = sqlOf(prisma.$queryRaw.mock.calls[0]);
    // The empty rule, not just "no contact", whatever the tab.
    expect(text).toContain('NOT EXISTS (SELECT 1 FROM orders o');
    expect(values).toContain('%trader%');
    expect(values).toContain(MAX_DELETE_ALL);
  });

  it('does nothing when there is nothing to delete', async () => {
    const { svc, prisma } = setup();
    prisma.$queryRaw.mockResolvedValueOnce([]);
    expect(await svc.deleteEmpty(filter('empty'), null)).toEqual({
      deleted: [],
      kept: 0,
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });
});

describe('AdminUsersService.list', () => {
  it('shows each account with its stage, reminders and whether it can go', async () => {
    const { svc, prisma } = setup();
    const created = new Date('2026-12-01T00:00:00Z');
    prisma.$queryRaw
      .mockResolvedValueOnce([{ n: 2 }]) // total
      .mockResolvedValueOnce([
        {
          all: 2,
          unverified: 0,
          incomplete: 0,
          'no-contact': 2,
          empty: 1,
          deleted: 0,
        },
      ]) // counts
      .mockResolvedValueOnce([{ id: 'u2' }, { id: 'u1' }]); // page ids
    const row = (id: string, patch: object) => ({
      id,
      displayName: 'Trader-AB12',
      phone: null,
      emailAlias: null,
      emailVerified: false,
      passwordHash: 'h',
      firebaseUid: null,
      status: UserStatus.ACTIVE,
      referralCode: 'R1',
      createdAt: created,
      lastLoginAt: null,
      eraseAfter: null,
      wallet: null,
      staffProfile: null,
      signupReminders: [],
      _count: {
        orders: 0,
        positions: 0,
        referrals: 0,
        ownedRooms: 0,
        roomMemberships: 0,
        walletCredits: 0,
        signupReminders: 0,
      },
      ...patch,
    });
    prisma.user.findMany.mockResolvedValueOnce([
      row('u1', {}),
      row('u2', {
        _count: {
          orders: 4,
          positions: 0,
          referrals: 0,
          ownedRooms: 0,
          roomMemberships: 0,
          walletCredits: 0,
          signupReminders: 2,
        },
        signupReminders: [
          { createdAt: new Date('2026-12-05T00:00:00Z'), stage: 'unverified' },
        ],
      }),
    ]);
    const page = await svc.list(filter('no-contact'), 1);
    // The page keeps the SQL's order (newest first), not findMany's.
    expect(page.rows.map((r) => r.id)).toEqual(['u2', 'u1']);
    expect(page.rows[1]).toMatchObject({
      stage: 'no-contact',
      deletable: true,
      signIn: ['password'],
      reminders: { count: 0, lastAt: null, delivery: null },
    });
    expect(page.rows[0]).toMatchObject({
      deletable: false,
      orderCount: 4,
      reminders: {
        count: 2,
        lastAt: '2026-12-05T00:00:00.000Z',
        lastStage: 'unverified',
      },
    });
    expect(page).toMatchObject({ total: 2, pages: 1, page: 1, sends: [] });
    expect(page.counts['no-contact']).toBe(2);
  });

  it('clamps the page to what exists', async () => {
    const { svc, prisma } = setup();
    prisma.$queryRaw
      .mockResolvedValueOnce([{ n: 30 }])
      .mockResolvedValueOnce([{ all: 30 }])
      .mockResolvedValueOnce([]);
    prisma.user.findMany.mockResolvedValueOnce([]);
    const page = await svc.list(filter('all'), 99);
    expect(page.page).toBe(2);
    const { values } = sqlOf(prisma.$queryRaw.mock.calls[2]);
    expect(values).toEqual([25, 25]);
  });
});
