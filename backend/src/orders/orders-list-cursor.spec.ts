// firebase-admin is ESM-only under Jest; nothing here touches it.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

import { OrdersService } from './orders.service';

interface Row {
  id: string;
  userId: string;
  status: string;
  createdAt: Date;
}

type Where = {
  id?: string | { lt: string };
  userId?: string;
  status?: string;
  createdAt?: Date | { lt: Date };
  OR?: Where[];
};

/** Evaluates the where/orderBy shapes OrdersService.list uses. */
function matches(r: Row, w: Where): boolean {
  if (w.userId !== undefined && r.userId !== w.userId) return false;
  if (w.status !== undefined && r.status !== w.status) return false;
  if (w.id !== undefined) {
    if (typeof w.id === 'string' ? r.id !== w.id : !(r.id < w.id.lt)) {
      return false;
    }
  }
  if (w.createdAt !== undefined) {
    const t = r.createdAt.getTime();
    if (w.createdAt instanceof Date) {
      if (t !== w.createdAt.getTime()) return false;
    } else if (!(t < w.createdAt.lt.getTime())) {
      return false;
    }
  }
  if (w.OR && !w.OR.some((o) => matches(r, o))) return false;
  return true;
}

function service(rows: Row[]) {
  const svc = Object.create(OrdersService.prototype) as OrdersService;
  const order = {
    findFirst: ({ where }: { where: Where }) =>
      Promise.resolve(rows.find((r) => matches(r, where)) ?? null),
    findMany: ({ where, take }: { where: Where; take: number }) =>
      Promise.resolve(
        rows
          .filter((r) => matches(r, where))
          .sort(
            (a, b) =>
              b.createdAt.getTime() - a.createdAt.getTime() ||
              (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
          )
          .slice(0, take),
      ),
  };
  Object.assign(svc, { prisma: { order } });
  return svc;
}

describe('orders list, page by page', () => {
  // 45 orders, several placed in the same millisecond (a basket).
  const rows: Row[] = Array.from({ length: 45 }, (_, i) => ({
    id: `o${String(i).padStart(3, '0')}`,
    userId: 'u1',
    status: i % 3 === 0 ? 'PENDING' : 'FILLED',
    createdAt: new Date(Date.UTC(2026, 11, 1, 9, 15, Math.floor(i / 4))),
  }));
  rows.push({
    id: 'x1',
    userId: 'u2',
    status: 'FILLED',
    createdAt: new Date(),
  });

  it('walks every order once, newest first, with no gaps at ties', async () => {
    const svc = service(rows);
    const seen: string[] = [];
    let before: string | undefined;
    for (let page = 0; page < 10; page++) {
      const got = await svc.list('u1', { limit: 20, before });
      seen.push(...got.map((o) => o.id));
      if (got.length < 20) break;
      before = got[got.length - 1].id;
    }
    const mine = rows.filter((r) => r.userId === 'u1');
    expect(seen).toHaveLength(mine.length);
    expect(new Set(seen).size).toBe(mine.length);
    expect(seen[0]).toBe('o044');
  });

  it('keeps the status filter across pages', async () => {
    const svc = service(rows);
    const first = await svc.list('u1', {
      status: 'PENDING' as never,
      limit: 5,
    });
    const next = await svc.list('u1', {
      status: 'PENDING' as never,
      limit: 20,
      before: first[first.length - 1].id,
    });
    const all = [...first, ...next];
    expect(all.every((o) => o.status === 'PENDING')).toBe(true);
    expect(all).toHaveLength(15);
  });

  it('gives nothing for someone else’s order as the cursor', async () => {
    const svc = service(rows);
    expect(await svc.list('u1', { before: 'x1' })).toEqual([]);
    expect(await svc.list('u1', { before: 'nope' })).toEqual([]);
  });
});
