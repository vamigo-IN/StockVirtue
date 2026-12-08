import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { NewsPushService } from './news-push.service';

// firebase-admin/auth pulls in an ESM-only package Jest can't load.
jest.mock('../../firebase/firebase-admin.service', () => ({ FirebaseAdminService: class FirebaseAdminService {} }));

Logger.overrideLogger(false);

// W7 decision 2, addendum §5.11.8, §10.1 (news-push.service.spec.ts, audiences).
describe('news-push audiences and the app notice gate (§5.11.8)', () => {
  function setup(on: boolean) {
    const queries: Prisma.Sql[] = [];
    const prisma = {
      $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
        queries.push(Prisma.sql(strings, ...values));
        return [];
      },
    };
    const gate = {
      audienceClause: () =>
        on ? Prisma.sql`AND u."noticeVersion" = ${'2027-03'} AND u."adultConfirmedAt" IS NOT NULL` : Prisma.empty,
    };
    const svc = new NewsPushService(prisma as never, {} as never, {} as never, {} as never, {} as never, gate as never, {} as never);
    const priv = svc as unknown as {
      breakingReaders: (after: string) => Promise<unknown[]>;
      stockReaders: (refs: string[], after: string) => Promise<unknown[]>;
    };
    return { queries, priv };
  }
  const flat = (q: Prisma.Sql) => q.sql.replace(/\s+/g, ' ');

  it('while the gate is on, both audience queries skip accounts that haven’t accepted the current version', async () => {
    const { queries, priv } = setup(true);
    await priv.breakingReaders('');
    await priv.stockReaders(['NSE:TCS'], '');
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(flat(q)).toContain(`WHERE u.status = 'ACTIVE' AND u."noticeVersion" = ? AND u."adultConfirmedAt" IS NOT NULL AND COALESCE(`);
      expect(q.values).toContain('2027-03');
    }
  });

  it('with it off, nobody is skipped', async () => {
    const { queries, priv } = setup(false);
    await priv.breakingReaders('');
    await priv.stockReaders(['NSE:TCS'], '');
    expect(queries).toHaveLength(2);
    for (const q of queries) {
      expect(flat(q)).not.toContain('noticeVersion');
      expect(flat(q)).toContain(`WHERE u.status = 'ACTIVE' AND COALESCE(`);
    }
  });
});
