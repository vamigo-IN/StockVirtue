import 'reflect-metadata';
import { Logger, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Job, JobsOptions, UnrecoverableError } from 'bullmq';
import { AdminShieldService } from '../admin/admin-shield.service';
import { transformOtp } from '../admin/admin-shield.crypto';
import { AppConfig } from '../config/configuration';
import {
  MailBull,
  MailQueue,
  MailQueueHandle,
  MailWorkerHandle,
} from './mail-queue';
import { MailJobProcessor, MailWorkers } from './mail.processor';
import { MailService } from './mail.service';
import { MailTransport } from './mail-transport';
import {
  MailJobData,
  MailLane,
  MailMessage,
  messageOf,
  REDACTED_TEXT,
  toJobData,
} from './mail.types';

Logger.overrideLogger(false);

const CODE = '483920';

// ─── Fakes ────────────────────────────────────────────────────────────────

interface Added {
  queue: string;
  name: string;
  data: MailJobData;
  opts: JobsOptions;
  remove: jest.Mock;
}

/** A BullMQ stand-in: records adds; each test can make Redis misbehave. */
class FakeBull implements MailBull {
  added: Added[] = [];
  states = new Map<string, string[]>();
  failed: { id: string; data: MailJobData; updateData: jest.Mock }[] = [];
  cleaned: [number, number, string][] = [];
  /** null: Redis answers; otherwise how an add fails. */
  mode: null | 'down' | 'hang' = null;
  /** Adds stuck on a hung Redis: answer() lets one land late. */
  hung: { answer: () => void; remove: jest.Mock }[] = [];
  workers: {
    name: string;
    opts: Record<string, unknown>;
    processor: unknown;
  }[] = [];
  private seq = 0;

  queue(name: string): MailQueueHandle {
    return {
      add: (jobName: string, data: MailJobData, opts: JobsOptions) => {
        if (this.mode === 'down') {
          return Promise.reject(
            new Error(
              "Stream isn't writeable and enableOfflineQueue options is false",
            ),
          );
        }
        const remove = jest.fn(() => Promise.resolve());
        const id = opts.jobId ?? `${++this.seq}`;
        if (this.mode === 'hang') {
          return new Promise<void>((answer) =>
            this.hung.push({ answer: () => answer(), remove }),
          ).then(() => ({ id, remove }));
        }
        this.added.push({ queue: name, name: jobName, data, opts, remove });
        return Promise.resolve({ id, remove });
      },
      getJobState: (id: string) => {
        const seq = this.states.get(id) ?? ['unknown'];
        return Promise.resolve(seq.length > 1 ? seq.shift()! : seq[0]);
      },
      getFailed: () => Promise.resolve(this.failed),
      clean: (grace: number, limit: number, type: 'failed') => {
        this.cleaned.push([grace, limit, type]);
        return Promise.resolve(['old-1']);
      },
      on: () => undefined,
      close: () => Promise.resolve(),
    };
  }

  worker(
    name: string,
    processor: (job: Job<MailJobData>) => Promise<unknown>,
    opts: Record<string, unknown>,
  ): MailWorkerHandle {
    this.workers.push({ name, opts, processor });
    return { on: () => undefined, close: () => Promise.resolve() };
  }
}

function config(over: { nodeEnv?: string; timeoutMs?: number } = {}) {
  const values: Record<string, unknown> = {
    nodeEnv: over.nodeEnv ?? 'test',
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
      enqueueTimeoutMs: over.timeoutMs ?? 200,
      tradeSummaryEnabled: true,
    },
    queue: { prefix: 'sv' },
    redis: { host: 'localhost', port: 6379, password: '' },
    admin: {
      shield: {
        enabled: true,
        otpTtl: 300,
        alertEmail: 'ops@stockvirtue.test',
      },
    },
  };
  return { get: (key: string) => values[key] } as unknown as ConfigService<
    AppConfig,
    true
  >;
}

function setup(
  opts: { configured?: boolean; nodeEnv?: string; timeoutMs?: number } = {},
) {
  const cfg = config(opts);
  const bull = new FakeBull();
  const delivered: { lane: MailLane; message: MailMessage }[] = [];
  const transport = {
    configured: opts.configured ?? true,
    deliver: jest.fn((lane: MailLane, message: MailMessage) => {
      delivered.push({ lane, message });
      return Promise.resolve();
    }),
  } as unknown as MailTransport & { deliver: jest.Mock };
  const queue = new MailQueue(cfg, bull);
  const mail = new MailService(cfg, transport, queue);
  return { cfg, bull, transport, queue, mail, delivered };
}

function fakeJob(
  data: MailJobData,
  opts: { attempts?: number; attemptsMade?: number } = {},
) {
  const job = {
    id: 'job-1',
    data,
    opts: { attempts: opts.attempts ?? 4 },
    attemptsMade: opts.attemptsMade ?? 0,
    updateData: jest.fn((d: MailJobData) => {
      job.data = d;
      return Promise.resolve();
    }),
  };
  return job as typeof job & Job<MailJobData>;
}

const everything = (d: MailJobData) => JSON.stringify(d);

// ─── Routing ──────────────────────────────────────────────────────────────

describe('mail routing', () => {
  const codeSenders: [string, (m: MailService) => Promise<void>, number][] = [
    [
      'sign-up / login verification',
      (m) => m.sendOtpEmail('a@x.test', CODE, 600),
      600,
    ],
    [
      'password reset',
      (m) => m.sendPasswordResetEmail('a@x.test', CODE, 600),
      600,
    ],
    [
      'privacy request code',
      (m) => m.sendPrivacyCode('a@x.test', CODE, 900),
      900,
    ],
    [
      'staff sign-in code',
      (m) => m.sendStaffLoginCode('a@x.test', CODE, 300),
      300,
    ],
    [
      'staff password reset',
      (m) => m.sendStaffPasswordReset('a@x.test', CODE, 900),
      900,
    ],
  ];

  it.each(codeSenders)(
    '%s goes on the priority lane with BullMQ priority 1',
    async (_label, send, ttl) => {
      const { mail, bull, delivered } = setup();
      const before = Date.now();
      await send(mail);
      expect(delivered).toHaveLength(0);
      expect(bull.added).toHaveLength(1);
      const [job] = bull.added;
      expect(job.queue).toBe('mail-priority');
      expect(job.opts.priority).toBe(1);
      expect(job.opts.attempts).toBe(4);
      expect(job.opts.removeOnComplete).toBe(true);
      expect(job.opts.removeOnFail).toEqual({ age: 3600, count: 1000 });
      expect(job.data.sensitive).toBe(true);
      // Dropped once the code no longer works.
      expect(job.data.expiresAt).toBeGreaterThanOrEqual(before + ttl * 1000);
      expect(job.data.expiresAt).toBeLessThanOrEqual(Date.now() + ttl * 1000);
      // The job holds the finished email (so redaction has work to do).
      expect(messageOf(job.data).html).toContain(CODE);
      expect(job.data.text).toContain(CODE);
      expect(job.data.subject).not.toContain(CODE);
    },
  );

  it('the admin sign-in code goes on the priority lane too', async () => {
    const { mail, bull, cfg } = setup();
    const shield = new AdminShieldService(
      cfg,
      {} as never,
      {} as never,
      mail,
      {} as never,
      {} as never,
    );
    const ctx = {
      ip: '203.0.113.9',
      userAgent: 'UA',
      browser: 'Chrome',
      os: 'Windows',
      device: 'Desktop',
      fingerprint: 'f'.repeat(32),
      timezone: 'Asia/Kolkata',
      country: null,
      city: null,
      isp: null,
    };
    const send = (
      shield as unknown as {
        sendOtpEmail: (s: unknown, otp: string, c: unknown) => Promise<unknown>;
      }
    ).sendOtpEmail.bind(shield);
    await send({ id: 'sess-1', createdAt: new Date() }, CODE, ctx);
    expect(bull.added).toHaveLength(1);
    const [job] = bull.added;
    expect(job.queue).toBe('mail-priority');
    expect(job.opts.priority).toBe(1);
    expect(job.data.kind).toBe('admin-login-code');
    expect(job.data.to).toBe('ops@stockvirtue.test');
    expect(job.data.expiresAt).toBeGreaterThan(Date.now() + 290_000);
    expect(messageOf(job.data).html).toContain(transformOtp(CODE));
  });

  it('notifications go on the bulk lane, with no priority and long retries', async () => {
    const { mail, bull } = setup();
    await mail.notify(
      'a@x.test',
      'Your referral bonus is in',
      'Bonus',
      mail.para('Hi'),
      'Hi',
    );
    expect(bull.added).toHaveLength(1);
    const [job] = bull.added;
    expect(job.queue).toBe('mail-bulk');
    expect(job.opts.priority).toBeUndefined();
    expect(job.opts.attempts).toBe(8);
    expect(job.opts.backoff).toEqual({
      type: 'exponential',
      delay: 60_000,
      jitter: 0.2,
    });
    expect(job.opts.removeOnFail).toEqual({ age: 7 * 24 * 3600, count: 500 });
    expect(job.data.sensitive).toBeUndefined();
    expect(job.data.expiresAt).toBeUndefined();
  });

  it('a staff invitation goes on the bulk lane, marked sensitive (its link is a key)', async () => {
    const { mail, bull } = setup();
    await mail.sendStaffInvitation('new@x.test', {
      inviterName: 'Chief',
      roleNames: ['Editor'],
      acceptUrl: 'https://stockvirtue.com/admin/invite#token=secret-token',
      expiresAt: new Date('2026-12-04T10:00:00Z'),
    });
    const [job] = bull.added;
    expect(job.queue).toBe('mail-bulk');
    expect(job.opts.priority).toBeUndefined();
    expect(job.data.sensitive).toBe(true);
  });

  it('long HTML is stored deflated and comes back intact', () => {
    const html = `<p>${'x'.repeat(10_000)}</p>`;
    const data = toJobData(
      'bulk',
      { to: 'a@x.test', subject: 's', html, text: 't' },
      { kind: 'k' },
    );
    expect(data.html).toBeUndefined();
    expect(data.htmlZ!.length).toBeLessThan(1_000);
    expect(messageOf(data).html).toBe(html);
  });

  it('passes a fixed job id, dedupe window and priority to bulk jobs', async () => {
    const { mail, bull } = setup();
    await mail.enqueue(
      'bulk',
      { to: 'a@x.test', subject: 's', html: '<p>x</p>', text: 'x' },
      {
        kind: 'trade-summary',
        jobId: 'trade-summary:u1:2026-12-01',
        dedupe: { id: 'trade-summary:u1:2026-12-01', ttlMs: 1000 },
        priority: 10,
      },
    );
    expect(bull.added[0].opts).toMatchObject({
      jobId: 'trade-summary:u1:2026-12-01',
      deduplication: { id: 'trade-summary:u1:2026-12-01', ttl: 1000 },
      priority: 10,
    });
  });
});

// ─── No SMTP ──────────────────────────────────────────────────────────────

describe('without SMTP', () => {
  it('production still answers 503 for a code email, and queues nothing', async () => {
    const { mail, bull, transport } = setup({
      configured: false,
      nodeEnv: 'production',
    });
    await expect(
      mail.sendOtpEmail('a@x.test', CODE, 600),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    await expect(
      mail.notify('a@x.test', 's', 'h', 'b', 't'),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(bull.added).toHaveLength(0);
    expect(transport.deliver).not.toHaveBeenCalled();
  });

  it('development logs one console line instead of sending', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn');
    const { mail, bull, transport } = setup({
      configured: false,
      nodeEnv: 'development',
    });
    await expect(
      mail.sendOtpEmail('a@x.test', CODE, 600),
    ).resolves.toBeUndefined();
    expect(bull.added).toHaveLength(0);
    expect(transport.deliver).not.toHaveBeenCalled();
    expect(
      warn.mock.calls.some(([line]) =>
        String(line).startsWith('[DEV-EMAIL] to a@x.test'),
      ),
    ).toBe(true);
    warn.mockRestore();
  });
});

// ─── Redis down ───────────────────────────────────────────────────────────

describe('when Redis is down', () => {
  it('sends a code directly, as before the queue, so sign-in never breaks', async () => {
    const { mail, bull, delivered } = setup();
    bull.mode = 'down';
    await mail.sendOtpEmail('a@x.test', CODE, 600);
    expect(delivered).toHaveLength(1);
    expect(delivered[0].lane).toBe('priority');
    expect(delivered[0].message.to).toBe('a@x.test');
    expect(delivered[0].message.html).toContain(CODE);
  });

  it('skips Redis for a while after a failure (no wait per email)', async () => {
    const { mail, bull, delivered } = setup();
    bull.mode = 'down';
    await mail.sendOtpEmail('a@x.test', CODE, 600);
    bull.mode = null;
    await mail.sendPasswordResetEmail('b@x.test', CODE, 600);
    expect(bull.added).toHaveLength(0);
    expect(delivered.map((d) => d.message.to)).toEqual([
      'a@x.test',
      'b@x.test',
    ]);
  });

  it('a hung Redis times out, the code goes directly, and the late job is taken back', async () => {
    const { mail, bull, delivered } = setup({ timeoutMs: 200 });
    bull.mode = 'hang';
    const started = Date.now();
    await mail.sendStaffLoginCode('a@x.test', CODE, 300);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(delivered).toHaveLength(1);
    // Redis answers after all: the job is removed so the code isn't sent twice.
    expect(bull.hung).toHaveLength(1);
    bull.hung[0].answer();
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    expect(bull.hung[0].remove).toHaveBeenCalledTimes(1);
  });

  it('a direct send that fails still fails the caller (as before)', async () => {
    const { mail, bull, transport } = setup();
    bull.mode = 'down';
    transport.deliver.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(mail.sendOtpEmail('a@x.test', CODE, 600)).rejects.toThrow(
      'SMTP down',
    );
  });

  it('a direct email (the DPDP inactivity notice) skips the queue and reports failure to the caller', async () => {
    const { mail, bull, transport, delivered } = setup();
    const message = { to: 'a@x.test', subject: 's', html: 'h', text: 't' };
    await expect(
      mail.enqueue('bulk', message, { kind: 'inactivity-notice', direct: true }),
    ).resolves.toEqual({ via: 'direct', lane: 'bulk' });
    expect(bull.added).toHaveLength(0);
    expect(delivered).toEqual([{ lane: 'bulk', message }]);
    // Redis being fine doesn't matter: a failed SMTP send must reach the
    // caller, which then records nothing and retries on its next sweep.
    transport.deliver.mockRejectedValueOnce(new Error('SMTP down'));
    await expect(
      mail.enqueue('bulk', message, { kind: 'inactivity-notice', direct: true }),
    ).rejects.toThrow('SMTP down');
    expect(bull.added).toHaveLength(0);
  });

  it('callers that retry on their own get the error instead of a direct send', async () => {
    const { mail, bull, transport } = setup();
    bull.mode = 'down';
    await expect(
      mail.enqueue(
        'bulk',
        { to: 'a@x.test', subject: 's', html: 'h', text: 't' },
        { kind: 'trade-summary', directFallback: false },
      ),
    ).rejects.toThrow(/enableOfflineQueue/);
    expect(transport.deliver).not.toHaveBeenCalled();
  });
});

// ─── The processor ────────────────────────────────────────────────────────

describe('processing a mail job', () => {
  const codeData = (over: Partial<MailJobData> = {}): MailJobData => ({
    ...toJobData(
      'priority',
      {
        to: 'a@x.test',
        subject: 'Your StockVirtue verification code',
        html: `<p>${CODE}</p>`,
        text: `Your code is ${CODE}`,
      },
      { kind: 'verify-code', expiresInSeconds: 600 },
    ),
    ...over,
  });

  function processor() {
    const transport = {
      configured: true,
      deliver: jest.fn(() => Promise.resolve()),
    } as unknown as MailTransport & { deliver: jest.Mock };
    return { transport, proc: new MailJobProcessor(transport) };
  }

  it('sends a fresh code', async () => {
    const { proc, transport } = processor();
    const job = fakeJob(codeData());
    await expect(proc.process('priority', job)).resolves.toEqual({
      sent: true,
    });
    expect(transport.deliver).toHaveBeenCalledWith(
      'priority',
      expect.objectContaining({ to: 'a@x.test', html: `<p>${CODE}</p>` }),
    );
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('drops a code older than its lifetime instead of sending it, and removes it', async () => {
    const { proc, transport } = processor();
    const job = fakeJob(codeData({ expiresAt: Date.now() - 1_000 }));
    await expect(proc.process('priority', job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(transport.deliver).not.toHaveBeenCalled();
    expect(job.updateData).toHaveBeenCalledTimes(1);
    expect(everything(job.data)).not.toContain(CODE);
    expect(job.data.redacted).toBe(true);
  });

  it('keeps the code for a retry while tries remain', async () => {
    const { proc, transport } = processor();
    transport.deliver.mockRejectedValueOnce(
      Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    );
    const job = fakeJob(codeData(), { attempts: 4, attemptsMade: 1 });
    await expect(proc.process('priority', job)).rejects.toThrow('timeout');
    expect(job.updateData).not.toHaveBeenCalled();
    expect(everything(job.data)).toContain(CODE);
  });

  it('removes the code before the last try is marked failed', async () => {
    const { proc, transport } = processor();
    transport.deliver.mockRejectedValueOnce(
      Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    );
    const job = fakeJob(codeData(), { attempts: 4, attemptsMade: 3 });
    await expect(proc.process('priority', job)).rejects.toThrow('timeout');
    expect(job.updateData).toHaveBeenCalledTimes(1);
    expect(everything(job.data)).not.toContain(CODE);
    expect(job.data.text).toBe(REDACTED_TEXT);
    // Who and what stay, for inspection.
    expect(job.data).toMatchObject({
      to: 'a@x.test',
      kind: 'verify-code',
      redacted: true,
    });
  });

  it('gives up at once on a permanent SMTP answer, removing the code', async () => {
    const { proc, transport } = processor();
    transport.deliver.mockRejectedValueOnce(
      Object.assign(new Error('550 mailbox unavailable'), {
        responseCode: 550,
      }),
    );
    const job = fakeJob(codeData());
    await expect(proc.process('priority', job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(everything(job.data)).not.toContain(CODE);
  });

  it('keeps a failed bulk notice whole for inspection', async () => {
    const { proc, transport } = processor();
    transport.deliver.mockRejectedValueOnce(new Error('timeout'));
    const data = toJobData(
      'bulk',
      { to: 'a@x.test', subject: 'Bonus', html: '<p>Bonus</p>', text: 'Bonus' },
      { kind: 'notice' },
    );
    const job = fakeJob(data, { attempts: 8, attemptsMade: 7 });
    await expect(proc.process('bulk', job)).rejects.toThrow('timeout');
    expect(job.updateData).not.toHaveBeenCalled();
  });

  it('refuses a redacted job retried by hand', async () => {
    const { proc, transport } = processor();
    const job = fakeJob({
      ...codeData(),
      redacted: true,
      html: undefined,
      text: REDACTED_TEXT,
    });
    await expect(proc.process('priority', job)).rejects.toBeInstanceOf(
      UnrecoverableError,
    );
    expect(transport.deliver).not.toHaveBeenCalled();
  });

  it('the sweep empties failed code jobs that kept their body and deletes old ones', async () => {
    const { queue, bull } = setup();
    const stalled = {
      id: 'stalled',
      data: codeData(),
      updateData: jest.fn(() => Promise.resolve()),
    };
    bull.failed = [stalled];
    await expect(queue.sweepFailed('priority')).resolves.toEqual({
      redacted: 1,
      removed: 1,
    });
    const written = (
      stalled.updateData.mock.calls[0] as unknown as [MailJobData]
    )[0];
    expect(everything(written)).not.toContain(CODE);
    expect(bull.cleaned).toEqual([[3_600_000, 1000, 'failed']]);
  });

  it('on the bulk lane the sweep empties only private links; notices stay for inspection', async () => {
    const { queue, bull } = setup();
    const invite = {
      id: 'invite',
      data: toJobData(
        'bulk',
        {
          to: 'a@x.test',
          subject: 'Join',
          html: '<a href="#token=t0k3n">Join</a>',
          text: 'token=t0k3n',
        },
        { kind: 'staff-invite', sensitive: true },
      ),
      updateData: jest.fn(() => Promise.resolve()),
    };
    const notice = {
      id: 'notice',
      data: toJobData(
        'bulk',
        {
          to: 'a@x.test',
          subject: 'Bonus',
          html: '<p>Bonus</p>',
          text: 'Bonus',
        },
        { kind: 'notice' },
      ),
      updateData: jest.fn(() => Promise.resolve()),
    };
    bull.failed = [invite, notice];
    await expect(queue.sweepFailed('bulk')).resolves.toEqual({
      redacted: 1,
      removed: 1,
    });
    expect(
      everything(
        (invite.updateData.mock.calls[0] as unknown as [MailJobData])[0],
      ),
    ).not.toContain('t0k3n');
    expect(notice.updateData).not.toHaveBeenCalled();
    expect(bull.cleaned).toEqual([[7 * 24 * 3_600_000, 1000, 'failed']]);
  });
});

// ─── Delivery status (admin sign-in screen) ───────────────────────────────

describe('waitForDelivery', () => {
  it('reads a job that left Redis as sent', async () => {
    const { mail, bull } = setup();
    bull.states.set('7', ['prioritized', 'active', 'unknown']);
    await expect(
      mail.waitForDelivery(
        { via: 'queue', lane: 'priority', jobId: '7' },
        10_000,
      ),
    ).resolves.toBe('sent');
  });

  it('reports a job that failed for good', async () => {
    const { mail, bull } = setup();
    bull.states.set('8', ['active', 'failed']);
    await expect(
      mail.waitForDelivery(
        { via: 'queue', lane: 'priority', jobId: '8' },
        10_000,
      ),
    ).resolves.toBe('failed');
  });

  it('stops watching at the deadline', async () => {
    const { mail, bull } = setup();
    bull.states.set('9', ['waiting']);
    await expect(
      mail.waitForDelivery({ via: 'queue', lane: 'priority', jobId: '9' }, 300),
    ).resolves.toBe('pending');
  });

  it('counts a direct send as sent', async () => {
    const { mail } = setup();
    await expect(
      mail.waitForDelivery({ via: 'direct', lane: 'priority' }, 1),
    ).resolves.toBe('sent');
  });
});

// ─── Who works which lane ─────────────────────────────────────────────────

describe('mail workers', () => {
  function start(consume: MailLane[], configured = true) {
    const { cfg, bull, queue } = setup({ configured });
    const transport = { configured } as MailTransport;
    const workers = new MailWorkers(
      { consume },
      cfg,
      transport,
      new MailJobProcessor(transport),
      queue,
      bull,
    );
    workers.onApplicationBootstrap();
    return { bull, workers };
  }

  it('the API works only the code lane, without a rate limit', async () => {
    const { bull, workers } = start(['priority']);
    expect(bull.workers.map((w) => w.name)).toEqual(['mail-priority']);
    expect(bull.workers[0].opts).toMatchObject({
      concurrency: 4,
      prefix: 'sv',
    });
    expect(bull.workers[0].opts.limiter).toBeUndefined();
    await workers.onApplicationShutdown();
  });

  it('the worker works both lanes; bulk is rate-limited', async () => {
    const { bull, workers } = start(['priority', 'bulk']);
    expect(bull.workers.map((w) => w.name)).toEqual([
      'mail-priority',
      'mail-bulk',
    ]);
    expect(bull.workers[1].opts).toMatchObject({
      concurrency: 2,
      limiter: { max: 5, duration: 1000 },
    });
    await workers.onApplicationShutdown();
  });

  it('without SMTP no lane is worked', () => {
    const { bull } = start(['priority', 'bulk'], false);
    expect(bull.workers).toHaveLength(0);
  });
});
