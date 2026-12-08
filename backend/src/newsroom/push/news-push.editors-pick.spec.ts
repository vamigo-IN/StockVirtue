/* eslint-disable @typescript-eslint/require-await */
// ^ the fakes mirror async APIs.
import { Logger } from '@nestjs/common';
import {
  NotificationCampaignKind,
  NotificationCampaignStatus,
  Prisma,
} from '@prisma/client';
import type { MulticastMessage } from 'firebase-admin/messaging';
import { istDay } from '../public/public-articles';
import {
  DAILY_NEWS_PUSHES,
  NEWS_CHANNEL_ID,
  NewsPushService,
} from './news-push.service';
import { EDITORS_PICK_TITLE, editorsPickCampaign, GRACE_MS } from './push-rules';

// firebase-admin/auth pulls in an ESM-only package Jest can't load.
jest.mock('../../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

Logger.overrideLogger(false);

const Kind = NotificationCampaignKind;
const Status = NotificationCampaignStatus;
const KIND_ORDER = [Kind.BREAKING, Kind.FOLLOWED_STOCKS, Kind.EDITORS_PICK];

// ── An in-memory newsroom: just enough Prisma, Redis and FCM ───────────

interface Story {
  id: string;
  slug: string;
  title: string;
  status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHED';
  isBreaking: boolean;
  notifyOnPublish: boolean;
  publishedAt: Date | null;
  firstPublishedAt: Date | null;
  retractedAt: Date | null;
  featuredImage: null;
  stocks: { exchange: string; symbol: string }[];
}
interface Campaign {
  id: string;
  kind: NotificationCampaignKind;
  status: NotificationCampaignStatus;
  dedupeKey: string | null;
  articleId: string | null;
  title: string;
  body: string;
  audience: unknown;
  scheduledAt: Date;
  startedAt: Date | null;
  sentAt: Date | null;
  recipients: number;
  delivered: number;
  failed: number;
  note: string | null;
  createdAt: Date;
  updatedAt: Date;
}
interface Reader {
  userId: string;
  active: boolean;
  breaking: boolean;
  followedStocks: boolean;
  tokens: string[];
  follows: string[];
}
type Where = Record<string, unknown>;

function cmp(v: unknown, cond: unknown): boolean {
  if (cond === null) return v === null || v === undefined;
  if (cond instanceof Date) {
    return v instanceof Date && v.getTime() === cond.getTime();
  }
  if (typeof cond === 'object') {
    return Object.entries(cond as Where).every(([op, x]) => {
      const t = (d: unknown) => (d instanceof Date ? d.getTime() : NaN);
      switch (op) {
        case 'lte':
          return v instanceof Date && t(v) <= t(x);
        case 'lt':
          return v instanceof Date && t(v) < t(x);
        case 'gte':
          return v instanceof Date && t(v) >= t(x);
        case 'in':
          return (x as unknown[]).includes(v);
        default:
          throw new Error(`fake prisma: no "${op}"`);
      }
    });
  }
  return v === cond;
}

class Db {
  stories: Story[] = [];
  campaigns: Campaign[] = [];
  readers: Reader[] = [];
  private n = 0;

  private relation(row: Record<string, unknown>, key: string) {
    if (key === 'pushCampaigns') {
      return this.campaigns.filter((c) => c.articleId === row.id);
    }
    if (key === 'stocks') return row.stocks as unknown[];
    return undefined;
  }

  match(row: Record<string, unknown>, where: Where): boolean {
    return Object.entries(where).every(([k, cond]) => {
      if (k === 'AND') return (cond as Where[]).every((w) => this.match(row, w));
      if (k === 'OR') return (cond as Where[]).some((w) => this.match(row, w));
      const list = this.relation(row, k) as Record<string, unknown>[] | undefined;
      if (list) {
        const c = cond as { some?: Where; none?: Where };
        if (c.some) return list.some((x) => this.match(x, c.some!));
        if (c.none) return !list.some((x) => this.match(x, c.none!));
        throw new Error('fake prisma: relation filter');
      }
      return cmp(row[k], cond);
    });
  }

  private withCampaigns(s: Story) {
    return {
      ...s,
      pushCampaigns: this.campaigns
        .filter((c) => c.articleId === s.id)
        .map((c) => ({ kind: c.kind })),
    };
  }

  readonly prisma = {
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
      fn(this.prisma),
    newsArticle: {
      findMany: async ({ where }: { where: Where }) =>
        this.stories
          .filter((s) => this.match(s as never, where))
          .map((s) => this.withCampaigns(s)),
      findUnique: async ({ where }: { where: { id: string } }) =>
        this.stories.find((s) => s.id === where.id) ?? null,
    },
    notificationCampaign: {
      create: async ({
        data,
      }: {
        data: Prisma.NotificationCampaignUncheckedCreateInput;
      }) => {
        if (
          data.dedupeKey &&
          this.campaigns.some((c) => c.dedupeKey === data.dedupeKey)
        ) {
          throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
            code: 'P2002',
            clientVersion: 'fake',
          });
        }
        const at = new Date();
        const row: Campaign = {
          id: `c${++this.n}`,
          kind: data.kind,
          status: Status.QUEUED,
          dedupeKey: data.dedupeKey ?? null,
          articleId: data.articleId ?? null,
          title: data.title,
          body: data.body,
          audience: data.audience ?? {},
          scheduledAt: (data.scheduledAt as Date | undefined) ?? at,
          startedAt: null,
          sentAt: null,
          recipients: 0,
          delivered: 0,
          failed: 0,
          note: null,
          createdAt: at,
          updatedAt: at,
        };
        this.campaigns.push(row);
        return row;
      },
      findMany: async ({ where, take }: { where: Where; take?: number }) =>
        this.campaigns
          .filter((c) => this.match(c as never, where))
          .sort(
            (a, b) =>
              a.scheduledAt.getTime() - b.scheduledAt.getTime() ||
              KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind),
          )
          .slice(0, take ?? 1000)
          .map((c) => ({ id: c.id })),
      updateMany: async ({
        where,
        data,
      }: {
        where: Where;
        data: Partial<Campaign>;
      }) => {
        const hit = this.campaigns.filter((c) => this.match(c as never, where));
        for (const c of hit) Object.assign(c, data, { updatedAt: new Date() });
        return { count: hit.length };
      },
      findUniqueOrThrow: async ({ where }: { where: { id: string } }) => {
        const c = this.campaigns.find((x) => x.id === where.id);
        if (!c) throw new Error('no campaign');
        return {
          ...c,
          article: this.stories.find((s) => s.id === c.articleId) ?? null,
        };
      },
    },
    deviceToken: {
      findMany: async ({ where }: { where: { userId: { in: string[] } } }) =>
        this.readers
          .filter((r) => where.userId.in.includes(r.userId))
          .flatMap((r) => r.tokens.map((token) => ({ userId: r.userId, token }))),
      deleteMany: async () => ({ count: 0 }),
    },
    /** The two audience queries, told apart by their SQL. */
    $queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
      const sql = strings.join('?');
      const after = values.find((v) => typeof v === 'string') as string;
      const people = this.readers
        .filter((r) => r.active && r.tokens.length && r.userId > after)
        .sort((a, b) => (a.userId < b.userId ? -1 : 1));
      if (sql.includes('p.breaking')) {
        this.audiences.push('breaking');
        return people
          .filter((r) => r.breaking)
          .map((r) => ({ userId: r.userId }));
      }
      if (sql.includes('"followedStocks"')) {
        this.audiences.push('stocks');
        const symbols = values.find(Array.isArray) as string[];
        return people
          .filter(
            (r) => r.followedStocks && r.follows.some((s) => symbols.includes(s)),
          )
          .map((r) => ({
            userId: r.userId,
            rank: Math.min(
              ...r.follows
                .filter((s) => symbols.includes(s))
                .map((s) => symbols.indexOf(s) + 1),
            ),
          }));
      }
      throw new Error('fake prisma: unknown query');
    },
  };
  /** Which audience each send asked for, in order. */
  audiences: string[] = [];
}

class FakeRedis {
  sets = new Map<string, Set<string>>();
  nums = new Map<string, number>();
  multi() {
    const ops: (() => [null, unknown])[] = [];
    const m = {
      sadd: (k: string, u: string) => {
        ops.push(() => {
          const s = this.sets.get(k) ?? new Set<string>();
          const added = s.has(u) ? 0 : 1;
          s.add(u);
          this.sets.set(k, s);
          return [null, added];
        });
        return m;
      },
      srem: (k: string, ...us: string[]) => {
        ops.push(() => {
          let n = 0;
          for (const u of us) if (this.sets.get(k)?.delete(u)) n++;
          return [null, n];
        });
        return m;
      },
      expire: () => {
        ops.push(() => [null, 1]);
        return m;
      },
      incr: (k: string) => {
        ops.push(() => {
          const n = (this.nums.get(k) ?? 0) + 1;
          this.nums.set(k, n);
          return [null, n];
        });
        return m;
      },
      decr: (k: string) => {
        ops.push(() => {
          const n = (this.nums.get(k) ?? 0) - 1;
          this.nums.set(k, n);
          return [null, n];
        });
        return m;
      },
      exec: async () => ops.map((f) => f()),
    };
    return m;
  }
}

function world() {
  const db = new Db();
  const redis = new FakeRedis();
  const sent: MulticastMessage[] = [];
  const firebase = {
    configured: true,
    messaging: () => ({
      sendEachForMulticast: async (m: MulticastMessage) => {
        sent.push(m);
        const responses = m.tokens.map((t) => ({
          success: true,
          messageId: `m-${t}`,
        }));
        return { successCount: responses.length, failureCount: 0, responses };
      },
    }),
  };
  const audits: Record<string, unknown>[] = [];
  const svc = new NewsPushService(
    db.prisma as never,
    { client: redis } as never,
    firebase as never,
    {} as never,
    { nameFor: (s: string) => ({ INFY: 'Infosys Limited' })[s] ?? null } as never,
    { audienceClause: () => Prisma.empty } as never,
    { record: async (e: Record<string, unknown>) => void audits.push(e) } as never,
  );
  // r1 two phones; r2 follows Infosys; r3 turned breaking alerts off but
  // follows Infosys; r4 is blocked; r5 has no phone.
  db.readers.push(
    { userId: 'r1', active: true, breaking: true, followedStocks: true, tokens: ['t1a', 't1b'], follows: [] },
    { userId: 'r2', active: true, breaking: true, followedStocks: true, tokens: ['t2'], follows: ['INFY'] },
    { userId: 'r3', active: true, breaking: false, followedStocks: true, tokens: ['t3'], follows: ['INFY'] },
    { userId: 'r4', active: false, breaking: true, followedStocks: true, tokens: ['t4'], follows: [] },
    { userId: 'r5', active: true, breaking: true, followedStocks: true, tokens: [], follows: [] },
  );
  const base = Date.now();
  let n = 0;
  /** A story that went live `liveForMs` ago (or isn't out, with null). */
  const story = (over: Partial<Story> & { liveForMs?: number | null } = {}) => {
    const { liveForMs = GRACE_MS + 5_000, ...rest } = over;
    const at = liveForMs === null ? null : new Date(base - liveForMs);
    const s: Story = {
      id: `a${++n}`,
      slug: `story-${n}`,
      title: `Story ${n}`,
      status: at ? 'PUBLISHED' : 'DRAFT',
      isBreaking: false,
      notifyOnPublish: false,
      publishedAt: at,
      firstPublishedAt: at,
      retractedAt: null,
      featuredImage: null,
      stocks: [],
      ...rest,
    };
    db.stories.push(s);
    return s;
  };
  const of = (s: Story) => db.campaigns.filter((c) => c.articleId === s.id);
  return { svc, db, redis, sent, firebase, audits, story, of, base };
}

describe('editors’ notifications (EDITORS_PICK) through the news push pipeline', () => {
  it('sends a story set to notify once, to readers with breaking alerts on, in the payload installed apps open', async () => {
    const w = world();
    const s = w.story({ title: 'RBI holds rates', notifyOnPublish: true, liveForMs: 5_000 });

    // Inside the 30-second grace nothing is planned: a mistake can still come down.
    expect(await w.svc.sweep(new Date(w.base))).toEqual({ planned: 0, delivered: 0 });
    expect(w.of(s)).toHaveLength(0);

    const now = new Date(w.base + GRACE_MS);
    expect(await w.svc.sweep(now)).toEqual({ planned: 1, delivered: 1 });
    const [c] = w.of(s);
    expect(c).toMatchObject({
      kind: Kind.EDITORS_PICK,
      status: Status.SENT,
      dedupeKey: `article:${s.id}:editors-pick`,
      title: EDITORS_PICK_TITLE,
      body: 'RBI holds rates',
      audience: { alerts: 'breaking' },
      // r1 (two phones) and r2. Not r3 (breaking alerts off), r4
      // (blocked) or r5 (no phone).
      recipients: 2,
      delivered: 3,
      failed: 0,
      note: null,
    });
    expect(w.db.audiences).toEqual(['breaking']);
    expect(w.sent).toHaveLength(1);
    const m = w.sent[0];
    expect([...m.tokens].sort()).toEqual(['t1a', 't1b', 't2']);
    expect(m.notification).toEqual({
      title: 'Editors’ pick',
      body: 'RBI holds rates',
    });
    // Exactly the breaking alert's data, which every installed app opens.
    expect(m.data).toEqual({
      type: 'news',
      slug: s.slug,
      articleId: s.id,
      campaignId: c.id,
    });
    expect(m.android?.notification?.channelId).toBe(NEWS_CHANNEL_ID);
    // The system's audit row for the send (the staff member's choice has its own).
    expect(w.audits).toEqual([
      expect.objectContaining({
        actor: null,
        action: 'news.article.notify',
        entityType: 'NewsArticle',
        entityId: s.id,
        after: { campaignId: c.id, kind: 'EDITORS_PICK' },
        meta: expect.objectContaining({ when: 'on publish', title: 'RBI holds rates' }),
      }),
    ]);

    // Once per story: later sweeps send nothing more.
    w.sent.length = 0;
    expect(await w.svc.sweep(new Date(now.getTime() + 60_000))).toEqual({
      planned: 0,
      delivered: 0,
    });
    expect(w.sent).toHaveLength(0);
    expect(w.of(s)).toHaveLength(1);
  });

  it('sends only the breaking alert for a breaking story set to notify', async () => {
    const w = world();
    const s = w.story({ title: 'Markets crash', isBreaking: true, notifyOnPublish: true });
    await w.svc.sweep(new Date(w.base));
    await w.svc.sweep(new Date(w.base + 60_000));
    expect(w.of(s).map((c) => [c.kind, c.status])).toEqual([[Kind.BREAKING, Status.SENT]]);
    expect(w.sent.map((m) => m.notification?.title)).toEqual(['Breaking news']);
    expect(w.audits).toHaveLength(0);
  });

  it('never follows an editor’s notification with a breaking one, or repeats it', async () => {
    const w = world();
    const s = w.story({ notifyOnPublish: true });
    await w.svc.sweep(new Date(w.base));
    expect(w.of(s).map((c) => c.kind)).toEqual([Kind.EDITORS_PICK]);
    // Marked breaking afterwards, inside the breaking window.
    s.isBreaking = true;
    w.sent.length = 0;
    expect((await w.svc.sweep(new Date(w.base + 60_000))).planned).toBe(0);
    expect(w.of(s).map((c) => c.kind)).toEqual([Kind.EDITORS_PICK]);
    expect(w.sent).toHaveLength(0);
  });

  it('keeps to one push per reader and story, and to the daily limit', async () => {
    const w = world();
    const s = w.story({
      title: 'Infosys raises guidance',
      notifyOnPublish: true,
      stocks: [{ exchange: 'NSE', symbol: 'INFY' }],
    });
    // r1 has had today's five news alerts already.
    w.redis.nums.set(`news:push:day:${istDay()}:r1`, DAILY_NEWS_PUSHES);
    expect(await w.svc.sweep(new Date(w.base))).toEqual({ planned: 2, delivered: 2 });
    // The followed-stock push goes first: Infosys's followers get that one.
    expect(w.db.audiences).toEqual(['stocks', 'breaking']);
    expect(w.sent.map((m) => [m.notification?.title, [...m.tokens].sort()])).toEqual([
      ['Infosys in the news', ['t2', 't3']],
    ]);
    const pick = w.of(s).find((c) => c.kind === Kind.EDITORS_PICK)!;
    // r2 already had the story; r1 is over the limit.
    expect([pick.status, pick.recipients, pick.note]).toEqual([
      Status.SENT,
      0,
      'No readers to send it to.',
    ]);
  });

  it('waits for a scheduled story to go live, then sends it', async () => {
    const w = world();
    const s = w.story({ status: 'SCHEDULED', liveForMs: null, notifyOnPublish: true });
    expect((await w.svc.sweep(new Date(w.base))).planned).toBe(0);
    // The publisher puts it live (as ArticlePublisher.publishScheduled does).
    const at = new Date(w.base - GRACE_MS);
    Object.assign(s, { status: 'PUBLISHED', publishedAt: at, firstPublishedAt: at });
    expect(await w.svc.sweep(new Date(w.base))).toEqual({ planned: 1, delivered: 1 });
    expect(w.of(s).map((c) => [c.kind, c.status, c.recipients])).toEqual([
      [Kind.EDITORS_PICK, Status.SENT, 2],
    ]);
  });

  it('never sends for a story that first went out more than 24 hours ago', async () => {
    const w = world();
    const s = w.story({ notifyOnPublish: true });
    s.firstPublishedAt = new Date(w.base - 25 * 3600_000);
    expect((await w.svc.sweep(new Date(w.base))).planned).toBe(0);
    expect(w.of(s)).toHaveLength(0);
  });

  it('sends a Send-now campaign from the portal after the grace period', async () => {
    const w = world();
    const s = w.story({ liveForMs: 5_000 });
    // ArticleWorkflowService.notifyNow queues this row.
    await w.db.prisma.notificationCampaign.create({
      data: editorsPickCampaign(s, new Date(w.base)),
    });
    expect((await w.svc.sweep(new Date(w.base))).delivered).toBe(0);
    expect(w.of(s)[0].status).toBe(Status.QUEUED);
    expect(await w.svc.sweep(new Date(w.base + GRACE_MS))).toEqual({
      planned: 0,
      delivered: 1,
    });
    expect(w.of(s).map((c) => [c.kind, c.status, c.recipients])).toEqual([
      [Kind.EDITORS_PICK, Status.SENT, 2],
    ]);
  });

  it('records and skips the push when FCM isn’t set up, as breaking alerts do', async () => {
    const w = world();
    w.firebase.configured = false;
    const pick = w.story({ notifyOnPublish: true });
    const breaking = w.story({ isBreaking: true });
    await w.svc.sweep(new Date(w.base));
    for (const s of [pick, breaking]) {
      const [c] = w.of(s);
      expect(c.status).toBe(Status.SKIPPED);
      expect(c.note).toMatch(/FCM_SERVICE_ACCOUNT/);
    }
    expect(w.sent).toHaveLength(0);
    expect(w.audits.map((a) => a.action)).toEqual(['news.article.notify']);
  });
});
