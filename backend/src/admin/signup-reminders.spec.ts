import { Prisma, UserStatus } from '@prisma/client';
import { MailService } from '../mail/mail.service';
import {
  REMINDER_GAP_MS,
  SIGNUP_REMINDER_KIND,
  SignupRemindersProcessor,
  SignupRemindersService,
} from './signup-reminders';

type Person = {
  id: string;
  status: UserStatus;
  displayName: string | null;
  emailAlias: string | null;
  emailVerified: boolean;
  passwordHash: string | null;
  phone: string | null;
  createdAt: Date;
};

const unverified = (id: string, patch: Partial<Person> = {}): Person => ({
  id,
  status: UserStatus.ACTIVE,
  displayName: 'Trader-AB12',
  emailAlias: `${id}@example.com`,
  emailVerified: false,
  passwordHash: 'scrypt$x',
  phone: null,
  createdAt: new Date('2026-12-01T06:30:00Z'),
  ...patch,
});

/** A real MailService's templates, with enqueue mocked. */
function mailMock() {
  const real = new MailService(
    {
      get: (k: string) =>
        k === 'smtp'
          ? {
              siteUrl: 'https://stockvirtue.com',
              assetsUrl: 'https://stockvirtue.com/email',
            }
          : k === 'nodeEnv'
            ? 'test'
            : undefined,
    } as never,
    { configured: true } as never,
    {} as never,
  );
  const enqueue = jest.fn<
    Promise<{
      via: 'queue';
      lane: 'bulk';
      jobId: string;
      deliveryId: string;
    }>,
    [lane: string, message: unknown, opts: unknown]
  >(() =>
    Promise.resolve({
      via: 'queue',
      lane: 'bulk',
      jobId: 'j1',
      deliveryId: '00000000-0000-4000-8000-000000000001',
    }),
  );
  (real as unknown as { enqueue: typeof enqueue }).enqueue = enqueue;
  return { mail: real, enqueue };
}

function setup(batches: Person[][]) {
  const queryRaw = jest.fn();
  for (const b of batches)
    queryRaw.mockResolvedValueOnce(b.map((p) => ({ id: p.id })));
  queryRaw.mockResolvedValue([]);
  const all = new Map(batches.flat().map((p) => [p.id, p]));
  const prisma = {
    $queryRaw: queryRaw,
    user: {
      findMany: jest.fn(({ where }: { where: { id: { in: string[] } } }) =>
        Promise.resolve(where.id.in.map((id) => all.get(id)).filter(Boolean)),
      ),
    },
    signupReminder: {
      create: jest.fn<Promise<unknown>, [args: unknown]>(() =>
        Promise.resolve({}),
      ),
    },
  };
  const { mail, enqueue } = mailMock();
  const config = {
    get: () => ({ siteUrl: 'https://stockvirtue.com' }),
  };
  const svc = new SignupRemindersService(
    prisma as never,
    mail,
    config as never,
  );
  return { svc, prisma, enqueue, queryRaw };
}

/** The SQL text and values of the n-th raw query. */
function sqlOf(q: jest.Mock, n = 0): { text: string; values: unknown[] } {
  const [strings, ...values] = q.mock.calls[n] as [
    TemplateStringsArray,
    ...unknown[],
  ];
  // $queryRaw is called as a tag: rebuild through Prisma.sql for the text.
  const sql = Prisma.sql(strings, ...(values as never[]));
  return { text: sql.text, values: sql.values };
}

describe('SignupRemindersService.run', () => {
  const now = new Date('2026-12-08T05:00:00Z');

  it('emails each person once, on the bulk lane, and records it', async () => {
    const { svc, prisma, enqueue, queryRaw } = setup([
      [unverified('u1'), unverified('u2')],
    ]);
    const res = await svc.run(
      'signup-1-abc',
      { stage: 'unverified', by: 'owner@example.com' },
      undefined,
      now,
    );
    expect(res).toEqual({ sent: 2, skipped: 0, failed: 0 });
    expect(enqueue).toHaveBeenCalledTimes(2);
    const [lane, message, opts] = enqueue.mock.calls[0];
    expect(lane).toBe('bulk');
    expect(message).toMatchObject({
      to: 'u1@example.com',
      subject: 'Finish creating your StockVirtue account',
    });
    expect(opts).toEqual({
      kind: SIGNUP_REMINDER_KIND,
      sender: { kind: 'console' },
      context: { type: 'User', id: 'u1' },
      jobId: 'signup-reminder-signup-1-abc-u1',
      directFallback: false,
    });
    expect(prisma.signupReminder.create).toHaveBeenCalledWith({
      data: {
        userId: 'u1',
        stage: 'unverified',
        deliveryId: '00000000-0000-4000-8000-000000000001',
        sentBy: 'owner@example.com',
      },
    });
    // The query keeps to active people with an email, a day apart, by cursor.
    const first = sqlOf(queryRaw, 0);
    expect(first.text).toContain(`u.status = 'ACTIVE'`);
    expect(first.text).toContain(`u."emailAlias" IS NOT NULL`);
    expect(first.text).toContain('r."createdAt" >');
    expect(first.values).toContainEqual(
      new Date(now.getTime() - REMINDER_GAP_MS),
    );
    expect(first.values).toContain('');
    const second = sqlOf(queryRaw, 1);
    expect(second.values).toContain('u2');
  });

  it('skips anyone whose stage the app now sees differently', async () => {
    const { svc, enqueue } = setup([
      [
        unverified('u1'),
        // Confirmed since: not "unverified" any more.
        unverified('u2', { emailVerified: true }),
      ],
    ]);
    const res = await svc.run(
      's',
      { stage: 'unverified', by: 'a' },
      undefined,
      now,
    );
    expect(res).toEqual({ sent: 1, skipped: 1, failed: 0 });
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('counts failures without recording them, and carries on', async () => {
    const { svc, prisma, enqueue } = setup([
      [unverified('u1'), unverified('u2')],
    ]);
    enqueue.mockRejectedValueOnce(new Error('redis down'));
    const res = await svc.run(
      's',
      { stage: 'unverified', by: 'a' },
      undefined,
      now,
    );
    expect(res).toEqual({ sent: 1, skipped: 0, failed: 1 });
    expect(prisma.signupReminder.create).toHaveBeenCalledTimes(1);
  });

  it('for ticked people, counts the ones the query left out as skipped', async () => {
    const { svc, queryRaw } = setup([[unverified('u1')]]);
    const res = await svc.run(
      's',
      { stage: 'unverified', ids: ['u1', 'u2', 'u3'], q: 'ignored', by: 'a' },
      undefined,
      now,
    );
    expect(res).toEqual({ sent: 1, skipped: 2, failed: 0 });
    const first = sqlOf(queryRaw, 0);
    expect(first.text).toContain('u.id IN (');
    expect(first.values).toEqual(expect.arrayContaining(['u1', 'u2', 'u3']));
    // The search doesn't narrow ticked people.
    expect(first.values).not.toContain('%ignored%');
  });

  it('reports progress after each batch', async () => {
    const { svc } = setup([[unverified('u1')], [unverified('u2')]]);
    const progress = jest.fn(() => Promise.resolve());
    await svc.run('s', { stage: 'unverified', by: 'a' }, progress, now);
    expect(progress.mock.calls).toEqual([
      [{ sent: 1, skipped: 0, failed: 0 }],
      [{ sent: 2, skipped: 0, failed: 0 }],
    ]);
  });
});

describe('the reminder emails', () => {
  const { svc } = setup([]);

  it('asks an unconfirmed sign-up to sign in for a fresh code', () => {
    const m = svc.message(unverified('u1'), 'unverified');
    expect(m.subject).toBe('Finish creating your StockVirtue account');
    expect(m.text).toContain('1 December 2026');
    expect(m.text).toContain('https://stockvirtue.com/download');
    expect(m.text).toContain('Forgot password');
    expect(m.html).toContain('Open StockVirtue');
    // Never greets by the placeholder name.
    expect(m.html).not.toContain('Trader-AB12');
    expect(m.text).not.toContain('Trader-AB12');
  });

  it('tells a signed-in person exactly what their profile lacks', () => {
    const m = svc.message(
      unverified('u2', { emailVerified: true, displayName: 'Asha' }),
      'incomplete',
    );
    expect(m.subject).toBe('Finish setting up your StockVirtue profile');
    expect(m.text).toContain('Hi Asha,');
    expect(m.text).toContain('your mobile number');
    expect(m.text).not.toContain('your name');
    const n = svc.message(
      unverified('u3', { emailVerified: true }),
      'incomplete',
    );
    expect(n.text).toContain('Hello,');
    expect(n.text).toContain('your name and your mobile number');
  });

  it('escapes the name in the HTML', () => {
    const m = svc.message(
      unverified('u4', {
        emailVerified: true,
        displayName: '<b>Eve</b>',
      }),
      'incomplete',
    );
    expect(m.html).toContain('Hi &lt;b&gt;Eve&lt;/b&gt;,');
    expect(m.html).not.toContain('<b>Eve</b>');
  });
});

describe('SignupRemindersProcessor', () => {
  it('fails the job when nothing could be queued, so BullMQ retries', async () => {
    const run = jest.fn(() =>
      Promise.resolve({ sent: 0, skipped: 0, failed: 3 }),
    );
    const p = new SignupRemindersProcessor({ run } as never);
    await expect(
      p.process({
        id: 'signup-1',
        name: 'send',
        data: { stage: 'unverified', by: 'a' },
        updateProgress: jest.fn(),
      } as never),
    ).rejects.toThrow('No reminder could be queued');
  });

  it('passes the job id as the send id and returns the counts', async () => {
    const run = jest.fn<
      Promise<{ sent: number; skipped: number; failed: number }>,
      [send: string, ...rest: unknown[]]
    >(() => Promise.resolve({ sent: 2, skipped: 1, failed: 1 }));
    const p = new SignupRemindersProcessor({ run } as never);
    const res = await p.process({
      id: 'signup-9',
      name: 'send',
      data: { stage: 'incomplete', by: 'a' },
      updateProgress: jest.fn(),
    } as never);
    expect(res).toEqual({ sent: 2, skipped: 1, failed: 1 });
    expect(run.mock.calls[0][0]).toBe('signup-9');
  });
});
