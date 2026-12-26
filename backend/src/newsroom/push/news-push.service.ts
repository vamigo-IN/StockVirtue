import { Injectable, Logger } from '@nestjs/common';
import {
  MediaAsset,
  MediaStatus,
  NotificationCampaignKind,
  NotificationCampaignStatus,
  Prisma,
} from '@prisma/client';
import type { MulticastMessage } from 'firebase-admin/messaging';
import { AuditService } from '../../audit/audit.service';
import { FirebaseAdminService } from '../../firebase/firebase-admin.service';
import { CompanyDirectoryService } from '../../market/company-directory.service';
import { NoticeGateService } from '../../privacy/notice-gate.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { StorageService } from '../../storage/storage.service';
import { LIVE_PUSH_WINDOW_MS, LIVE_START_TITLE } from '../live/live-rules';
import { istDay, listedWhere } from '../public/public-articles';
import { FOLLOW_EXCHANGES } from '../readers/news-alerts.service';
import {
  BREAKING_WINDOW_MS,
  breakingNotifies,
  EDITORS_PICK_TITLE,
  EDITORS_PICK_WINDOW_MS,
  editorsPickCampaign,
  EVERY_READER_KINDS,
  GRACE_MS,
  PUSH_WINDOW_MS,
  STOCKS_WINDOW_MS,
} from './push-rules';

// The timing rules live in push-rules.ts (the portal reads them too).
export {
  BREAKING_WINDOW_MS,
  EDITORS_PICK_WINDOW_MS,
  GRACE_MS,
  STOCKS_WINDOW_MS,
} from './push-rules';

const Kind = NotificationCampaignKind;
const Status = NotificationCampaignStatus;

/// News pushes per reader per day (IST), all kinds together.
export const DAILY_NEWS_PUSHES = 5;
/// The app's Android notification channel for news.
export const NEWS_CHANNEL_ID = 'stockvirtue_news';
const USERS_PER_BATCH = 500;
/// FCM's limit per multicast send.
const TOKENS_PER_SEND = 500;
/// A send with no progress for this long was cut off by a restart.
const STUCK_MS = 15 * 60_000;
/// After an FCM outage, try the rest of the campaign again this much later
/// (only while the story is still within its window).
const RETRY_AFTER_MS = 5 * 60_000;
const DEAD_TOKEN_CODES = new Set([
  'messaging/registration-token-not-registered',
  'messaging/invalid-registration-token',
]);
/// FCM or network trouble on Google's side, worth trying again later.
const OUTAGE_CODES = new Set([
  'messaging/internal-error',
  'messaging/server-unavailable',
  'messaging/unknown-error',
  'messaging/quota-exceeded',
  'app/network-error',
  'app/network-timeout',
  'app/internal-error',
]);

interface Recipient {
  userId: string;
  /** For followed-stock pushes: the followed stock to name in the title. */
  symbol?: string;
}

const STORY_SELECT = {
  id: true,
  slug: true,
  title: true,
  isBreaking: true,
  status: true,
  publishedAt: true,
  firstPublishedAt: true,
  retractedAt: true,
  featuredImage: true,
} satisfies Prisma.NewsArticleSelect;
type Story = Prisma.NewsArticleGetPayload<{ select: typeof STORY_SELECT }>;

interface SendResult {
  delivered: number;
  failed: number;
  /** Readers at least one of whose devices took the push. */
  reached: Set<string>;
  /** FCM error codes for refusals that weren't about a dead device. */
  errors: string[];
  /** FCM itself was down: stop and try again later. */
  outage: string | null;
}

/** "Infosys Limited" → "Infosys", for a short notification title. */
export function shortCompanyName(name: string): string {
  return name.replace(/\s+(limited|ltd\.?)$/i, '').trim() || name;
}

/**
 * Breaking-news, editor's-notification and followed-stock pushes. Runs in
 * the worker from a sweep every 30 seconds: stories that went live recently
 * get their campaigns (at most one of each kind per story, and BREAKING or
 * EDITORS_PICK, never both), then each campaign goes to its readers through
 * FCM. "Send notification now" in the portal queues an EDITORS_PICK
 * campaign itself (ArticleWorkflowService.notifyNow); the sweep sends it.
 * Every reader gets at most one push per story and DAILY_NEWS_PUSHES a day,
 * readers' alert settings are honoured, and device tokens FCM no longer
 * recognises are dropped. A story taken down mid-send stops the send; a
 * reader no device of whose took the push keeps their place (and their
 * daily allowance) for a retry; an FCM outage puts the rest of the campaign
 * back in the queue while the story is fresh.
 */
@Injectable()
export class NewsPushService {
  private readonly logger = new Logger(NewsPushService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly firebase: FirebaseAdminService,
    private readonly storage: StorageService,
    private readonly directory: CompanyDirectoryService,
    private readonly gate: NoticeGateService,
    private readonly audit: AuditService,
  ) {}

  /** One pass: tidy up, plan new campaigns, send what's due. */
  async sweep(now = new Date()) {
    await this.resumeStuck(now);
    const planned = (await this.plan(now)) + (await this.planLive(now));
    const due = await this.prisma.notificationCampaign.findMany({
      where: {
        status: Status.QUEUED,
        scheduledAt: { lte: new Date(Math.max(now.getTime(), Date.now())) },
      },
      // Breaking first, so its readers aren't sent the same story again; an
      // editor's notification (EDITORS_PICK, last) goes after the
      // followed-stock push, so followers keep the "<company> in the news" one.
      orderBy: [{ scheduledAt: 'asc' }, { kind: 'asc' }],
      select: { id: true },
      take: 20,
    });
    for (const c of due) await this.deliver(c.id);
    return { planned, delivered: due.length };
  }

  /**
   * Creates the campaigns stories now qualify for: breaking stories first
   * published in the last BREAKING_WINDOW_MS; stories an editor asked to
   * notify ("Send a notification when published", notifyOnPublish) first
   * published in the last EDITORS_PICK_WINDOW_MS, unless breaking news
   * notifies them anyway; and stories tagged with listed stocks first
   * published in the last STOCKS_WINDOW_MS. A story sends one every-reader
   * push (BREAKING or EDITORS_PICK) ever, and a story edited or republished
   * later never pushes again.
   */
  async plan(now = new Date()): Promise<number> {
    // Only stories still owed a campaign, newest first, so a busy day's
    // already-planned stories never crowd out a new one.
    const stories = await this.prisma.newsArticle.findMany({
      where: {
        AND: [
          listedWhere(now),
          { publishedAt: { lte: new Date(now.getTime() - GRACE_MS) } },
          {
            OR: [
              {
                isBreaking: true,
                firstPublishedAt: {
                  gte: new Date(now.getTime() - BREAKING_WINDOW_MS),
                },
                pushCampaigns: { none: { kind: { in: EVERY_READER_KINDS } } },
              },
              {
                notifyOnPublish: true,
                firstPublishedAt: {
                  gte: new Date(now.getTime() - EDITORS_PICK_WINDOW_MS),
                },
                pushCampaigns: { none: { kind: { in: EVERY_READER_KINDS } } },
              },
              {
                firstPublishedAt: {
                  gte: new Date(now.getTime() - STOCKS_WINDOW_MS),
                },
                stocks: { some: { exchange: { in: ['NSE', 'BSE'] } } },
                pushCampaigns: { none: { kind: Kind.FOLLOWED_STOCKS } },
              },
            ],
          },
        ],
      },
      orderBy: { publishedAt: 'desc' },
      take: 100,
      select: {
        id: true,
        title: true,
        isBreaking: true,
        notifyOnPublish: true,
        publishedAt: true,
        firstPublishedAt: true,
        stocks: {
          select: { exchange: true, symbol: true },
          orderBy: [{ isPrimary: 'desc' }, { symbol: 'asc' }],
        },
        pushCampaigns: { select: { kind: true } },
      },
    });
    let created = 0;
    for (const s of stories) {
      const age = now.getTime() - (s.firstPublishedAt?.getTime() ?? 0);
      const has = new Set(s.pushCampaigns.map((c) => c.kind));
      // One every-reader push per story, ever: breaking news, or the
      // editor's notification. Breaking wins when both are asked for.
      const notified = EVERY_READER_KINDS.some((k) => has.has(k));
      const breaking = breakingNotifies(s, now);
      if (breaking && !notified) {
        if (
          await this.create({
            kind: Kind.BREAKING,
            dedupeKey: `article:${s.id}:breaking`,
            articleId: s.id,
            scheduledAt: now,
            title: 'Breaking news',
            body: s.title,
          })
        ) {
          created++;
        }
      } else if (
        s.notifyOnPublish &&
        !breaking &&
        !notified &&
        age <= EDITORS_PICK_WINDOW_MS
      ) {
        if (await this.createEditorsPick(s, now)) created++;
      }
      const listed = s.stocks.filter(
        (x) => x.exchange === 'NSE' || x.exchange === 'BSE',
      );
      if (
        listed.length &&
        age <= STOCKS_WINDOW_MS &&
        !has.has(Kind.FOLLOWED_STOCKS)
      ) {
        if (
          await this.create({
            kind: Kind.FOLLOWED_STOCKS,
            dedupeKey: `article:${s.id}:stocks`,
            articleId: s.id,
            scheduledAt: now,
            title: this.stockTitle(listed[0].symbol),
            body: s.title,
            audience: {
              stocks: listed.map((x) => `${x.exchange}:${x.symbol}`),
            },
          })
        ) {
          created++;
        }
      }
    }
    return created;
  }

  /**
   * Live blogs that went live with "Send a notification when it goes live"
   * on get their one start notification (LIVE_BLOG), unless an editor
   * already sent one by hand. Same readers as breaking news.
   */
  async planLive(now = new Date()): Promise<number> {
    const blogs = await this.prisma.liveBlog.findMany({
      where: {
        status: 'LIVE',
        notifyOnLive: true,
        publishedAt: {
          lte: new Date(now.getTime() - GRACE_MS),
          gte: new Date(now.getTime() - LIVE_PUSH_WINDOW_MS),
        },
        OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        pushCampaigns: { none: {} },
      },
      select: { id: true, title: true },
      take: 20,
    });
    let created = 0;
    for (const b of blogs) {
      const ok = await this.create({
        kind: Kind.LIVE_BLOG,
        dedupeKey: `live:${b.id}:start`,
        liveBlogId: b.id,
        scheduledAt: now,
        title: LIVE_START_TITLE,
        body: b.title,
        audience: { alerts: 'breaking' },
      });
      if (!ok) continue;
      created++;
      await this.audit.recordSafely({
        actor: null,
        action: 'news.live.notify',
        entityType: 'LiveBlog',
        entityId: b.id,
        meta: {
          title: b.title,
          when: 'on go-live',
          audience: 'App readers with breaking alerts on',
        },
      });
    }
    return created;
  }

  /**
   * Sends one queued campaign. Safe to call twice: only one call claims it.
   * Resumes where an interrupted attempt left off (readers already sent it
   * are skipped), and checks the story again before every batch.
   */
  async deliver(id: string): Promise<void> {
    const claimed = await this.prisma.notificationCampaign.updateMany({
      where: { id, status: Status.QUEUED },
      data: { status: Status.SENDING, startedAt: new Date() },
    });
    if (claimed.count === 0) return;
    const c = await this.prisma.notificationCampaign.findUniqueOrThrow({
      where: { id },
      include: { article: { select: STORY_SELECT } },
    });
    if (c.kind === Kind.LIVE_BLOG) return this.deliverLive(c);
    // Only while it is still ours: a stuck-send sweep may have moved it.
    const finish = (
      status: NotificationCampaignStatus,
      data: Prisma.NotificationCampaignUpdateManyMutationInput = {},
    ) =>
      this.prisma.notificationCampaign.updateMany({
        where: { id, status: Status.SENDING },
        data: { status, ...data },
      });

    const why = this.unsendable(c.kind, c.article, true);
    if (why) {
      await finish(Status.SKIPPED, { note: why });
      return;
    }
    if (!this.firebase.configured) {
      await finish(Status.SKIPPED, {
        note: 'Push isn’t set up on this server (FCM_PROJECT_ID, FCM_SERVICE_ACCOUNT).',
      });
      return;
    }

    const story = c.article!;
    const symbols = this.audienceSymbols(c.audience);
    const image = this.pushImage(story.featuredImage);
    // Counts carry over from an interrupted attempt.
    let { recipients, delivered, failed } = c;
    const errors: string[] = [];
    let cursor = '';
    try {
      for (;;) {
        // The story may come down, or lose its breaking flag, mid-send.
        const now = await this.prisma.newsArticle.findUnique({
          where: { id: story.id },
          select: STORY_SELECT,
        });
        const stopped = this.unsendable(c.kind, now, false);
        if (stopped) {
          await finish(recipients ? Status.SENT : Status.SKIPPED, {
            recipients,
            delivered,
            failed,
            ...(recipients ? { sentAt: new Date() } : {}),
            note: recipients
              ? `Stopped after ${recipients} reader(s). ${stopped}`
              : stopped,
          });
          return;
        }
        // An editor's notification goes to the breaking-news readers.
        const batch =
          c.kind === Kind.FOLLOWED_STOCKS
            ? await this.stockReaders(symbols, cursor)
            : await this.breakingReaders(cursor);
        if (!batch.length) break;
        cursor = batch[batch.length - 1].userId;
        const admitted = await this.admit(
          story.id,
          batch.map((r) => r.userId),
        );
        const readers = batch.filter((r) => admitted.has(r.userId));
        let sent: SendResult;
        try {
          sent = await this.send(c.id, c.kind, c.body, story, image, readers);
        } catch (err) {
          sent = {
            delivered: 0,
            failed: 0,
            reached: new Set(),
            errors: [],
            outage: (err as { code?: string }).code ?? (err as Error).message,
          };
        }
        // Readers no device of whose took it keep their place for a retry.
        await this.release(
          story.id,
          readers.map((r) => r.userId).filter((u) => !sent.reached.has(u)),
        );
        recipients += sent.reached.size;
        delivered += sent.delivered;
        failed += sent.failed;
        errors.push(...sent.errors);
        // Also the heartbeat the stuck-send check watches.
        await this.prisma.notificationCampaign.updateMany({
          where: { id, status: Status.SENDING },
          data: { recipients, delivered, failed },
        });
        if (sent.outage) {
          const at = new Date(Date.now() + RETRY_AFTER_MS);
          await finish(Status.QUEUED, {
            scheduledAt: at,
            note: `FCM was unavailable (${sent.outage.slice(0, 120)}); trying the rest again at ${at.toISOString()}.`,
          });
          this.logger.warn(
            `News push ${id} paused by an FCM outage (${sent.outage})`,
          );
          return;
        }
        if (batch.length < USERS_PER_BATCH) break;
      }
    } catch (err) {
      this.logger.warn(`News push ${id} failed: ${(err as Error).message}`);
      await finish(Status.FAILED, {
        recipients,
        delivered,
        failed,
        note: (err as Error).message.slice(0, 500),
      });
      return;
    }
    const refusedAll = delivered === 0 && failed > 0 && errors.length > 0;
    await finish(refusedAll ? Status.FAILED : Status.SENT, {
      recipients,
      delivered,
      failed,
      sentAt: new Date(),
      note: refusedAll
        ? `FCM refused every message (${mostCommon(errors)}).`
        : recipients
          ? null
          : 'No readers to send it to.',
    });
    this.logger.log(
      `News push ${id} (${c.kind}) reached ${recipients} reader(s), ${delivered} device(s)`,
    );
  }

  /**
   * Why a story can't go out in this kind of push now, or null. The age
   * window applies when a send starts, not part-way through one.
   */
  private unsendable(
    kind: NotificationCampaignKind,
    s: Story | null,
    checkAge: boolean,
  ): string | null {
    if (!s || !this.stillListed(s)) return 'The story is no longer published.';
    if (kind === Kind.BREAKING && !s.isBreaking) {
      return 'The story is no longer marked breaking.';
    }
    if (checkAge) {
      const age = Date.now() - (s.firstPublishedAt?.getTime() ?? 0);
      if (age > PUSH_WINDOW_MS[kind]) {
        return 'The story was too old by the time it was due.';
      }
    }
    return null;
  }

  // ── Audiences ───────────────────────────────────────────────────────

  /**
   * Readers with a device, an active account and breaking news on: the
   * audience of breaking pushes and of editors' notifications (EDITORS_PICK;
   * readers who turned breaking alerts off have said not to be interrupted
   * by stories, and the app's "Breaking news" switch is the only news switch
   * that isn't about their own stocks). While the app notice gate is on,
   * only accounts that accepted the current privacy notice (W7 addendum
   * §5.11.8): news pushes are the only ones not about the person's own
   * account.
   */
  private breakingReaders(after: string): Promise<Recipient[]> {
    return this.prisma.$queryRaw<Recipient[]>`
      SELECT DISTINCT t."userId" AS "userId"
        FROM device_tokens t
        JOIN users u ON u.id = t."userId"
        LEFT JOIN news_alert_preferences p ON p."userId" = t."userId"
       WHERE u.status = 'ACTIVE'
         ${this.gate.audienceClause()}
         AND COALESCE(p.breaking, true)
         AND t."userId" > ${after}
       ORDER BY t."userId"
       LIMIT ${USERS_PER_BATCH}`;
  }

  /**
   * Readers following any of the story's stocks (a watchlist entry, or an
   * open position, in the company), with a device and the alert on. Each
   * comes with the first of the story's stocks they follow. While the app
   * notice gate is on, only accounts that accepted the current notice.
   */
  private async stockReaders(
    refs: string[],
    after: string,
  ): Promise<Recipient[]> {
    const symbols = [...new Set(refs.map((r) => r.split(':')[1]))];
    if (!symbols.length) return [];
    const rows = await this.prisma.$queryRaw<
      { userId: string; rank: number }[]
    >`
      WITH followers AS (
        SELECT w."userId", wi.symbol
          FROM watchlist_items wi
          JOIN watchlists w ON w.id = wi."watchlistId"
         WHERE wi.symbol = ANY(${symbols}) AND wi.exchange = ANY(${FOLLOW_EXCHANGES})
        UNION
        SELECT po."userId", po.symbol
          FROM positions po
         WHERE po.symbol = ANY(${symbols}) AND po.quantity <> 0
           AND po.exchange = ANY(${FOLLOW_EXCHANGES})
      )
      SELECT f."userId" AS "userId",
             min(array_position(${symbols}::text[], f.symbol))::int AS rank
        FROM followers f
        JOIN users u ON u.id = f."userId"
        LEFT JOIN news_alert_preferences p ON p."userId" = f."userId"
       WHERE u.status = 'ACTIVE'
         ${this.gate.audienceClause()}
         AND COALESCE(p."followedStocks", true)
         AND EXISTS (SELECT 1 FROM device_tokens t WHERE t."userId" = f."userId")
         AND f."userId" > ${after}
       GROUP BY f."userId"
       ORDER BY f."userId"
       LIMIT ${USERS_PER_BATCH}`;
    return rows.map((r) => ({
      userId: r.userId,
      symbol: symbols[(r.rank ?? 1) - 1] ?? symbols[0],
    }));
  }

  /**
   * Who of these readers may get this story now: not sent it already (by
   * either kind of push) and under the day's limit. Without Redis nothing
   * is sent, rather than risk repeats.
   */
  private async admit(articleId: string, userIds: string[]) {
    const ok = new Set<string>();
    if (!userIds.length) return ok;
    const sentKey = `news:push:sent:${articleId}`;
    const fresh = this.redis.client.multi();
    for (const u of userIds) fresh.sadd(sentKey, u);
    fresh.expire(sentKey, 3 * 86_400);
    const added = (await fresh.exec()) ?? [];
    const firstTime = userIds.filter((_, i) => added[i]?.[1] === 1);
    if (!firstTime.length) return ok;
    const day = istDay();
    const counts = this.redis.client.multi();
    for (const u of firstTime) {
      counts.incr(`news:push:day:${day}:${u}`);
      counts.expire(`news:push:day:${day}:${u}`, 2 * 86_400);
    }
    const res = (await counts.exec()) ?? [];
    firstTime.forEach((u, i) => {
      const n = Number(res[i * 2]?.[1] ?? Number.POSITIVE_INFINITY);
      if (n <= DAILY_NEWS_PUSHES) ok.add(u);
    });
    return ok;
  }

  /** Undoes admit() for readers the push never reached. */
  private async release(articleId: string, userIds: string[]) {
    if (!userIds.length) return;
    const day = istDay();
    const undo = this.redis.client.multi();
    undo.srem(`news:push:sent:${articleId}`, ...userIds);
    for (const u of userIds) undo.decr(`news:push:day:${day}:${u}`);
    await undo.exec();
  }

  // ── Sending ─────────────────────────────────────────────────────────

  private async send(
    campaignId: string,
    kind: NotificationCampaignKind,
    body: string,
    story: Story,
    image: string | undefined,
    readers: Recipient[],
  ): Promise<SendResult> {
    const out: SendResult = {
      delivered: 0,
      failed: 0,
      reached: new Set(),
      errors: [],
      outage: null,
    };
    if (!readers.length) return out;
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId: { in: readers.map((r) => r.userId) } },
      select: { userId: true, token: true },
    });
    const owner = new Map(tokens.map((t) => [t.token, t.userId]));
    const titleOf = new Map(
      readers.map((r) => [
        r.userId,
        kind === Kind.BREAKING
          ? 'Breaking news'
          : kind === Kind.EDITORS_PICK
            ? EDITORS_PICK_TITLE
            : this.stockTitle(r.symbol ?? ''),
      ]),
    );
    const byTitle = new Map<string, string[]>();
    for (const t of tokens) {
      const title = titleOf.get(t.userId) ?? 'StockVirtue news';
      byTitle.set(title, [...(byTitle.get(title) ?? []), t.token]);
    }
    return this.multicast(byTitle, owner, (chunk, title) =>
      this.message(chunk, title, body, story, campaignId, image),
    );
  }

  /**
   * Sends each title's devices their message, TOKENS_PER_SEND at a time:
   * counts what got through, drops tokens FCM no longer knows, and stops
   * early when FCM itself is down.
   */
  private async multicast(
    byTitle: Map<string, string[]>,
    owner: Map<string, string>,
    build: (tokens: string[], title: string) => MulticastMessage,
  ): Promise<SendResult> {
    const out: SendResult = {
      delivered: 0,
      failed: 0,
      reached: new Set(),
      errors: [],
      outage: null,
    };
    const messaging = this.firebase.messaging();
    for (const [title, all] of byTitle) {
      for (let i = 0; i < all.length; i += TOKENS_PER_SEND) {
        const chunk = all.slice(i, i + TOKENS_PER_SEND);
        const res = await messaging.sendEachForMulticast(build(chunk, title));
        out.delivered += res.successCount;
        out.failed += res.failureCount;
        const dead: string[] = [];
        const outages: string[] = [];
        res.responses.forEach((r, j) => {
          if (r.success) {
            const user = owner.get(chunk[j]);
            if (user) out.reached.add(user);
            return;
          }
          const code = r.error?.code ?? 'unknown';
          if (DEAD_TOKEN_CODES.has(code)) {
            dead.push(chunk[j]);
          } else {
            out.errors.push(code);
            if (OUTAGE_CODES.has(code)) outages.push(code);
          }
        });
        if (dead.length) {
          await this.prisma.deviceToken.deleteMany({
            where: { token: { in: dead } },
          });
        }
        // Nothing got through and FCM blamed itself, not the devices.
        if (res.successCount === 0 && outages.length) {
          out.outage = mostCommon(outages);
          return out;
        }
      }
    }
    return out;
  }

  private message(
    tokens: string[],
    title: string,
    body: string,
    story: Story,
    campaignId: string,
    image: string | undefined,
  ): MulticastMessage {
    return {
      tokens,
      notification: { title, body, ...(image ? { imageUrl: image } : {}) },
      // The app opens the story from these (FCM data values are strings).
      data: {
        type: 'news',
        slug: story.slug,
        articleId: story.id,
        campaignId,
      },
      android: {
        priority: 'high',
        notification: {
          channelId: NEWS_CHANNEL_ID,
          tag: `news-${story.id}`,
          icon: 'ic_stat_notify',
          color: '#22D38A',
        },
      },
      apns: {
        payload: { aps: { sound: 'default', threadId: 'news' } },
        ...(image ? { fcmOptions: { imageUrl: image } } : {}),
      },
    };
  }

  // ── Live blogs ──────────────────────────────────────────────────────

  /**
   * Sends a live blog's notification (LIVE_BLOG) to the breaking-news
   * readers, with the same daily limit and retry rules as stories. Each
   * campaign is its own "story" for repeats (a reader can get the start
   * notification and, later, one about a key update). Stops if the live
   * blog ends or comes down mid-send; drops it if it waited too long.
   */
  private async deliverLive(
    c: Prisma.NotificationCampaignGetPayload<object>,
  ): Promise<void> {
    const id = c.id;
    const finish = (
      status: NotificationCampaignStatus,
      data: Prisma.NotificationCampaignUpdateManyMutationInput = {},
    ) =>
      this.prisma.notificationCampaign.updateMany({
        where: { id, status: Status.SENDING },
        data: { status, ...data },
      });
    const blogNow = () =>
      c.liveBlogId
        ? this.prisma.liveBlog.findUnique({
            where: { id: c.liveBlogId },
            select: {
              id: true,
              slug: true,
              status: true,
              endsAt: true,
              featuredImage: true,
            },
          })
        : Promise.resolve(null);
    const stopped = (b: Awaited<ReturnType<typeof blogNow>>) =>
      !b
        ? 'The live blog was deleted.'
        : b.status !== 'LIVE' || (b.endsAt && b.endsAt.getTime() <= Date.now())
          ? 'The live blog is no longer running.'
          : null;

    const first = await blogNow();
    const why =
      stopped(first) ??
      (Date.now() - c.createdAt.getTime() > LIVE_PUSH_WINDOW_MS
        ? 'The notification waited too long to go out.'
        : null);
    if (why || !first) {
      await finish(Status.SKIPPED, {
        note: why ?? 'The live blog was deleted.',
      });
      return;
    }
    if (!this.firebase.configured) {
      await finish(Status.SKIPPED, {
        note: 'Push isn’t set up on this server (FCM_PROJECT_ID, FCM_SERVICE_ACCOUNT).',
      });
      return;
    }
    const image = this.pushImage(first.featuredImage);
    const sentKey = `live:${id}`;
    let { recipients, delivered, failed } = c;
    const errors: string[] = [];
    let cursor = '';
    try {
      for (;;) {
        const halt = stopped(await blogNow());
        if (halt) {
          await finish(recipients ? Status.SENT : Status.SKIPPED, {
            recipients,
            delivered,
            failed,
            ...(recipients ? { sentAt: new Date() } : {}),
            note: recipients
              ? `Stopped after ${recipients} reader(s). ${halt}`
              : halt,
          });
          return;
        }
        const batch = await this.breakingReaders(cursor);
        if (!batch.length) break;
        cursor = batch[batch.length - 1].userId;
        const admitted = await this.admit(
          sentKey,
          batch.map((r) => r.userId),
        );
        const readers = batch.filter((r) => admitted.has(r.userId));
        let sent: SendResult;
        try {
          sent = await this.sendLive(c, first.slug, image, readers);
        } catch (err) {
          sent = {
            delivered: 0,
            failed: 0,
            reached: new Set(),
            errors: [],
            outage: (err as { code?: string }).code ?? (err as Error).message,
          };
        }
        await this.release(
          sentKey,
          readers.map((r) => r.userId).filter((u) => !sent.reached.has(u)),
        );
        recipients += sent.reached.size;
        delivered += sent.delivered;
        failed += sent.failed;
        errors.push(...sent.errors);
        await this.prisma.notificationCampaign.updateMany({
          where: { id, status: Status.SENDING },
          data: { recipients, delivered, failed },
        });
        if (sent.outage) {
          const at = new Date(Date.now() + RETRY_AFTER_MS);
          await finish(Status.QUEUED, {
            scheduledAt: at,
            note: `FCM was unavailable (${sent.outage.slice(0, 120)}); trying the rest again at ${at.toISOString()}.`,
          });
          return;
        }
        if (batch.length < USERS_PER_BATCH) break;
      }
    } catch (err) {
      this.logger.warn(`Live push ${id} failed: ${(err as Error).message}`);
      await finish(Status.FAILED, {
        recipients,
        delivered,
        failed,
        note: (err as Error).message.slice(0, 500),
      });
      return;
    }
    const refusedAll = delivered === 0 && failed > 0 && errors.length > 0;
    await finish(refusedAll ? Status.FAILED : Status.SENT, {
      recipients,
      delivered,
      failed,
      sentAt: new Date(),
      note: refusedAll
        ? `FCM refused every message (${mostCommon(errors)}).`
        : recipients
          ? null
          : 'No readers to send it to.',
    });
    this.logger.log(
      `Live push ${id} reached ${recipients} reader(s), ${delivered} device(s)`,
    );
  }

  private async sendLive(
    c: { id: string; title: string; body: string; liveBlogId: string | null },
    slug: string,
    image: string | undefined,
    readers: Recipient[],
  ): Promise<SendResult> {
    if (!readers.length) {
      return {
        delivered: 0,
        failed: 0,
        reached: new Set(),
        errors: [],
        outage: null,
      };
    }
    const tokens = await this.prisma.deviceToken.findMany({
      where: { userId: { in: readers.map((r) => r.userId) } },
      select: { userId: true, token: true },
    });
    const owner = new Map(tokens.map((t) => [t.token, t.userId]));
    return this.multicast(
      new Map([[c.title, tokens.map((t) => t.token)]]),
      owner,
      (chunk, title) => ({
        tokens: chunk,
        notification: {
          title,
          body: c.body,
          ...(image ? { imageUrl: image } : {}),
        },
        // The app opens the live blog from these (FCM data values are
        // strings). No `type: 'news'`: older apps would look for a story.
        data: {
          kind: 'live_blog',
          slug,
          liveBlogId: c.liveBlogId ?? '',
          campaignId: c.id,
        },
        android: {
          priority: 'high',
          notification: {
            channelId: NEWS_CHANNEL_ID,
            // A newer notification about the same live blog replaces it.
            tag: `live-${c.liveBlogId ?? c.id}`,
            icon: 'ic_stat_notify',
            color: '#22D38A',
          },
        },
        apns: {
          payload: { aps: { sound: 'default', threadId: 'news' } },
          ...(image ? { fcmOptions: { imageUrl: image } } : {}),
        },
      }),
    );
  }

  // ── Helpers ─────────────────────────────────────────────────────────

  /** Create a campaign unless one with this key exists; true if created. */
  private async create(
    data: Prisma.NotificationCampaignUncheckedCreateInput,
  ): Promise<boolean> {
    try {
      await this.prisma.notificationCampaign.create({ data });
      return true;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return false;
      }
      throw err;
    }
  }

  /**
   * Queues the editor's notification a story asked for ("Send a
   * notification when published") now that it is live, with its audit row.
   * The staff member's choice is the story's own notify_on_publish entry;
   * this one is the system sending it. False if it already exists.
   */
  private async createEditorsPick(
    s: { id: string; title: string; publishedAt: Date | null },
    now: Date,
  ): Promise<boolean> {
    try {
      await this.prisma.$transaction(async (tx) => {
        const c = await tx.notificationCampaign.create({
          data: editorsPickCampaign(s, now),
          select: { id: true },
        });
        await this.audit.record(
          {
            actor: null,
            action: 'news.article.notify',
            entityType: 'NewsArticle',
            entityId: s.id,
            after: { campaignId: c.id, kind: Kind.EDITORS_PICK },
            meta: {
              title: s.title,
              when: 'on publish',
              audience: 'App readers with breaking alerts on',
            },
          },
          tx,
        );
      });
      return true;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        return false;
      }
      throw err;
    }
  }

  /**
   * A send with no progress for STUCK_MS was cut off (the worker stopped
   * mid-send): queue the rest again. Readers it already reached are
   * skipped, and a story past its window is dropped when the retry starts.
   */
  private async resumeStuck(now: Date) {
    await this.prisma.notificationCampaign.updateMany({
      where: {
        status: Status.SENDING,
        updatedAt: { lt: new Date(now.getTime() - STUCK_MS) },
      },
      data: {
        status: Status.QUEUED,
        scheduledAt: now,
        note: 'Resumed after an interruption.',
      },
    });
  }

  private stillListed(s: Story) {
    return (
      s.status === 'PUBLISHED' &&
      !s.retractedAt &&
      !!s.publishedAt &&
      s.publishedAt.getTime() <= Date.now()
    );
  }

  private stockTitle(symbol: string) {
    const name = this.directory.nameFor(symbol);
    return `${name ? shortCompanyName(name) : symbol} in the news`;
  }

  private audienceSymbols(audience: Prisma.JsonValue): string[] {
    const stocks =
      audience && typeof audience === 'object' && !Array.isArray(audience)
        ? (audience as Record<string, unknown>).stocks
        : null;
    return Array.isArray(stocks)
      ? stocks.filter((s): s is string => typeof s === 'string')
      : [];
  }

  /** A mid-sized copy of the story's picture, if it is served over https. */
  private pushImage(a: MediaAsset | null): string | undefined {
    if (!a || a.status !== MediaStatus.READY) return undefined;
    const variants = Object.values(
      (a.variants ?? {}) as Record<string, { key: string; width: number }>,
    ).sort((x, y) => x.width - y.width);
    const pick =
      variants.find((v) => v.width >= 400 && v.width <= 800) ?? variants[0];
    const url = this.storage.publicUrl(pick?.key ?? a.storageKey);
    return url.startsWith('https://') ? url : undefined;
  }
}

/** The most frequent of some error codes. */
function mostCommon(codes: string[]): string {
  const counts = new Map<string, number>();
  for (const c of codes) counts.set(c, (counts.get(c) ?? 0) + 1);
  return [...counts].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'unknown';
}
