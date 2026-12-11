import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import {
  NewsStatus,
  Prisma,
  SocialAccount,
  SocialAccountStatus,
  SocialNetwork,
  SocialPostStatus,
} from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { AuditService } from '../audit/audit.service';
import { capabilities } from '../newsroom/articles/article-access';
import { listedWhere } from '../newsroom/public/public-articles';
import { PrismaService } from '../prisma/prisma.service';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import { SocialClients } from './networks/clients';
import { SocialApiError } from './networks/http';
import {
  AccountCredentials,
  istDayStart,
  SocialAccountsService,
} from './social-accounts.service';
import {
  AUTO_WINDOW_MS,
  GRACE_MS,
  MAX_ATTEMPTS,
  NETWORK_RULES,
  POSTS_PER_SWEEP,
  readAccountSettings,
  RETRY_AFTER_MS,
  storyImageUrl,
  storyUrl,
  STUCK_MS,
  trackedStoryUrl,
} from './social-config';
import {
  composePost,
  linkedInCommentary,
  metaDescription,
  SocialContent,
} from './social-content';
import { SocialSetupService } from './social-setup.service';

const P = SocialPostStatus;
/// A network asking us to wait longer than this has said no for today.
const LONGEST_WAIT_MS = 2 * 3_600_000;

/** A network's message as a sentence, so more can follow it. */
function sentence(message: string): string {
  const m = message.trim();
  return /[.!?…]$/.test(m) ? m : `${m}.`;
}

const STORY_SELECT = {
  id: true,
  slug: true,
  title: true,
  subtitle: true,
  summary: true,
  seo: true,
  status: true,
  publishedAt: true,
  firstPublishedAt: true,
  retractedAt: true,
  shareOnPublish: true,
  createdById: true,
  featuredImageId: true,
  tags: {
    select: { tag: { select: { name: true } } },
    orderBy: { tag: { name: 'asc' } },
  },
} satisfies Prisma.NewsArticleSelect;
type Story = Prisma.NewsArticleGetPayload<{ select: typeof STORY_SELECT }>;

/** What the access rules need (newsroom/articles/article-access.ts). */
const ACCESS_SELECT = {
  id: true,
  title: true,
  status: true,
  createdById: true,
  firstPublishedAt: true,
  publishedAt: true,
  retractedAt: true,
  shareOnPublish: true,
  updatedAt: true,
  assignments: { select: { assigneeId: true, role: true, status: true } },
} satisfies Prisma.NewsArticleSelect;

const POST_VIEW_SELECT = {
  id: true,
  status: true,
  manual: true,
  url: true,
  note: true,
  text: true,
  attempts: true,
  dueAt: true,
  postedAt: true,
  createdAt: true,
} satisfies Prisma.SocialPostSelect;

/** Live on the website and not retracted (public-articles.ts listedWhere). */
function isListed(
  a: {
    status: NewsStatus;
    publishedAt: Date | null;
    retractedAt: Date | null;
  },
  now: Date,
): boolean {
  return (
    a.status === NewsStatus.PUBLISHED &&
    !!a.publishedAt &&
    a.publishedAt.getTime() <= now.getTime() &&
    !a.retractedAt
  );
}

/** The story has a picture for its share image (featured, or the SEO one). */
function hasPicture(a: { featuredImageId: string | null; seo: unknown }) {
  const seo = (a.seo && typeof a.seo === 'object' ? a.seo : {}) as {
    ogImageId?: unknown;
  };
  return !!a.featuredImageId || typeof seo.ogImageId === 'string';
}

export type DeliveryOutcome = 'POSTED' | 'SKIPPED' | 'FAILED' | 'RETRY';

/**
 * Posting stories to the newsroom's social accounts. The worker's sweep
 * (every 30 seconds) plans the automatic posts for stories that just went
 * live with "Share on social media" on, one per story and account ever,
 * then sends what is due, oldest first. "Share now" and "Retry" in the
 * portal queue posts for the same sweep. A story that comes down before its
 * turn isn't posted; network trouble is tried again a few times; a refused
 * sign-in marks the account for reconnecting.
 */
@Injectable()
export class SocialPostsService {
  private readonly logger = new Logger(SocialPostsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: SocialAccountsService,
    private readonly setup: SocialSetupService,
    private readonly clients: SocialClients,
    private readonly audit: AuditService,
  ) {}

  /** One pass: tidy up, plan new posts, send what is due. */
  async sweep(now = new Date()) {
    const interrupted = await this.resumeStuck(now);
    const planned = await this.plan(now);
    const due = await this.prisma.socialPost.findMany({
      where: { status: P.QUEUED, dueAt: { lte: now } },
      orderBy: [{ dueAt: 'asc' }, { createdAt: 'asc' }],
      select: { id: true },
      take: POSTS_PER_SWEEP,
    });
    let posted = 0;
    for (const p of due) {
      if ((await this.deliver(p.id)) === 'POSTED') posted++;
    }
    return { planned, posted, interrupted };
  }

  /**
   * Posts still marked as going out long after they started were cut off by
   * a restart. They may or may not have reached the network, so they are
   * not sent again by themselves.
   */
  async resumeStuck(now = new Date()): Promise<number> {
    const res = await this.prisma.socialPost.updateMany({
      where: {
        status: P.POSTING,
        startedAt: { lt: new Date(now.getTime() - STUCK_MS) },
      },
      data: {
        status: P.FAILED,
        note: 'Interrupted while posting (the server restarted). Check the account before you retry, in case it went out.',
      },
    });
    return res.count;
  }

  /**
   * The automatic posts now due: stories first published since each
   * account's automatic posting started (and within AUTO_WINDOW_MS), live
   * for GRACE_MS, with "Share on social media" on, and not yet planned for
   * that account.
   */
  async plan(now = new Date()): Promise<number> {
    const accounts = await this.prisma.socialAccount.findMany({
      where: { status: SocialAccountStatus.ACTIVE, autoPost: true },
    });
    if (accounts.length === 0) return 0;
    const earliest = Math.max(
      now.getTime() - AUTO_WINDOW_MS,
      Math.min(...accounts.map((a) => a.autoPostSince.getTime())),
    );
    const stories = await this.prisma.newsArticle.findMany({
      where: {
        AND: [
          listedWhere(now),
          {
            shareOnPublish: true,
            publishedAt: { lte: new Date(now.getTime() - GRACE_MS) },
            firstPublishedAt: { gte: new Date(earliest) },
          },
        ],
      },
      orderBy: { firstPublishedAt: 'asc' },
      take: 200,
      select: {
        id: true,
        firstPublishedAt: true,
        createdById: true,
        socialPosts: { where: { manual: false }, select: { accountId: true } },
      },
    });
    const rows: Prisma.SocialPostCreateManyInput[] = [];
    for (const s of stories) {
      const planned = new Set(s.socialPosts.map((p) => p.accountId));
      for (const a of accounts) {
        if (planned.has(a.id)) continue;
        if (!s.firstPublishedAt || s.firstPublishedAt < a.autoPostSince)
          continue;
        const settings = readAccountSettings(a.network, a.settings);
        // NEWSROOM: not the News Desk's automatic stories (made by no one).
        if (settings.stories === 'NEWSROOM' && !s.createdById) continue;
        rows.push({
          articleId: s.id,
          accountId: a.id,
          dedupeKey: `auto:${s.id}:${a.id}`,
          dueAt: now,
        });
      }
    }
    if (rows.length === 0) return 0;
    const res = await this.prisma.socialPost.createMany({
      data: rows,
      skipDuplicates: true,
    });
    return res.count;
  }

  /** Sends one queued post. Safe to call twice: only one call claims it. */
  async deliver(id: string): Promise<DeliveryOutcome | null> {
    const claimed = await this.prisma.socialPost.updateMany({
      where: { id, status: P.QUEUED },
      data: {
        status: P.POSTING,
        startedAt: new Date(),
        attempts: { increment: 1 },
      },
    });
    if (claimed.count === 0) return null;
    const post = await this.prisma.socialPost.findUniqueOrThrow({
      where: { id },
      include: { account: true, article: { select: STORY_SELECT } },
    });
    const now = new Date();
    const finish = (
      status: SocialPostStatus,
      data: Prisma.SocialPostUpdateManyMutationInput = {},
    ) =>
      this.prisma.socialPost.updateMany({
        where: { id, status: P.POSTING },
        data: { status, ...data },
      });

    const why = this.unpostable(post, now);
    if (why) {
      await finish(P.SKIPPED, { note: why });
      return 'SKIPPED';
    }
    if (post.account.status !== SocialAccountStatus.ACTIVE) {
      await finish(P.FAILED, {
        note:
          post.account.status === SocialAccountStatus.DISCONNECTED
            ? 'The account was disconnected.'
            : `${post.account.problem ?? 'The account’s sign-in stopped working.'} Connect it again, then retry.`,
      });
      return 'FAILED';
    }
    if (!post.manual) {
      const limit = readAccountSettings(
        post.account.network,
        post.account.settings,
      ).dailyLimit;
      const today = await this.prisma.socialPost.count({
        where: {
          accountId: post.accountId,
          manual: false,
          status: P.POSTED,
          postedAt: { gte: istDayStart(now) },
        },
      });
      if (today >= limit) {
        await finish(P.SKIPPED, {
          note: `This account’s limit of ${limit} automatic post${limit === 1 ? '' : 's'} a day was reached.`,
        });
        return 'SKIPPED';
      }
    }

    const content = await this.content(post.article, post.account);
    try {
      await this.warm(post.article);
      const { account, credentials } = await this.accounts.usable(
        post.account,
        now,
      );
      const result = await this.publish(
        account,
        credentials,
        content,
        post.article,
      );
      const postedAt = new Date();
      await this.prisma.$transaction([
        this.prisma.socialPost.updateMany({
          where: { id, status: P.POSTING },
          data: {
            status: P.POSTED,
            externalId: result.externalId.slice(0, 500),
            url: result.url?.slice(0, 2000) ?? null,
            text: content.text,
            note: null,
            postedAt,
          },
        }),
        this.prisma.socialAccount.update({
          where: { id: account.id },
          data: { lastPostedAt: postedAt },
        }),
      ]);
      this.logger.log(
        `Posted "${post.article.title}" to ${NETWORK_RULES[account.network].label} (${account.name})`,
      );
      return 'POSTED';
    } catch (err) {
      return this.failed(post, err, content, finish);
    }
  }

  /** Why a post shouldn't go out (now or ever), or null. */
  private unpostable(
    post: {
      manual: boolean;
      article: Story;
      account: SocialAccount;
    },
    now: Date,
  ): string | null {
    const a = post.article;
    if (!isListed(a, now)) {
      return a.retractedAt
        ? 'The story was retracted.'
        : 'The story isn’t on the website any more.';
    }
    if (!post.manual) {
      if (!a.shareOnPublish) {
        return 'Sharing on social media was switched off for this story.';
      }
      if (
        a.firstPublishedAt &&
        now.getTime() - a.firstPublishedAt.getTime() > AUTO_WINDOW_MS
      ) {
        return 'Too old to post automatically: it went live more than 12 hours ago.';
      }
    }
    if (NETWORK_RULES[post.account.network].needsPicture && !hasPicture(a)) {
      return `${NETWORK_RULES[post.account.network].label} posts need a picture, and this story has none.`;
    }
    return null;
  }

  private async failed(
    post: {
      id: string;
      attempts: number;
      accountId: string;
      account: SocialAccount;
    },
    err: unknown,
    content: SocialContent,
    finish: (
      status: SocialPostStatus,
      data?: Prisma.SocialPostUpdateManyMutationInput,
    ) => Promise<unknown>,
  ): Promise<DeliveryOutcome> {
    const e =
      err instanceof SocialApiError
        ? err
        : new SocialApiError(
            `Something went wrong while posting: ${err instanceof Error ? err.message : 'unknown error'}`,
            'temporary',
          );
    if (!(err instanceof SocialApiError)) {
      this.logger.error(
        `Social post ${post.id} failed unexpectedly: ${err instanceof Error ? (err.stack ?? err.message) : 'unknown error'}`,
      );
    }
    const label = NETWORK_RULES[post.account.network].label;
    // The claim counted this try already (the row was read after it).
    const attempts = post.attempts;
    if (e.kind === 'auth') {
      await this.accounts.needsReconnect(post.accountId, e.message);
      await finish(P.FAILED, {
        note: `${sentence(e.message)} Connect the account again, then retry.`,
        text: content.text,
      });
      return 'FAILED';
    }
    if (e.kind === 'temporary' || e.kind === 'rate') {
      const wait = Math.max(
        RETRY_AFTER_MS[Math.min(attempts, RETRY_AFTER_MS.length) - 1],
        e.retryAfterMs ?? 0,
      );
      if (attempts < MAX_ATTEMPTS && wait <= LONGEST_WAIT_MS) {
        await this.prisma.socialPost.updateMany({
          where: { id: post.id, status: P.POSTING },
          data: {
            status: P.QUEUED,
            dueAt: new Date(Date.now() + wait),
            note: `${sentence(e.message)} Trying again in ${Math.round(wait / 60_000) || 1} min.`,
          },
        });
        this.logger.warn(
          `${label} post ${post.id} will be tried again: ${e.message}`,
        );
        return 'RETRY';
      }
    }
    await finish(P.FAILED, { note: e.message, text: content.text });
    this.logger.warn(`${label} post ${post.id} failed: ${e.message}`);
    return 'FAILED';
  }

  /** The post for the account's network. */
  async content(story: Story, account: SocialAccount): Promise<SocialContent> {
    const site = this.setup.siteUrl();
    const settings = readAccountSettings(account.network, account.settings);
    return composePost(
      account.network,
      {
        slug: story.slug,
        title: story.title,
        description: metaDescription(story),
        tags: story.tags.map((t) => t.tag.name),
      },
      {
        hashtags: settings.hashtags,
        link: trackedStoryUrl(
          site,
          story.slug,
          account.network,
          await this.setup.utm(),
        ),
        plainLink: storyUrl(site, story.slug),
      },
    );
  }

  /**
   * Opens the story's page (and its share picture) on the website before
   * the networks look, so they find it ready. A page that isn't there yet
   * is tried again later.
   */
  private async warm(story: Story): Promise<void> {
    const site = this.setup.siteUrl();
    const page = await this.clients.http.request(storyUrl(site, story.slug), {
      headers: { accept: 'text/html' },
      timeoutMs: 30_000,
    });
    if (!page.ok) {
      throw new SocialApiError(
        page.status === 404
          ? 'The story’s page isn’t on the website yet.'
          : `The website answered HTTP ${page.status} for the story’s page.`,
        'temporary',
        page.status,
      );
    }
    if (hasPicture(story)) {
      await this.clients.http
        .request(storyImageUrl(site, story.slug, 'og.jpg'), {
          headers: { accept: 'image/*' },
          timeoutMs: 30_000,
        })
        .catch(() => undefined);
    }
  }

  private async publish(
    account: SocialAccount,
    credentials: AccountCredentials,
    content: SocialContent,
    story: Story,
  ): Promise<{ externalId: string; url: string | null }> {
    const token = credentials.accessToken;
    const site = this.setup.siteUrl();
    switch (account.network) {
      case SocialNetwork.X:
        return this.clients.x.post(token, content.text, account.username);
      case SocialNetwork.FACEBOOK:
        return this.clients.meta.postToPage(token, account.externalId, {
          message: content.text,
          link: content.link,
        });
      case SocialNetwork.INSTAGRAM:
        return this.clients.meta.postToInstagram(token, account.externalId, {
          // The whole picture: a crop can cut off what it shows.
          imageUrl: storyImageUrl(site, story.slug, 'instagram.jpg'),
          caption: content.text,
        });
      case SocialNetwork.LINKEDIN: {
        let thumbnail: string | null = null;
        if (hasPicture(story)) {
          const img = await this.clients.http.download(
            storyImageUrl(site, story.slug, 'og.jpg'),
          );
          if (img) {
            try {
              thumbnail = await this.clients.linkedin.uploadImage(
                token,
                account.externalId,
                img.bytes,
              );
            } catch (err) {
              if (err instanceof SocialApiError && err.kind === 'auth')
                throw err;
              this.logger.warn(
                `LinkedIn picture upload failed; posting without it: ${(err as Error).message}`,
              );
            }
          }
        }
        return this.clients.linkedin.post(token, {
          author: account.externalId,
          commentary: linkedInCommentary(content.body, content.hashtags),
          source: content.link,
          title: content.title,
          description: content.description,
          thumbnail,
        });
      }
      case SocialNetwork.THREADS:
        return this.clients.threads.post(token, account.externalId, {
          text: content.text,
          link: content.link,
          topic: content.hashtags[0],
        });
      case SocialNetwork.TELEGRAM:
        return this.clients.telegram.post(token, account.externalId, {
          text: content.text,
          link: content.link,
          username: account.username,
        });
    }
  }

  // ── The story editor ───────────────────────────────────────────────────

  private async accessRow(id: string) {
    const a = await this.prisma.newsArticle.findUnique({
      where: { id },
      select: ACCESS_SELECT,
    });
    if (!a) throw new NotFoundException('Article not found.');
    return a;
  }

  /**
   * The story's social media card in the editor: its switch, and for each
   * connected account whether it posts the story by itself and what was
   * posted.
   */
  async storyView(actor: StaffPrincipal, articleId: string, now = new Date()) {
    const a = await this.accessRow(articleId);
    const can = capabilities(a, actor);
    if (!can.read) throw new NotFoundException('Article not found.');
    const [accounts, posts] = await Promise.all([
      this.prisma.socialAccount.findMany({
        where: { status: { not: SocialAccountStatus.DISCONNECTED } },
        orderBy: [{ network: 'asc' }, { name: 'asc' }],
      }),
      this.prisma.socialPost.findMany({
        where: { articleId },
        orderBy: { createdAt: 'desc' },
        select: { ...POST_VIEW_SELECT, accountId: true },
      }),
    ]);
    const live = isListed(a, now);
    return {
      shareOnPublish: a.shareOnPublish,
      live,
      firstPublishedAt: a.firstPublishedAt,
      can: { share: can.share },
      accounts: accounts.map((acc) => {
        const settings = readAccountSettings(acc.network, acc.settings);
        const mine = posts.filter((p) => p.accountId === acc.id);
        return {
          account: {
            id: acc.id,
            network: acc.network,
            networkLabel: NETWORK_RULES[acc.network].label,
            name: acc.name,
            username: acc.username,
            pictureUrl: acc.pictureUrl,
            status: acc.status,
            autoPost: acc.autoPost,
            stories: settings.stories,
          },
          posts: mine,
          // Whether this account posts the story by itself when it goes live.
          autoPosts:
            a.shareOnPublish &&
            acc.status === SocialAccountStatus.ACTIVE &&
            acc.autoPost &&
            (settings.stories === 'ALL' || !!a.createdById),
        };
      }),
    };
  }

  /** "Share on social media when published", kept on the story. */
  async setShareOnPublish(
    actor: StaffPrincipal,
    articleId: string,
    on: boolean,
    client: ClientInfo,
  ) {
    const a = await this.accessRow(articleId);
    const can = capabilities(a, actor);
    if (!can.read) throw new NotFoundException('Article not found.');
    if (!can.share) {
      throw new ForbiddenException(
        'You don’t have permission to change social media sharing.',
      );
    }
    if (a.shareOnPublish !== on) {
      await this.prisma.$transaction(async (tx) => {
        await tx.newsArticle.update({
          where: { id: articleId },
          // Not an edit of the story: readers never see an "Updated" time.
          data: { shareOnPublish: on, updatedAt: a.updatedAt },
        });
        if (!on) {
          // Automatic posts still waiting don't go out.
          await tx.socialPost.updateMany({
            where: { articleId, manual: false, status: P.QUEUED },
            data: {
              status: P.SKIPPED,
              note: 'Sharing on social media was switched off for this story.',
            },
          });
        }
        await this.audit.record(
          {
            actor: { userId: actor.userId, email: actor.email },
            action: 'news.article.share_on_publish',
            entityType: 'NewsArticle',
            entityId: articleId,
            before: { shareOnPublish: a.shareOnPublish },
            after: { shareOnPublish: on },
            ...client,
          },
          tx,
        );
      });
    }
    return this.storyView(actor, articleId);
  }

  /** "Share now": a live story to the accounts picked, at the next sweep. */
  async shareNow(
    actor: StaffPrincipal,
    articleId: string,
    accountIds: string[],
    client: ClientInfo,
    now = new Date(),
  ) {
    const a = await this.accessRow(articleId);
    const can = capabilities(a, actor);
    if (!can.read) throw new NotFoundException('Article not found.');
    if (!can.share) {
      throw new ForbiddenException(
        'You don’t have permission to share stories on social media.',
      );
    }
    if (!isListed(a, now)) {
      throw new BadRequestException(
        a.retractedAt
          ? 'Retracted stories can’t be shared.'
          : 'Publish the story first. While it isn’t live, switch on Share on social media to post it when it goes out.',
      );
    }
    const ids = [...new Set(accountIds)];
    const accounts = await this.prisma.socialAccount.findMany({
      where: { id: { in: ids }, status: SocialAccountStatus.ACTIVE },
      select: { id: true, network: true, name: true },
    });
    if (accounts.length !== ids.length) {
      throw new BadRequestException(
        'Some of those accounts aren’t connected, or need connecting again. Reload and pick again.',
      );
    }
    const busy = await this.prisma.socialPost.findMany({
      where: {
        articleId,
        accountId: { in: ids },
        status: { in: [P.QUEUED, P.POSTING] },
      },
      select: { account: { select: { name: true } } },
    });
    if (busy.length) {
      throw new ConflictException(
        `This story is already on its way to ${busy.map((b) => b.account.name).join(', ')}.`,
      );
    }
    // A story that only just went live gets the same head start as the
    // automatic posts, so the website has its page ready.
    const dueAt = new Date(
      Math.max(now.getTime(), (a.publishedAt?.getTime() ?? 0) + GRACE_MS),
    );
    await this.prisma.$transaction(async (tx) => {
      await tx.socialPost.createMany({
        data: accounts.map((acc) => ({
          articleId,
          accountId: acc.id,
          dedupeKey: `manual:${randomUUID()}`,
          manual: true,
          requestedById: actor.staffId,
          dueAt,
        })),
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.article.social_share',
          entityType: 'NewsArticle',
          entityId: articleId,
          after: {
            accounts: accounts.map((acc) => ({
              id: acc.id,
              network: acc.network,
              name: acc.name,
            })),
          },
          meta: { title: a.title },
          ...client,
        },
        tx,
      );
    });
    return this.storyView(actor, articleId, now);
  }

  /** "Retry" a failed or skipped post: by hand now, at the next sweep. */
  async retry(actor: StaffPrincipal, postId: string, client: ClientInfo) {
    const post = await this.prisma.socialPost.findUnique({
      where: { id: postId },
      include: {
        account: true,
        article: { select: ACCESS_SELECT },
      },
    });
    if (!post) throw new NotFoundException('That post wasn’t found.');
    const can = capabilities(post.article, actor);
    if (!can.read) throw new NotFoundException('That post wasn’t found.');
    if (!can.share) {
      throw new ForbiddenException(
        'You don’t have permission to share stories on social media.',
      );
    }
    if (post.status !== P.FAILED && post.status !== P.SKIPPED) {
      throw new ConflictException(
        'Only failed or skipped posts can be retried.',
      );
    }
    if (post.account.status !== SocialAccountStatus.ACTIVE) {
      throw new BadRequestException(
        post.account.status === SocialAccountStatus.DISCONNECTED
          ? 'That account was disconnected.'
          : 'Connect the account again first.',
      );
    }
    if (!isListed(post.article, new Date())) {
      throw new BadRequestException('The story isn’t live on the website.');
    }
    const busy = await this.prisma.socialPost.count({
      where: {
        articleId: post.articleId,
        accountId: post.accountId,
        status: { in: [P.QUEUED, P.POSTING] },
      },
    });
    if (busy) {
      throw new ConflictException('This story is already on its way there.');
    }
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.socialPost.updateMany({
        where: { id: postId, status: post.status },
        data: {
          status: P.QUEUED,
          // A person asked for it: no daily limit, no 12-hour window.
          manual: true,
          requestedById: actor.staffId,
          attempts: 0,
          dueAt: new Date(),
          note: null,
          startedAt: null,
        },
      });
      if (res.count === 0) {
        throw new ConflictException('That post changed meanwhile. Reload.');
      }
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'social.post.retry',
          entityType: 'SocialPost',
          entityId: postId,
          before: { status: post.status, note: post.note },
          meta: {
            articleId: post.articleId,
            network: post.account.network,
            account: post.account.name,
          },
          ...client,
        },
        tx,
      );
    });
    return { ok: true };
  }

  // ── The portal's post log ──────────────────────────────────────────────

  async log(q: {
    status?: SocialPostStatus;
    network?: SocialNetwork;
    accountId?: string;
    before?: string;
    limit?: number;
  }) {
    const limit = q.limit ?? 30;
    const where: Prisma.SocialPostWhereInput = {
      ...(q.status ? { status: q.status } : {}),
      ...(q.accountId ? { accountId: q.accountId } : {}),
      ...(q.network ? { account: { network: q.network } } : {}),
    };
    const rows = await this.prisma.socialPost.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      ...(q.before ? { cursor: { id: q.before }, skip: 1 } : {}),
      select: {
        ...POST_VIEW_SELECT,
        article: { select: { id: true, title: true, slug: true } },
        account: {
          select: {
            id: true,
            network: true,
            name: true,
            username: true,
            status: true,
          },
        },
      },
    });
    const [queued, failed] = await Promise.all([
      this.prisma.socialPost.count({
        where: { status: { in: [P.QUEUED, P.POSTING] } },
      }),
      this.prisma.socialPost.count({
        where: {
          status: P.FAILED,
          createdAt: { gte: new Date(Date.now() - 7 * 86_400_000) },
        },
      }),
    ]);
    return {
      items: rows.map((r) => ({
        ...r,
        account: {
          ...r.account,
          networkLabel: NETWORK_RULES[r.account.network].label,
        },
      })),
      next: rows.length === limit ? rows[rows.length - 1].id : null,
      counts: { queued, failedThisWeek: failed },
    };
  }
}
