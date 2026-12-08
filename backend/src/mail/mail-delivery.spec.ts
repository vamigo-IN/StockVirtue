import 'reflect-metadata';
import { ConflictException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, JobsOptions, UnrecoverableError } from 'bullmq';
import { AuditService } from '../audit/audit.service';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import { AccountErasureService } from '../privacy/account-erasure.service';
import { PrivacyRetentionService } from '../privacy/privacy-retention.service';
import { StaffPrincipal } from '../staff/staff-request';
import { StaffService } from '../staff/staff.service';
import {
  deliverySource,
  MailAdminService,
  retryBlocked,
} from './mail-admin.service';
import { MailDeliveries, STALE_QUEUED_MS } from './mail-deliveries';
import {
  MailBull,
  MailJobHandle,
  MailQueue,
  MailQueueHandle,
  MailWorkerHandle,
} from './mail-queue';
import { MailJobProcessor, MailWorkers } from './mail.processor';
import { MailService } from './mail.service';
import { MailTransport } from './mail-transport';
import {
  cleanError,
  MailJobData,
  MailLane,
  MailMessage,
  messageOf,
} from './mail.types';

// LOCAL TEST FILE (stream B, round 8: email delivery tracking). Run it,
// never stage it: the owner pushes release code only.

// firebase-admin/auth pulls in an ESM-only package Jest can't load; the
// services here only need the class as a provider token.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

Logger.overrideLogger(false);

const CODE = '483920';
const DAY = 86_400_000;
const STAFF_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_STAFF_ID = '22222222-2222-4222-8222-222222222222';

// ─── An in-memory email_deliveries table ──────────────────────────────────

type Row = Record<string, unknown> & { id: string };

function matches(row: Row, where?: Record<string, unknown>): boolean {
  if (!where) return true;
  return Object.entries(where).every(([key, cond]) => {
    if (key === 'OR') {
      return (cond as Record<string, unknown>[]).some((w) => matches(row, w));
    }
    const value = row[key];
    if (cond !== null && typeof cond === 'object' && !(cond instanceof Date)) {
      const c = cond as {
        in?: unknown[];
        lt?: Date;
        gte?: Date;
        contains?: string;
      };
      if (c.in) return c.in.includes(value);
      let ok = true;
      if (c.lt) ok &&= value instanceof Date && value < c.lt;
      if (c.gte) ok &&= value instanceof Date && value >= c.gte;
      if (c.contains !== undefined) {
        ok &&= typeof value === 'string' && value.includes(c.contains);
      }
      return ok;
    }
    return value === cond;
  });
}

class FakeDb {
  rows: Row[] = [];
  down = false;
  audits: unknown[] = [];
  staff = [{ id: STAFF_ID, displayName: 'Asha' }];

  emailDelivery = {
    create: ({ data }: { data: Row }) => {
      if (this.down) {
        return Promise.reject(new Error("Can't reach database server"));
      }
      if (
        data.idempotencyKey &&
        this.rows.some((r) => r.idempotencyKey === data.idempotencyKey)
      ) {
        return Promise.reject(
          Object.assign(new Error('Unique constraint failed'), {
            code: 'P2002',
          }),
        );
      }
      const now = new Date();
      const row: Row = {
        subject: null,
        status: 'QUEUED',
        attempts: 0,
        lastError: null,
        jobId: null,
        idempotencyKey: null,
        sensitive: false,
        requestedBy: 'system',
        requestedByStaffId: null,
        requestedByUserId: null,
        contextType: null,
        contextId: null,
        alertDismissedAt: null,
        createdAt: now,
        updatedAt: now,
        sentAt: null,
        failedAt: null,
        ...data,
      };
      this.rows.push(row);
      return Promise.resolve(row);
    },
    findUnique: ({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(this.rows.find((r) => matches(r, where)) ?? null),
    findUniqueOrThrow: ({ where }: { where: Record<string, unknown> }) => {
      const row = this.rows.find((r) => matches(r, where));
      return row ? Promise.resolve(row) : Promise.reject(new Error('none'));
    },
    findMany: ({
      where,
      take,
      skip,
    }: {
      where?: Record<string, unknown>;
      take?: number;
      skip?: number;
    }) => {
      const found = this.rows
        .filter((r) => matches(r, where))
        .sort(
          (a, b) =>
            (b.createdAt as Date).getTime() - (a.createdAt as Date).getTime(),
        );
      return Promise.resolve(
        found.slice(skip ?? 0, take ? (skip ?? 0) + take : undefined),
      );
    },
    updateMany: ({
      where,
      data,
    }: {
      where: Record<string, unknown>;
      data: Record<string, unknown>;
    }) => {
      if (this.down) {
        return Promise.reject(new Error("Can't reach database server"));
      }
      let count = 0;
      for (const r of this.rows) {
        if (matches(r, where)) {
          Object.assign(r, data, { updatedAt: new Date() });
          count++;
        }
      }
      return Promise.resolve({ count });
    },
    deleteMany: ({ where }: { where: Record<string, unknown> }) => {
      const before = this.rows.length;
      this.rows = this.rows.filter((r) => !matches(r, where));
      return Promise.resolve({ count: before - this.rows.length });
    },
    count: ({ where }: { where?: Record<string, unknown> }) =>
      Promise.resolve(this.rows.filter((r) => matches(r, where)).length),
    groupBy: ({ where }: { where?: Record<string, unknown> }) => {
      const counts = new Map<string, number>();
      for (const r of this.rows.filter((x) => matches(x, where))) {
        counts.set(
          r.status as string,
          (counts.get(r.status as string) ?? 0) + 1,
        );
      }
      return Promise.resolve(
        [...counts].map(([status, n]) => ({ status, _count: { _all: n } })),
      );
    },
  };

  staffProfile = {
    findMany: ({ where }: { where: { id: { in: string[] } } }) =>
      Promise.resolve(this.staff.filter((s) => where.id.in.includes(s.id))),
  };

  get prisma(): PrismaService {
    return this as unknown as PrismaService;
  }

  only(): Row {
    expect(this.rows).toHaveLength(1);
    return this.rows[0];
  }
}

// ─── A BullMQ stand-in ────────────────────────────────────────────────────

interface Added {
  queue: string;
  data: MailJobData;
  opts: JobsOptions;
}

class FakeBull implements MailBull {
  added: Added[] = [];
  mode: null | 'down' = null;
  states = new Map<string, string>();
  jobs = new Map<string, MailJobHandle & { retried: unknown[] }>();
  workers: {
    name: string;
    listeners: Map<string, (...args: unknown[]) => void>;
  }[] = [];

  queue(name: string): MailQueueHandle {
    return {
      add: (_n: string, data: MailJobData, opts: JobsOptions) => {
        if (this.mode === 'down') {
          return Promise.reject(
            new Error(
              "Stream isn't writeable and enableOfflineQueue options is false",
            ),
          );
        }
        this.added.push({ queue: name, data, opts });
        const id = opts.jobId ?? String(this.added.length);
        return Promise.resolve({ id, remove: () => Promise.resolve() });
      },
      getJobState: (id: string) =>
        Promise.resolve(this.states.get(id) ?? 'unknown'),
      getFailed: () => Promise.resolve([]),
      clean: () => Promise.resolve([]),
      getJob: (id: string) => Promise.resolve(this.jobs.get(id)),
      on: () => undefined,
      close: () => Promise.resolve(),
    };
  }

  worker(name: string): MailWorkerHandle {
    const listeners = new Map<string, (...args: unknown[]) => void>();
    this.workers.push({ name, listeners });
    return {
      on: (event: string, listener: (...args: unknown[]) => void) => {
        listeners.set(event, listener);
        return undefined;
      },
      close: () => Promise.resolve(),
    } as MailWorkerHandle;
  }

  /** A failed job still in Redis (bulk keeps them a week). */
  failedJob(id: string, data: MailJobData, state = 'failed') {
    const job = {
      data,
      failedReason: 'timeout',
      attemptsMade: 8,
      retried: [] as unknown[],
      getState: () => Promise.resolve(state),
      retry: (s?: 'failed', o?: unknown) => {
        job.retried.push([s, o]);
        return Promise.resolve();
      },
    };
    this.jobs.set(id, job);
    return job;
  }
}

function config() {
  const values: Record<string, unknown> = {
    nodeEnv: 'test',
    smtp: {
      host: 'smtp.test',
      port: 587,
      secure: false,
      user: 'mailer',
      pass: 'not-a-real-password',
      from: 'StockVirtue <no-reply@stockvirtue.com>',
      siteUrl: 'https://stockvirtue.com',
      assetsUrl: 'https://stockvirtue.com/email',
    },
    mail: {
      priorityConcurrency: 4,
      priorityPool: 2,
      priorityAttempts: 4,
      bulkConcurrency: 2,
      bulkPool: 2,
      bulkRateMax: 5,
      bulkRateWindowMs: 1000,
      bulkAttempts: 8,
      bulkBackoffMs: 60_000,
      enqueueTimeoutMs: 200,
      tradeSummaryEnabled: true,
    },
    queue: { prefix: 'sv' },
    redis: { host: 'localhost', port: 6379, password: '' },
    newsroom: {
      portalUrl: 'https://stockvirtue.com/admin',
      inviteTtlHours: 72,
    },
    site: { adminKey: '' },
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<
    AppConfig,
    true
  >;
}

function setup(opts: { configured?: boolean } = {}) {
  const cfg = config();
  const db = new FakeDb();
  const bull = new FakeBull();
  const delivered: { lane: MailLane; message: MailMessage }[] = [];
  const transport = {
    configured: opts.configured ?? true,
    deliver: jest.fn((lane: MailLane, message: MailMessage) => {
      delivered.push({ lane, message });
      return Promise.resolve();
    }),
  } as unknown as MailTransport & { deliver: jest.Mock };
  const deliveries = new MailDeliveries(db.prisma);
  const queue = new MailQueue(cfg, bull);
  const mail = new MailService(cfg, transport, queue, deliveries);
  const processor = new MailJobProcessor(transport, deliveries);
  const audit = {
    recordSafely: jest.fn((e: unknown) => {
      db.audits.push(e);
      return Promise.resolve();
    }),
  } as unknown as AuditService;
  const admin = new MailAdminService(db.prisma, queue, deliveries, audit, cfg);
  return {
    cfg,
    db,
    bull,
    transport,
    delivered,
    deliveries,
    queue,
    mail,
    processor,
    admin,
  };
}

/** A BullMQ job as the worker hands it to the processor. */
function jobOf(added: Added, attemptsMade = 0) {
  const job = {
    id: String(added.opts.jobId ?? 'job-1'),
    data: added.data,
    opts: { attempts: added.opts.attempts },
    attemptsMade,
    updateData: jest.fn((d: MailJobData) => {
      job.data = d;
      return Promise.resolve();
    }),
  };
  return job as typeof job & Job<MailJobData>;
}

function staff(id = STAFF_ID, permissions: string[] = []): StaffPrincipal {
  return {
    sessionId: 's',
    staffId: id,
    userId: `user-${id.slice(0, 4)}`,
    email: 'asha@stockvirtue.test',
    displayName: 'Asha',
    roles: ['EDITOR'],
    permissions: new Set(permissions),
    ip: null,
    userAgent: null,
  };
}

const smtpDown = () =>
  Object.assign(new Error('Connection timeout'), { code: 'ETIMEDOUT' });

async function invite(
  s: ReturnType<typeof setup>,
  to = 'new@x.test',
  sender = staff(),
) {
  return s.mail.sendStaffInvitation(to, {
    inviterName: 'Asha',
    roleNames: ['Editor'],
    acceptUrl: 'https://stockvirtue.com/admin/invite#token=secret-token-123',
    expiresAt: new Date('2026-12-04T10:00:00Z'),
    sender: { kind: 'staff', staffId: sender.staffId, userId: sender.userId },
    invitationId: 'inv-1',
  });
}

// ─── The row's life ───────────────────────────────────────────────────────

describe('the delivery log follows each email', () => {
  it('queued -> sent: a row when asked for, then the worker records the send', async () => {
    const s = setup();
    const receipt = await s.mail.notify(
      'Asha@X.test',
      'Your referral bonus is in',
      'Bonus',
      '<p>Bonus</p>',
      'Bonus',
      { kind: 'referral' },
    );
    const row = s.db.only();
    expect(receipt).toEqual({ deliveryId: row.id, status: 'queued' });
    expect(row).toMatchObject({
      lane: 'bulk',
      kind: 'referral',
      recipient: 'asha@x.test',
      subject: 'Your referral bonus is in',
      status: 'QUEUED',
      requestedBy: 'system',
      sensitive: false,
      jobId: row.id,
    });
    // The job carries its row, under the row's id.
    expect(s.bull.added[0].data.deliveryId).toBe(row.id);
    expect(s.bull.added[0].opts.jobId).toBe(row.id);

    await expect(
      s.processor.process('bulk', jobOf(s.bull.added[0])),
    ).resolves.toEqual({ sent: true });
    expect(row).toMatchObject({ status: 'SENT', attempts: 1 });
    expect(row.sentAt).toBeInstanceOf(Date);
  });

  it('queued -> retrying -> failed after the last try, with a clean error', async () => {
    const s = setup();
    await invite(s);
    const row = s.db.only();
    expect(row).toMatchObject({
      kind: 'staff-invite',
      sensitive: true,
      requestedBy: 'staff',
      requestedByStaffId: STAFF_ID,
      contextType: 'StaffInvitation',
      contextId: 'inv-1',
    });
    s.transport.deliver.mockRejectedValue(smtpDown());
    const added = s.bull.added[0];
    for (let made = 0; made < 7; made++) {
      await expect(
        s.processor.process('bulk', jobOf(added, made)),
      ).rejects.toThrow('Connection timeout');
      expect(row).toMatchObject({ status: 'QUEUED', attempts: made + 1 });
      expect(row.lastError).toBe('Connection timeout');
    }
    const last = jobOf(added, 7);
    await expect(s.processor.process('bulk', last)).rejects.toThrow(
      'Connection timeout',
    );
    expect(row).toMatchObject({ status: 'FAILED', attempts: 8 });
    expect(row.failedAt).toBeInstanceOf(Date);
    expect(row.alertDismissedAt).toBeNull();
    // The private link left Redis with the failure.
    expect(JSON.stringify(last.data)).not.toContain('secret-token-123');
  });

  it('a permanent SMTP refusal fails at once', async () => {
    const s = setup();
    await s.mail.notify('a@x.test', 's', 'h', '<p>x</p>', 'x');
    s.transport.deliver.mockRejectedValueOnce(
      Object.assign(new Error('550 5.1.1 <a@x.test>: mailbox unavailable'), {
        responseCode: 550,
      }),
    );
    await expect(
      s.processor.process('bulk', jobOf(s.bull.added[0])),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(s.db.only()).toMatchObject({
      status: 'FAILED',
      attempts: 1,
      lastError: '550 5.1.1 <[address]>: mailbox unavailable',
    });
  });

  it('a code that expired while waiting is dropped, not sent, and keeps no subject', async () => {
    const s = setup();
    await s.mail.sendOtpEmail('a@x.test', CODE, 600);
    const row = s.db.only();
    expect(row).toMatchObject({
      lane: 'priority',
      kind: 'verify-code',
      subject: null,
      sensitive: true,
    });
    const added = s.bull.added[0];
    added.data.expiresAt = Date.now() - 5_000;
    await expect(
      s.processor.process('priority', jobOf(added)),
    ).rejects.toBeInstanceOf(UnrecoverableError);
    expect(s.transport.deliver).not.toHaveBeenCalled();
    expect(row).toMatchObject({ status: 'DROPPED', attempts: 1 });
    expect(String(row.lastError)).toMatch(/^Dropped: the code expired/);
    // No code anywhere in the log.
    expect(JSON.stringify(s.db.rows)).not.toContain(CODE);
  });

  it('Redis down: the code goes directly and the row says so', async () => {
    const s = setup();
    s.bull.mode = 'down';
    await s.mail.sendOtpEmail('a@x.test', CODE, 600);
    expect(s.delivered).toHaveLength(1);
    expect(s.db.only()).toMatchObject({
      status: 'DIRECT_SENT',
      attempts: 1,
      jobId: null,
    });
  });

  it('a direct send that fails is FAILED, and the caller (who got the error) gets no extra alert', async () => {
    const s = setup();
    s.bull.mode = 'down';
    s.transport.deliver.mockRejectedValueOnce(smtpDown());
    await expect(invite(s)).rejects.toThrow('Connection timeout');
    const row = s.db.only();
    expect(row).toMatchObject({ status: 'FAILED', attempts: 1 });
    expect(row.alertDismissedAt).toBeInstanceOf(Date);
    await expect(s.admin.alerts(staff())).resolves.toEqual({ items: [] });
  });

  it('the inactivity notice (direct) is recorded as DIRECT_SENT', async () => {
    const s = setup();
    const message = { to: 'a@x.test', subject: 's', html: 'h', text: 't' };
    await expect(
      s.mail.enqueue('bulk', message, {
        kind: 'inactivity-notice',
        direct: true,
      }),
    ).resolves.toMatchObject({ via: 'direct', lane: 'bulk' });
    expect(s.bull.added).toHaveLength(0);
    expect(s.db.only()).toMatchObject({
      kind: 'inactivity-notice',
      status: 'DIRECT_SENT',
      jobId: null,
    });
  });

  it('an unavailable database never stops an email: it goes untracked', async () => {
    const s = setup();
    s.db.down = true;
    const receipt = await s.mail.notify('a@x.test', 's', 'h', '<p>x</p>', 'x');
    expect(receipt).toEqual({ deliveryId: null, status: 'queued' });
    expect(s.bull.added).toHaveLength(1);
    expect(s.bull.added[0].data.deliveryId).toBeUndefined();
    // …and the worker still sends it.
    await expect(
      s.processor.process('bulk', jobOf(s.bull.added[0])),
    ).resolves.toEqual({ sent: true });
  });

  it('a status write that fails never fails (or re-sends) a sent email', async () => {
    const s = setup();
    await s.mail.notify('a@x.test', 's', 'h', '<p>x</p>', 'x');
    s.db.down = true;
    await expect(
      s.processor.process('bulk', jobOf(s.bull.added[0])),
    ).resolves.toEqual({ sent: true });
    expect(s.transport.deliver).toHaveBeenCalledTimes(1);
  });

  it('development without SMTP logs a line and keeps no row', async () => {
    const s = setup({ configured: false });
    const receipt = await s.mail.notify('a@x.test', 's', 'h', '<p>x</p>', 'x');
    expect(receipt).toEqual({ deliveryId: null, status: 'sent' });
    expect(s.db.rows).toHaveLength(0);
  });
});

// ─── Duplicate prevention ─────────────────────────────────────────────────

describe('one logical email per idempotency key', () => {
  const summary = (s: ReturnType<typeof setup>) =>
    s.mail.enqueue(
      'bulk',
      { to: 'a@x.test', subject: 'Your trades', html: '<p>x</p>', text: 'x' },
      {
        kind: 'trade-summary',
        jobId: 'trade-summary:u1:2026-12-01',
        dedupe: { id: 'trade-summary:u1:2026-12-01', ttlMs: 3 * DAY },
        directFallback: false,
      },
    );

  it('a re-run while the first is still queued: same row, same job id (BullMQ keeps one)', async () => {
    const s = setup();
    const first = await summary(s);
    const again = await summary(s);
    expect(s.db.rows).toHaveLength(1);
    expect(first).toMatchObject({ deliveryId: s.db.rows[0].id });
    expect(again).toMatchObject({ deliveryId: s.db.rows[0].id });
    expect(s.bull.added.map((a) => a.opts.jobId)).toEqual([
      'trade-summary:u1:2026-12-01',
      'trade-summary:u1:2026-12-01',
    ]);
    expect(s.db.rows[0].idempotencyKey).toBe('trade-summary:u1:2026-12-01');
  });

  it('a re-run after it was sent (or failed for good) sends nothing', async () => {
    const s = setup();
    await summary(s);
    await s.processor.process('bulk', jobOf(s.bull.added[0]));
    const again = await summary(s);
    expect(again).toMatchObject({ duplicate: true, status: 'sent' });
    expect(s.bull.added).toHaveLength(1);
    expect(s.db.rows).toHaveLength(1);

    s.db.rows[0].status = 'FAILED';
    await expect(summary(s)).resolves.toMatchObject({
      duplicate: true,
      status: 'failed',
    });
    expect(s.bull.added).toHaveLength(1);
  });

  it("when Redis refused the first try, the caller's retry is not mistaken for a duplicate", async () => {
    const s = setup();
    s.bull.mode = 'down';
    await expect(summary(s)).rejects.toThrow(/enableOfflineQueue/);
    // The row of an email never accepted is removed, so the retry can send.
    expect(s.db.rows).toHaveLength(0);
    s.bull.mode = null;
    // (the queue skips Redis for a few seconds after a failure)
    (s.queue as unknown as { skipUntil: number }).skipUntil = 0;
    await summary(s);
    expect(s.bull.added).toHaveLength(1);
    expect(s.db.only()).toMatchObject({ status: 'QUEUED' });
  });

  it('emails without a key are separate emails (each sign-in code is new)', async () => {
    const s = setup();
    await s.mail.sendOtpEmail('a@x.test', '111111', 600);
    await s.mail.sendOtpEmail('a@x.test', '222222', 600);
    expect(s.db.rows).toHaveLength(2);
    expect(s.db.rows.every((r) => r.idempotencyKey === null)).toBe(true);
  });
});

// ─── Telling the sender ───────────────────────────────────────────────────

describe('a failure after every retry reaches whoever asked for the email', () => {
  async function failForGood(s: ReturnType<typeof setup>) {
    s.transport.deliver.mockRejectedValue(smtpDown());
    await s.processor
      .process('bulk', jobOf(s.bull.added[0], 7))
      .catch(() => undefined);
  }

  it('the inviter sees an alert with where to resend it; nobody else does', async () => {
    const s = setup();
    const errors = jest.spyOn(Logger.prototype, 'error');
    await invite(s);
    await failForGood(s);
    const { items } = await s.admin.alerts(staff());
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      deliveryId: s.db.rows[0].id,
      kind: 'staff-invite',
      label: 'Newsroom invitation',
      recipient: 'new@x.test',
      lastError: 'Connection timeout',
      source: {
        label: 'Resend it from Staff → Invitations',
        href: '/admin/staff?tab=invitations',
      },
    });
    await expect(s.admin.alerts(staff(OTHER_STAFF_ID))).resolves.toEqual({
      items: [],
    });
    // One structured error line, with the address masked.
    const line = errors.mock.calls
      .map(([l]) => String(l))
      .find((l) => l.includes('outcome=failed'));
    expect(line).toContain('kind=staff-invite');
    expect(line).toContain('lane=bulk');
    expect(line).toContain(`deliveryId=${s.db.rows[0].id}`);
    expect(line).toContain('attempts=8/8');
    expect(line).toContain('to=n•••@x.test');
    expect(line).not.toContain('new@x.test');
    errors.mockRestore();
  });

  it('the status the portal polls says failed, for the sender only', async () => {
    const s = setup();
    const receipt = await invite(s);
    expect(receipt.status).toBe('queued');
    await expect(
      s.admin.status(staff(), receipt.deliveryId!),
    ).resolves.toMatchObject({ status: 'queued', attempts: 0, maxAttempts: 8 });
    await failForGood(s);
    await expect(
      s.admin.status(staff(), receipt.deliveryId!),
    ).resolves.toMatchObject({ status: 'failed', attempts: 8 });
    await expect(
      s.admin.status(staff(OTHER_STAFF_ID), receipt.deliveryId!),
    ).rejects.toThrow('No email with that id.');
    // …or anyone allowed to see the delivery log.
    await expect(
      s.admin.status(staff(OTHER_STAFF_ID, ['mail.view']), receipt.deliveryId!),
    ).resolves.toMatchObject({ status: 'failed' });
  });

  it('a dismissed alert stays dismissed; an admin retry brings it back if it fails again', async () => {
    const s = setup();
    await s.mail.notify('a@x.test', 'Answer', 'h', '<p>x</p>', 'x', {
      kind: 'privacy-answer',
      sender: { kind: 'staff', staffId: STAFF_ID },
      context: { type: 'PrivacyRequest', id: 'req-1' },
    });
    await failForGood(s);
    const id = s.db.rows[0].id;
    await expect(s.admin.dismiss(staff(OTHER_STAFF_ID), id)).resolves.toEqual({
      ok: true,
      dismissed: 0,
    });
    await s.admin.dismiss(staff(), id);
    await expect(s.admin.alerts(staff())).resolves.toEqual({ items: [] });

    s.bull.failedJob(id, s.bull.added[0].data);
    await s.admin.retry(staff(STAFF_ID, ['mail.manage']), id, {
      ip: null,
      userAgent: null,
    });
    expect(s.db.rows[0]).toMatchObject({
      status: 'QUEUED',
      attempts: 0,
      alertDismissedAt: null,
    });
    await failForGood(s);
    expect((await s.admin.alerts(staff())).items).toHaveLength(1);
  });
});

// ─── Retry from the Email delivery page ───────────────────────────────────

describe('admin retry', () => {
  const failed = (over: Record<string, unknown>) =>
    ({
      status: 'FAILED',
      lane: 'bulk',
      sensitive: false,
      jobId: 'j1',
      ...over,
    }) as Parameters<typeof retryBlocked>[0];

  it('only a failed bulk email without a code or private link can be retried', () => {
    expect(retryBlocked(failed({}))).toBeNull();
    expect(retryBlocked(failed({ sensitive: true }))).toMatch(
      /code or a private link/,
    );
    expect(retryBlocked(failed({ lane: 'priority', sensitive: true }))).toMatch(
      /code or a private link/,
    );
    expect(retryBlocked(failed({ jobId: null }))).toMatch(/without the queue/);
    expect(retryBlocked(failed({ status: 'SENT' }))).toBe(
      'Only failed emails can be retried.',
    );
  });

  it('re-queues the stored job for a full round of tries, and audits it', async () => {
    const s = setup();
    await s.mail.notify('a@x.test', 'Bonus', 'h', '<p>Bonus</p>', 'Bonus', {
      kind: 'referral',
    });
    s.transport.deliver.mockRejectedValue(smtpDown());
    await s.processor
      .process('bulk', jobOf(s.bull.added[0], 7))
      .catch(() => undefined);
    const id = s.db.rows[0].id;
    const job = s.bull.failedJob(id, s.bull.added[0].data);
    const view = await s.admin.retry(staff(STAFF_ID, ['mail.manage']), id, {
      ip: '203.0.113.9',
      userAgent: 'UA',
    });
    expect(job.retried).toEqual([
      ['failed', { resetAttemptsMade: true, resetAttemptsStarted: true }],
    ]);
    expect(view).toMatchObject({ status: 'QUEUED', attempts: 0 });
    expect(s.db.audits).toEqual([
      expect.objectContaining({
        action: 'mail.retry',
        entityType: 'EmailDelivery',
        entityId: id,
      }),
    ]);
  });

  it('refuses an invitation or a code: those go again from their source', async () => {
    const s = setup();
    await invite(s);
    s.transport.deliver.mockRejectedValue(smtpDown());
    await s.processor
      .process('bulk', jobOf(s.bull.added[0], 7))
      .catch(() => undefined);
    const id = s.db.rows[0].id;
    s.bull.failedJob(id, s.bull.added[0].data);
    await expect(
      s.admin.retry(staff(STAFF_ID, ['mail.manage']), id, {
        ip: null,
        userAgent: null,
      }),
    ).rejects.toBeInstanceOf(ConflictException);
    const page = await s.admin.list({ status: 'FAILED' });
    expect(page.items[0]).toMatchObject({
      retryable: false,
      source: { href: '/admin/staff?tab=invitations' },
    });
    expect(page.items[0].retryBlockedReason).toMatch(/private link/);
  });

  it('refuses when the stored copy has expired', async () => {
    const s = setup();
    await s.mail.notify('a@x.test', 's', 'h', '<p>x</p>', 'x');
    s.db.rows[0].status = 'FAILED';
    await expect(
      s.admin.retry(staff(STAFF_ID, ['mail.manage']), s.db.rows[0].id, {
        ip: null,
        userAgent: null,
      }),
    ).rejects.toThrow(/stored copy has expired/);
    expect(s.db.rows[0].status).toBe('FAILED');
  });

  it('the queue refuses a redacted job too', async () => {
    const s = setup();
    s.bull.failedJob('j-red', {
      v: 1,
      lane: 'bulk',
      kind: 'staff-invite',
      to: 'a@x.test',
      subject: 's',
      text: 'removed',
      redacted: true,
    });
    await expect(s.queue.retryFailed('bulk', 'j-red')).resolves.toBe(
      'redacted',
    );
  });
});

// ─── The Email delivery page ──────────────────────────────────────────────

describe('the Email delivery page', () => {
  it('counts by status for 24 hours and 7 days, and filters the log', async () => {
    const s = setup();
    await s.mail.sendOtpEmail('one@x.test', CODE, 600);
    await s.mail.notify('two@y.test', 's', 'h', '<p>x</p>', 'x');
    await invite(s, 'three@x.test');
    s.db.rows[0].status = 'SENT';
    s.db.rows[1].status = 'FAILED';
    // A week-old one counts in the 7 days only.
    s.db.rows[2].createdAt = new Date(Date.now() - 3 * DAY);
    const sum = await s.admin.summary();
    expect(sum.last24h).toMatchObject({ total: 2, sent: 1, failed: 1 });
    expect(sum.last7d).toMatchObject({ total: 3, queued: 1 });
    expect(sum.kinds).toContainEqual({
      key: 'staff-invite',
      label: 'Newsroom invitation',
    });

    const byRecipient = await s.admin.list({ q: '@X.TEST' });
    expect(byRecipient.items.map((i) => i.recipient).sort()).toEqual([
      'one@x.test',
      'three@x.test',
    ]);
    const failedOnly = await s.admin.list({ status: 'FAILED' });
    expect(failedOnly.items.map((i) => i.recipient)).toEqual(['two@y.test']);
    expect(failedOnly.items[0]).toMatchObject({
      retryable: true,
      label: 'Notification',
      requestedBy: { type: 'system', name: null },
    });
    const invites = await s.admin.list({ kind: 'staff-invite', lane: 'bulk' });
    expect(invites.items[0].requestedBy).toEqual({
      type: 'staff',
      name: 'Asha',
    });
    expect(invites).toMatchObject({ page: 1, pageSize: 50, total: 1 });
  });

  it('names where each kind of email can be sent again', () => {
    const base = { contextId: 'x', requestedBy: 'staff', lane: 'bulk' };
    expect(deliverySource({ ...base, contextType: 'PrivacyRequest' })).toEqual({
      label: 'Open the privacy request',
      href: '/admin/privacy?request=x',
    });
    expect(
      deliverySource({
        ...base,
        contextType: 'StaffInvitation',
        requestedBy: 'console',
      }),
    ).toMatchObject({ href: null });
    expect(
      deliverySource({ ...base, contextType: null, lane: 'priority' }),
    ).toEqual({ label: 'The person asks for a new code', href: null });
    expect(deliverySource({ ...base, contextType: null })).toBeNull();
  });
});

// ─── The sweep settles rows nobody recorded ───────────────────────────────

describe('rows stuck as queued', () => {
  function workers(s: ReturnType<typeof setup>, consume: MailLane[]) {
    return new MailWorkers(
      { consume },
      s.cfg,
      s.transport,
      s.processor,
      s.queue,
      s.bull,
      s.deliveries,
    );
  }

  it('are settled from the job: failed -> FAILED (with its reason), gone -> FAILED, waiting -> left alone', async () => {
    const s = setup();
    for (const to of ['a@x.test', 'b@x.test', 'c@x.test', 'd@x.test']) {
      await s.mail.notify(to, 's', 'h', '<p>x</p>', 'x');
    }
    const [failed, gone, waiting, fresh] = s.db.rows;
    for (const r of [failed, gone, waiting]) {
      r.createdAt = new Date(Date.now() - STALE_QUEUED_MS - 60_000);
    }
    s.bull.states.set(failed.jobId as string, 'failed');
    s.bull.failedJob(failed.jobId as string, s.bull.added[0].data);
    s.bull.states.set(waiting.jobId as string, 'delayed');
    s.bull.states.set(fresh.jobId as string, 'unknown');

    await expect(workers(s, ['bulk']).settleStale('bulk')).resolves.toBe(2);
    expect(failed).toMatchObject({ status: 'FAILED', lastError: 'timeout' });
    expect(gone).toMatchObject({ status: 'FAILED' });
    expect(String(gone.lastError)).toMatch(/No outcome was recorded/);
    expect(waiting.status).toBe('QUEUED');
    expect(fresh.status).toBe('QUEUED');
  });

  it("a failure inside BullMQ (not the processor) is recorded from the worker event; the processor's own are not recorded twice", async () => {
    const s = setup();
    await s.mail.notify('a@x.test', 's', 'h', '<p>x</p>', 'x');
    const w = workers(s, ['bulk']);
    w.onApplicationBootstrap();
    const onFailed = s.bull.workers[0].listeners.get('failed')!;
    const added = s.bull.added[0];
    const job = { ...jobOf(added), attemptsMade: 1 };

    // A stalled job that kept restarting: BullMQ fails it itself.
    onFailed(
      job,
      new UnrecoverableError('job started more than allowable limit'),
    );
    await new Promise((r) => setImmediate(r));
    expect(s.db.rows[0]).toMatchObject({
      status: 'FAILED',
      lastError: 'job started more than allowable limit',
    });

    // The processor's own failure arrives here too, already recorded.
    s.db.rows[0].status = 'QUEUED';
    s.transport.deliver.mockRejectedValueOnce(smtpDown());
    let thrown: unknown;
    await s.processor
      .process('bulk', jobOf(added, 0))
      .catch((e: unknown) => (thrown = e));
    const write = jest.spyOn(s.deliveries, 'failed');
    onFailed(job, thrown);
    await new Promise((r) => setImmediate(r));
    expect(write).not.toHaveBeenCalled();
    await w.onApplicationShutdown();
  });
});

// ─── Retention ────────────────────────────────────────────────────────────

describe('the privacy retention sweep', () => {
  it('deletes delivered rows after 30 days and failed ones after 90', async () => {
    const db = new FakeDb();
    const now = new Date('2026-12-01T00:00:00Z');
    const ago = (days: number) => new Date(now.getTime() - days * DAY);
    const add = (id: string, status: string, days: number) =>
      db.rows.push({ id, status, createdAt: ago(days) });
    add('sent-31', 'SENT', 31);
    add('sent-29', 'SENT', 29);
    add('direct-31', 'DIRECT_SENT', 31);
    add('dropped-31', 'DROPPED', 31);
    add('failed-60', 'FAILED', 60);
    add('failed-91', 'FAILED', 91);
    add('queued-40', 'QUEUED', 40);
    add('queued-91', 'QUEUED', 91);
    const nothing = { deleteMany: () => Promise.resolve({ count: 0 }) };
    const tables: Record<string, unknown> = {
      emailDelivery: db.emailDelivery,
    };
    const prisma = new Proxy(tables, {
      get: (t, k: string) => t[k] ?? nothing,
    }) as unknown as PrismaService;
    const erasure = {
      eraseDue: () => Promise.resolve(0),
      sweepInactive: () => Promise.resolve({ noticed: 0, deleted: 0 }),
    } as unknown as AccountErasureService;
    const result = await new PrivacyRetentionService(prisma, erasure).sweep(
      now,
    );
    expect(result.emailDeliveries).toBe(5);
    expect(db.rows.map((r) => r.id).sort()).toEqual([
      'failed-60',
      'queued-40',
      'sent-29',
    ]);
  });
});

// ─── Errors as the log keeps them ─────────────────────────────────────────

describe('cleanError', () => {
  it('keeps SMTP replies readable but drops addresses, links, codes and tokens', () => {
    expect(
      cleanError(new Error('550 5.1.1 <someone@example.com>: unknown')),
    ).toBe('550 5.1.1 <[address]>: unknown');
    expect(
      cleanError(
        new Error(
          `Bad link https://stockvirtue.com/admin/invite#token=abc and code ${CODE}`,
        ),
      ),
    ).toBe('Bad link [link] and code [number]');
    expect(
      cleanError(new Error('token Zm9vYmFyYmF6cXV4cXV1eHF1dXhxdXV4 leaked')),
    ).toBe('token [token] leaked');
    expect(cleanError('word '.repeat(100))).toHaveLength(300);
    expect(cleanError(undefined)).toBe('Unknown error');
  });

  it('nothing the log keeps holds the code, the link or the body', async () => {
    const s = setup();
    await s.mail.sendStaffLoginCode('a@x.test', CODE, 300);
    await invite(s);
    expect(messageOf(s.bull.added[0].data).html).toContain(CODE);
    const logged = JSON.stringify(s.db.rows);
    expect(logged).not.toContain(CODE);
    expect(logged).not.toContain('secret-token-123');
    expect(logged).not.toContain('<p>');
  });
});

// ─── Resend means a fresh invitation, never a replay ──────────────────────

describe('resending a staff invitation', () => {
  it('creates a new invitation (new token) and a new tracked email', async () => {
    const s = setup();
    const invitations: Record<string, unknown>[] = [
      {
        id: '33333333-3333-4333-8333-333333333333',
        email: 'new@x.test',
        roleKeys: ['EDITOR'],
        tokenHash: 'old-hash',
        acceptedAt: null,
        revokedAt: null,
        expiresAt: new Date(Date.now() + DAY),
        createdAt: new Date(),
      },
    ];
    const prisma = {
      emailDelivery: s.db.emailDelivery,
      staffInvitation: {
        findUnique: ({ where }: { where: { id: string } }) =>
          Promise.resolve(invitations.find((i) => i.id === where.id) ?? null),
      },
      role: {
        findMany: () =>
          Promise.resolve([{ key: 'EDITOR', name: 'Editor', permissions: [] }]),
      },
      user: { findUnique: () => Promise.resolve(null) },
      $transaction: (fn: (tx: unknown) => Promise<unknown>) =>
        fn({
          staffInvitation: {
            updateMany: ({ data }: { data: Record<string, unknown> }) => {
              for (const i of invitations) {
                if (!i.acceptedAt && !i.revokedAt) Object.assign(i, data);
              }
              return Promise.resolve({ count: 1 });
            },
            create: ({ data }: { data: Record<string, unknown> }) => {
              const row = {
                id: '44444444-4444-4444-8444-444444444444',
                acceptedAt: null,
                revokedAt: null,
                createdAt: new Date(),
                ...data,
              };
              invitations.push(row);
              return Promise.resolve(row);
            },
          },
        }),
    } as unknown as PrismaService;
    const audit = { record: jest.fn(() => Promise.resolve()) };
    const service = new StaffService(
      prisma,
      {} as never,
      {} as never,
      audit as unknown as AuditService,
      s.mail,
      {} as never,
      s.cfg,
      s.deliveries,
    );
    const actor = { ...staff(), roles: ['SUPER_ADMIN'] };
    const res = await service.resendInvitation(
      actor,
      '33333333-3333-4333-8333-333333333333',
      { ip: null, userAgent: null },
    );
    // The old link stops working; a new one goes out, tracked.
    expect(invitations[0].revokedAt).toBeInstanceOf(Date);
    expect(invitations[1].tokenHash).not.toBe('old-hash');
    expect(res).toMatchObject({
      id: '44444444-4444-4444-8444-444444444444',
      status: 'PENDING',
      lastEmail: { kind: 'staff-invite', status: 'queued' },
    });
    expect(s.db.only()).toMatchObject({
      contextType: 'StaffInvitation',
      contextId: '44444444-4444-4444-8444-444444444444',
      requestedByStaffId: STAFF_ID,
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'staff.invite',
        meta: { resentFrom: '33333333-3333-4333-8333-333333333333' },
      }),
      expect.anything(),
    );
  });
});
