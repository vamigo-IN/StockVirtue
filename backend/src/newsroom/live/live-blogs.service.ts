import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  LiveBlogStatus,
  LiveUpdateKind,
  NewsStatus,
  NotificationCampaignKind,
  Prisma,
} from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ClientInfo, StaffPrincipal } from '../../staff/staff-request';
import { capabilities, has } from '../articles/article-access';
import { ArticlesService } from '../articles/articles.service';
import { WidgetValidation } from '../content/widget-validation.service';
import { MediaService } from '../media/media.service';
import { NewsCache } from '../public/news-cache';
import { listedWhere, MIN_INDEXABLE_WORDS } from '../public/public-articles';
import { freeSlug, slugify } from '../slug';
import {
  CreateLiveBlogDto,
  CreateLiveUpdateDto,
  LiveListQueryDto,
  UpdateLiveBlogDto,
  UpdateLiveUpdateDto,
} from './live-blogs.dto';
import { LiveCache, livePath } from './live-cache';
import {
  cleanKeyPoints,
  coverageProblem,
  headWords,
  isPublicStatus,
  LIVE_PUSH_GAP_MS,
  LIVE_START_TITLE,
  MAX_PINNED,
  missingToPublish,
  parseTopics,
  RESERVED_LIVE_SLUGS,
  storyFits,
  updateExcerpt,
} from './live-rules';

const S = LiveBlogStatus;
const LIST_SIZE = 30;
const DESK_PAGE = 30;
/// Statuses a story can't be added to a live blog in.
const CLOSED_STORY: NewsStatus[] = [
  NewsStatus.REJECTED,
  NewsStatus.CANCELLED,
  NewsStatus.ARCHIVED,
];
const MANAGE_DENIED =
  'Live blogs are set up by staff with the live.manage permission. Ask a newsroom admin.';
const UPDATE_DENIED =
  'Posting in live blogs needs the live.update permission. Ask a newsroom admin.';
const FEATURE_DENIED =
  'Featuring a live blog and sending its notifications needs live.manage and news.feature.';

const BLOG_SELECT = {
  id: true,
  slug: true,
  title: true,
  summary: true,
  keyPoints: true,
  status: true,
  startsAt: true,
  endsAt: true,
  publishedAt: true,
  endedAt: true,
  lastUpdateAt: true,
  revision: true,
  categoryId: true,
  authorId: true,
  featuredImageId: true,
  featuredImageAlt: true,
  topics: true,
  isFeatured: true,
  notifyOnLive: true,
  seo: true,
  wordCount: true,
  createdById: true,
  updatedById: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, slug: true, name: true } },
  author: { select: { id: true, slug: true, name: true } },
  featuredImage: true,
} satisfies Prisma.LiveBlogSelect;
type BlogRow = Prisma.LiveBlogGetPayload<{ select: typeof BLOG_SELECT }>;

const UPDATE_SELECT = {
  id: true,
  liveBlogId: true,
  kind: true,
  title: true,
  content: true,
  contentText: true,
  isPinned: true,
  publishedAt: true,
  createdById: true,
  updatedById: true,
  createdAt: true,
  updatedAt: true,
  article: {
    select: {
      id: true,
      slug: true,
      title: true,
      status: true,
      publishedAt: true,
      retractedAt: true,
    },
  },
} satisfies Prisma.LiveBlogUpdateSelect;
type UpdateRow = Prisma.LiveBlogUpdateGetPayload<{
  select: typeof UPDATE_SELECT;
}>;

interface LiveSeo {
  title?: unknown;
  description?: unknown;
  noIndex?: unknown;
}

const text = (v: unknown) => (typeof v === 'string' ? v : '');

/** Plain JSON for an audit row (dates as ISO strings). */
const jsonSafe = (o: Record<string, unknown>): Prisma.InputJsonValue =>
  JSON.parse(JSON.stringify(o)) as Prisma.InputJsonValue;

function parseDate(v: string | null | undefined): Date | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException('That date and time could not be read.');
  }
  return d;
}

/** Running for readers now: live, and not past its end time. */
function running(
  b: { status: LiveBlogStatus; endsAt: Date | null },
  now = new Date(),
) {
  return (
    b.status === S.LIVE && (!b.endsAt || b.endsAt.getTime() > now.getTime())
  );
}

/**
 * The portal's live blog desk: setting live blogs up, starting, scheduling,
 * ending and resuming them, the updates staff post in them, their
 * notifications, and the story editor's "Add to live blog". Every change is
 * audited; a change readers can see clears the live cache (LiveCache) and
 * tells search engines, at most every few minutes.
 */
@Injectable()
export class LiveBlogsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly articles: ArticlesService,
    private readonly widgets: WidgetValidation,
    private readonly media: MediaService,
    private readonly cache: LiveCache,
    private readonly newsCache: NewsCache,
  ) {}

  // ── Live blogs ──────────────────────────────────────────────────────

  async list(actor: StaffPrincipal, q: LiveListQueryDto) {
    this.requireDesk(actor);
    const page = q.page ?? 1;
    const term = q.q?.trim();
    const where: Prisma.LiveBlogWhereInput = {
      ...(q.status && q.status !== 'all' ? { status: q.status } : {}),
      ...(term ? { title: { contains: term, mode: 'insensitive' } } : {}),
    };
    const [rows, total, groups] = await Promise.all([
      this.prisma.liveBlog.findMany({
        where,
        // Running ones first, then the newest work.
        orderBy: [{ status: 'asc' }, { updatedAt: 'desc' }],
        skip: (page - 1) * LIST_SIZE,
        take: LIST_SIZE,
        select: {
          id: true,
          slug: true,
          title: true,
          status: true,
          startsAt: true,
          endsAt: true,
          publishedAt: true,
          endedAt: true,
          lastUpdateAt: true,
          isFeatured: true,
          updatedAt: true,
          category: { select: { slug: true, name: true } },
          _count: { select: { updates: true } },
        },
      }),
      this.prisma.liveBlog.count({ where }),
      this.prisma.liveBlog.groupBy({
        by: ['status'],
        where: term ? { title: { contains: term, mode: 'insensitive' } } : {},
        _count: { _all: true },
      }),
    ]);
    const counts: Record<string, number> = { all: 0 };
    for (const g of groups) {
      counts[g.status] = g._count._all;
      counts.all += g._count._all;
    }
    const now = new Date();
    return {
      items: rows.map(({ _count, ...r }) => ({
        ...r,
        isRunning: running(r, now),
        updates: _count.updates,
      })),
      page,
      pageSize: LIST_SIZE,
      total,
      counts,
      can: this.can(actor),
    };
  }

  async create(
    actor: StaffPrincipal,
    dto: CreateLiveBlogDto,
    client: ClientInfo,
  ) {
    this.requireManage(actor);
    const title = dto.title.trim();
    if (dto.categoryId) await this.requireCategory(dto.categoryId);
    // The writer's own byline, if they have one.
    const byline = await this.prisma.newsAuthor.findFirst({
      where: { staffId: actor.staffId, isActive: true },
      select: { id: true },
    });
    const slug = await freeSlug(
      slugify(title),
      async (s) =>
        RESERVED_LIVE_SLUGS.has(s) ||
        !!(await this.prisma.liveBlog.count({ where: { slug: s } })),
      'live',
    );
    const blog = await this.prisma.$transaction(async (tx) => {
      const b = await tx.liveBlog.create({
        data: {
          slug,
          title,
          categoryId: dto.categoryId ?? null,
          authorId: byline?.id ?? null,
          createdById: actor.staffId,
          updatedById: actor.staffId,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.create',
          entityType: 'LiveBlog',
          entityId: b.id,
          after: { title, slug },
          ...client,
        },
        tx,
      );
      return b;
    });
    return this.get(actor, blog.id);
  }

  async get(actor: StaffPrincipal, id: string) {
    this.requireDesk(actor);
    const b = await this.load(id);
    const topics = parseTopics(b.topics);
    const [counts, campaigns, staff, topicTags] = await Promise.all([
      this.prisma.liveBlogUpdate.groupBy({
        by: ['kind', 'isPinned'],
        where: { liveBlogId: id },
        _count: { _all: true },
      }),
      this.prisma.notificationCampaign.findMany({
        where: { liveBlogId: id },
        orderBy: { createdAt: 'desc' },
        take: 5,
        select: {
          id: true,
          title: true,
          body: true,
          status: true,
          scheduledAt: true,
          sentAt: true,
          recipients: true,
          note: true,
          createdAt: true,
        },
      }),
      this.staffNames([b.createdById, b.updatedById]),
      topics.tagIds.length
        ? this.prisma.newsTag.findMany({
            where: { id: { in: topics.tagIds } },
            select: { id: true, name: true, slug: true },
            orderBy: { name: 'asc' },
          })
        : Promise.resolve([]),
    ]);
    const sum = (f: (c: (typeof counts)[number]) => boolean) =>
      counts.filter(f).reduce((n, c) => n + c._count._all, 0);
    const seo = (b.seo ?? {}) as LiveSeo;
    const now = new Date();
    const last = campaigns[0];
    return {
      id: b.id,
      slug: b.slug,
      path: livePath(b.slug),
      title: b.title,
      summary: b.summary,
      keyPoints: cleanKeyPoints(b.keyPoints),
      status: b.status,
      isRunning: running(b, now),
      startsAt: b.startsAt,
      endsAt: b.endsAt,
      publishedAt: b.publishedAt,
      endedAt: b.endedAt,
      lastUpdateAt: b.lastUpdateAt,
      revision: b.revision,
      category: b.category,
      author: b.author,
      featuredImage: this.media.publicImage(b.featuredImage),
      featuredImageId: b.featuredImageId,
      featuredImageAlt: b.featuredImageAlt ?? '',
      topics,
      // The tags' names, for the desk's topic list.
      topicTags,
      isFeatured: b.isFeatured,
      notifyOnLive: b.notifyOnLive,
      seo: {
        title: text(seo.title),
        description: text(seo.description),
        noIndex: seo.noIndex === true,
      },
      wordCount: b.wordCount,
      minIndexWords: MIN_INDEXABLE_WORDS,
      indexable:
        isPublicStatus(b.status) &&
        seo.noIndex !== true &&
        b.wordCount >= MIN_INDEXABLE_WORDS,
      missing: missingToPublish(b),
      counts: {
        posts: sum((c) => c.kind === LiveUpdateKind.POST),
        stories: sum((c) => c.kind === LiveUpdateKind.STORY),
        pinned: sum((c) => c.isPinned),
      },
      notifications: campaigns,
      // When the next key-update notification may go (one an hour).
      notifyFrom: last
        ? new Date(last.createdAt.getTime() + LIVE_PUSH_GAP_MS)
        : null,
      createdBy: staff.get(b.createdById ?? '') ?? null,
      updatedBy: staff.get(b.updatedById ?? '') ?? null,
      createdAt: b.createdAt,
      updatedAt: b.updatedAt,
      serverNow: now,
      can: this.can(actor),
    };
  }

  async update(
    actor: StaffPrincipal,
    id: string,
    dto: UpdateLiveBlogDto,
    client: ClientInfo,
  ) {
    this.requireDesk(actor);
    const b = await this.load(id);
    const touches = (keys: (keyof UpdateLiveBlogDto)[]) =>
      keys.some((k) => dto[k] !== undefined);
    // Headline, summary and key points: anyone on the desk.
    if (
      touches(['title', 'summary', 'keyPoints']) &&
      !this.can(actor).update &&
      !this.can(actor).manage
    ) {
      throw new ForbiddenException(UPDATE_DENIED);
    }
    if (
      touches([
        'slug',
        'categoryId',
        'topics',
        'authorId',
        'featuredImageId',
        'featuredImageAlt',
        'startsAt',
        'endsAt',
        'seo',
        'isFeatured',
        'notifyOnLive',
      ])
    ) {
      this.requireManage(actor);
    }
    if (touches(['isFeatured', 'notifyOnLive']) && !this.can(actor).feature) {
      throw new ForbiddenException(FEATURE_DENIED);
    }

    const data: Prisma.LiveBlogUncheckedUpdateInput = {};
    const changed: string[] = [];
    const set = <K extends keyof Prisma.LiveBlogUncheckedUpdateInput>(
      key: K,
      value: Prisma.LiveBlogUncheckedUpdateInput[K],
    ) => {
      data[key] = value;
      changed.push(key);
    };

    if (dto.title !== undefined) set('title', dto.title.trim());
    if (dto.summary !== undefined) set('summary', dto.summary.trim());
    const keyPoints =
      dto.keyPoints !== undefined ? cleanKeyPoints(dto.keyPoints) : null;
    if (keyPoints) set('keyPoints', keyPoints);

    if (dto.slug !== undefined && dto.slug !== b.slug) {
      // Search engines and shares know the address once it has been out.
      if (b.publishedAt) {
        throw new BadRequestException(
          'The address can’t change once the live blog has been published. Change the headline instead: the address stays the same.',
        );
      }
      if (RESERVED_LIVE_SLUGS.has(dto.slug)) {
        throw new BadRequestException(
          'That address belongs to the live blogs section. Choose another.',
        );
      }
      if (await this.prisma.liveBlog.count({ where: { slug: dto.slug } })) {
        throw new ConflictException(
          'Another live blog already uses that address.',
        );
      }
      set('slug', dto.slug);
    }
    if (dto.categoryId !== undefined) {
      if (dto.categoryId) await this.requireCategory(dto.categoryId);
      else if (isPublicStatus(b.status) || b.status === S.SCHEDULED) {
        throw new BadRequestException(
          'A published live blog needs a category.',
        );
      }
      set('categoryId', dto.categoryId);
    }
    if (dto.topics !== undefined) {
      set('topics', await this.cleanTopics(dto.topics));
    }
    if (dto.authorId !== undefined) {
      if (dto.authorId) {
        const ok = await this.prisma.newsAuthor.count({
          where: { id: dto.authorId, isActive: true },
        });
        if (!ok) throw new BadRequestException('Pick a byline from the list.');
      }
      set('authorId', dto.authorId);
    }
    if (dto.featuredImageId !== undefined) {
      if (dto.featuredImageId)
        await this.media.requireReady(dto.featuredImageId);
      set('featuredImageId', dto.featuredImageId);
    }
    if (dto.featuredImageAlt !== undefined) {
      set('featuredImageAlt', dto.featuredImageAlt.trim() || null);
    }
    if (dto.seo !== undefined) {
      const next = { ...((b.seo ?? {}) as Record<string, unknown>) };
      if (dto.seo.title !== undefined) next.title = dto.seo.title.trim();
      if (dto.seo.description !== undefined)
        next.description = dto.seo.description.trim();
      if (dto.seo.noIndex !== undefined) next.noIndex = dto.seo.noIndex;
      set('seo', next as Prisma.InputJsonValue);
    }

    const now = new Date();
    const startsAt = parseDate(dto.startsAt);
    const endsAt = parseDate(dto.endsAt);
    if (startsAt !== undefined || endsAt !== undefined) {
      const nextStart = startsAt === undefined ? b.startsAt : startsAt;
      const nextEnd = endsAt === undefined ? b.endsAt : endsAt;
      if (b.status === S.ENDED && endsAt !== undefined) {
        throw new BadRequestException(
          'This live blog has ended. Resume it to give it a new end time.',
        );
      }
      if (startsAt !== undefined && b.publishedAt) {
        throw new BadRequestException(
          'The start can’t change once the live blog has been published.',
        );
      }
      if (b.status === S.SCHEDULED && startsAt !== undefined) {
        if (!startsAt || startsAt.getTime() < now.getTime() + 60_000) {
          throw new BadRequestException(
            'Pick a start at least a minute from now, or use Go live now.',
          );
        }
      }
      const problem =
        b.status === S.DRAFT && !nextEnd
          ? null
          : coverageProblem(
              b.status === S.LIVE ? (b.startsAt ?? now) : nextStart,
              nextEnd,
              now,
            );
      // A draft may hold an end in the past while it is being planned;
      // going live checks it again.
      if (problem && b.status !== S.DRAFT) {
        throw new BadRequestException(problem);
      }
      if (startsAt !== undefined) set('startsAt', startsAt);
      if (endsAt !== undefined) set('endsAt', endsAt);
    }

    if (dto.isFeatured !== undefined) set('isFeatured', dto.isFeatured);
    if (dto.notifyOnLive !== undefined) {
      if (dto.notifyOnLive && b.publishedAt) {
        throw new ConflictException(
          'This live blog has already gone live. Use Send notification now.',
        );
      }
      set('notifyOnLive', dto.notifyOnLive);
    }

    if (!changed.length) return this.get(actor, id);

    const summary = dto.summary !== undefined ? dto.summary.trim() : b.summary;
    if (dto.summary !== undefined || keyPoints) {
      const posts = await this.postWords(id);
      set(
        'wordCount',
        posts + headWords(summary, keyPoints ?? cleanKeyPoints(b.keyPoints)),
      );
    }
    data.updatedById = actor.staffId;
    data.revision = { increment: 1 };
    await this.prisma.$transaction(async (tx) => {
      await tx.liveBlog.update({ where: { id }, data });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.update',
          entityType: 'LiveBlog',
          entityId: id,
          before: jsonSafe(
            Object.fromEntries(
              changed
                .filter((k) => k !== 'wordCount' && k in b)
                .map((k) => [k, (b as Record<string, unknown>)[k]]),
            ),
          ),
          after: jsonSafe(
            Object.fromEntries(
              changed
                .filter((k) => k !== 'wordCount')
                .map((k) => [k, (data as Record<string, unknown>)[k]]),
            ),
          ),
          ...client,
        },
        tx,
      );
    });
    if (isPublicStatus(b.status)) {
      await this.cache.invalidate('live blog edited');
      // Stories added to it show its headline.
      if (dto.title !== undefined && (await this.hasStories(id))) {
        await this.newsCache.invalidate('live blog headline');
      }
      void this.cache.announce(b);
    }
    return this.get(actor, id);
  }

  /** Public now: from a draft, or a scheduled blog before its time. */
  async goLive(
    actor: StaffPrincipal,
    id: string,
    endsAtRaw: string | null | undefined,
    client: ClientInfo,
  ) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (b.status !== S.DRAFT && b.status !== S.SCHEDULED) {
      throw new ConflictException(
        b.status === S.ENDED
          ? 'This live blog has ended. Use Resume to run it again.'
          : 'This live blog is already live.',
      );
    }
    const missing = missingToPublish(b);
    if (missing) throw new BadRequestException(missing);
    const now = new Date();
    const endsAt = endsAtRaw === undefined ? b.endsAt : parseDate(endsAtRaw)!;
    const problem = coverageProblem(now, endsAt, now);
    if (problem) throw new BadRequestException(problem);
    // Coverage started when planned if that has passed, else now.
    const startsAt =
      b.startsAt && b.startsAt.getTime() <= now.getTime() ? b.startsAt : now;
    await this.transition(actor, b, client, 'news.live.go_live', {
      status: S.LIVE,
      startsAt,
      endsAt,
      endedAt: null,
      publishedAt: b.publishedAt ?? now,
      lastUpdateAt: b.lastUpdateAt ?? now,
    });
    await this.afterPublicChange(b, true);
    return this.get(actor, id);
  }

  async schedule(
    actor: StaffPrincipal,
    id: string,
    startsAtRaw: string,
    endsAtRaw: string | null | undefined,
    client: ClientInfo,
  ) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (b.status !== S.DRAFT && b.status !== S.SCHEDULED) {
      throw new ConflictException('Only a draft can be scheduled to go live.');
    }
    const missing = missingToPublish(b);
    if (missing) throw new BadRequestException(missing);
    const now = new Date();
    const startsAt = parseDate(startsAtRaw)!;
    if (startsAt.getTime() < now.getTime() + 60_000) {
      throw new BadRequestException('Pick a start at least a minute from now.');
    }
    if (startsAt.getTime() > now.getTime() + 366 * 86_400_000) {
      throw new BadRequestException('Schedule within the next year.');
    }
    const endsAt = endsAtRaw === undefined ? b.endsAt : parseDate(endsAtRaw)!;
    const problem = coverageProblem(startsAt, endsAt, now);
    if (problem) throw new BadRequestException(problem);
    await this.transition(actor, b, client, 'news.live.schedule', {
      status: S.SCHEDULED,
      startsAt,
      endsAt,
    });
    return this.get(actor, id);
  }

  async unschedule(actor: StaffPrincipal, id: string, client: ClientInfo) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (b.status !== S.SCHEDULED) {
      throw new ConflictException('This live blog isn’t scheduled.');
    }
    await this.transition(actor, b, client, 'news.live.unschedule', {
      status: S.DRAFT,
    });
    return this.get(actor, id);
  }

  /** Coverage over: it stays public as a record and takes no more updates. */
  async end(actor: StaffPrincipal, id: string, client: ClientInfo) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (b.status !== S.LIVE) {
      throw new ConflictException('Only a live blog that is running can end.');
    }
    const now = new Date();
    await this.transition(actor, b, client, 'news.live.end', {
      status: S.ENDED,
      endedAt: b.endsAt && b.endsAt.getTime() < now.getTime() ? b.endsAt : now,
    });
    await this.afterPublicChange(b, true);
    return this.get(actor, id);
  }

  /** An ended live blog runs again, until `endsAt` (null: until ended). */
  async resume(
    actor: StaffPrincipal,
    id: string,
    endsAtRaw: string | null | undefined,
    client: ClientInfo,
  ) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (b.status !== S.ENDED) {
      throw new ConflictException('Only an ended live blog can be resumed.');
    }
    const now = new Date();
    const endsAt = endsAtRaw === undefined ? null : parseDate(endsAtRaw)!;
    const problem = coverageProblem(b.startsAt ?? now, endsAt, now);
    if (problem) throw new BadRequestException(problem);
    await this.transition(actor, b, client, 'news.live.resume', {
      status: S.LIVE,
      endsAt,
      endedAt: null,
    });
    await this.afterPublicChange(b, true);
    return this.get(actor, id);
  }

  /** Off the website and the app, back to a draft. */
  async unpublish(actor: StaffPrincipal, id: string, client: ClientInfo) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (!isPublicStatus(b.status)) {
      throw new ConflictException('This live blog isn’t published.');
    }
    await this.transition(actor, b, client, 'news.live.unpublish', {
      status: S.DRAFT,
      isFeatured: false,
    });
    await this.afterPublicChange(b, true);
    return this.get(actor, id);
  }

  async remove(actor: StaffPrincipal, id: string, client: ClientInfo) {
    this.requireManage(actor);
    const b = await this.load(id);
    if (b.status === S.LIVE || b.status === S.SCHEDULED) {
      throw new ConflictException(
        b.status === S.LIVE
          ? 'End or unpublish the live blog before deleting it.'
          : 'Unschedule the live blog before deleting it.',
      );
    }
    const hadStories = await this.hasStories(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.liveBlog.delete({ where: { id } });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.delete',
          entityType: 'LiveBlog',
          entityId: id,
          before: { title: b.title, slug: b.slug, status: b.status },
          ...client,
        },
        tx,
      );
    });
    if (isPublicStatus(b.status)) {
      await this.cache.invalidate('live blog deleted');
      if (hadStories) await this.newsCache.invalidate('live blog deleted');
      void this.cache.announce(b, true);
    }
    return { ok: true };
  }

  /**
   * "Send notification now": a push to app readers with breaking alerts on,
   * about the headline or one update. One an hour per live blog at most
   * (LIVE_PUSH_GAP_MS); readers' own daily news limit applies as well.
   */
  async notifyNow(
    actor: StaffPrincipal,
    id: string,
    updateId: string | undefined,
    client: ClientInfo,
  ) {
    if (!this.can(actor).feature) throw new ForbiddenException(FEATURE_DENIED);
    const b = await this.load(id);
    const now = new Date();
    if (!running(b, now)) {
      throw new BadRequestException(
        'Notifications go out only while the live blog is running.',
      );
    }
    const last = await this.prisma.notificationCampaign.findFirst({
      where: { liveBlogId: id },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    });
    if (last && now.getTime() - last.createdAt.getTime() < LIVE_PUSH_GAP_MS) {
      const at = new Date(last.createdAt.getTime() + LIVE_PUSH_GAP_MS);
      throw new ConflictException(
        `A live blog sends one notification an hour at most. The next can go at ${at.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' })}.`,
      );
    }
    let body = b.title;
    let title = LIVE_START_TITLE;
    if (updateId) {
      const u = await this.prisma.liveBlogUpdate.findFirst({
        where: { id: updateId, liveBlogId: id, publishedAt: { lte: now } },
        select: {
          kind: true,
          title: true,
          contentText: true,
          article: { select: { title: true } },
        },
      });
      if (!u)
        throw new NotFoundException('That update isn’t in this live blog.');
      body =
        u.kind === LiveUpdateKind.STORY
          ? (u.article?.title ?? b.title)
          : updateExcerpt(u) || b.title;
      title = `Live: ${b.title.length > 60 ? `${b.title.slice(0, 59).trimEnd()}…` : b.title}`;
    }
    await this.prisma.$transaction(async (tx) => {
      const c = await tx.notificationCampaign.create({
        data: {
          kind: NotificationCampaignKind.LIVE_BLOG,
          dedupeKey: `live:${id}:${now.getTime()}`,
          liveBlogId: id,
          scheduledAt: now,
          title,
          body,
          audience: { alerts: 'breaking' },
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.notify',
          entityType: 'LiveBlog',
          entityId: id,
          after: { campaignId: c.id, updateId: updateId ?? null },
          meta: {
            title,
            body,
            audience: 'App readers with breaking alerts on',
          },
          ...client,
        },
        tx,
      );
    });
    return this.get(actor, id);
  }

  // ── Updates ─────────────────────────────────────────────────────────

  /** The desk's timeline: every update, newest first (pinned or not). */
  async updates(actor: StaffPrincipal, id: string, before?: string) {
    this.requireDesk(actor);
    await this.load(id);
    const rows = await this.prisma.liveBlogUpdate.findMany({
      where: { liveBlogId: id },
      orderBy: [
        { publishedAt: { sort: 'desc', nulls: 'first' } },
        { createdAt: 'desc' },
        { id: 'desc' },
      ],
      ...(before ? { cursor: { id: before }, skip: 1 } : {}),
      take: DESK_PAGE + 1,
      select: UPDATE_SELECT,
    });
    const page = rows.slice(0, DESK_PAGE);
    const names = await this.staffNames(
      page.flatMap((r) => [r.createdById, r.updatedById]),
    );
    const now = new Date();
    return {
      items: page.map((r) => this.deskUpdate(r, names, now)),
      hasMore: rows.length > DESK_PAGE,
    };
  }

  async createUpdate(
    actor: StaffPrincipal,
    id: string,
    dto: CreateLiveUpdateDto,
    client: ClientInfo,
  ) {
    this.requireUpdate(actor);
    if (dto.notify && !this.can(actor).feature) {
      throw new ForbiddenException(FEATURE_DENIED);
    }
    const b = await this.load(id);
    if (b.status === S.ENDED) {
      throw new ConflictException(
        'This live blog has ended. Resume it to post again.',
      );
    }
    const r = await this.render(dto.content);
    if (dto.isPinned) await this.requirePinRoom(id);
    const now = new Date();
    const u = await this.prisma.$transaction(async (tx) => {
      const row = await tx.liveBlogUpdate.create({
        data: {
          liveBlogId: id,
          kind: LiveUpdateKind.POST,
          title: dto.title?.trim() || null,
          content: r.doc as unknown as Prisma.InputJsonValue,
          contentHtml: r.html,
          contentText: r.text,
          isPinned: dto.isPinned === true,
          publishedAt: now,
          symbols: r.symbols,
          widgetIds: r.widgetIds,
          createdById: actor.staffId,
          updatedById: actor.staffId,
        },
        select: { id: true },
      });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.post',
          entityType: 'LiveBlog',
          entityId: id,
          after: {
            updateId: row.id,
            title: dto.title?.trim() || null,
            isPinned: dto.isPinned === true,
          },
          ...client,
        },
        tx,
      );
      return row;
    });
    await this.refreshStats(id, { lastUpdateAt: now });
    if (isPublicStatus(b.status)) {
      await this.cache.invalidate('live update posted');
      void this.cache.announce(b);
    }
    let notice: string | null = null;
    if (dto.notify) {
      try {
        await this.notifyNow(actor, id, u.id, client);
        notice = 'Posted. The notification goes out within a minute.';
      } catch (err) {
        notice = `Posted, but the notification didn’t go: ${(err as Error).message}`;
      }
    }
    return { update: await this.deskUpdateById(u.id), notice };
  }

  async editUpdate(
    actor: StaffPrincipal,
    id: string,
    updateId: string,
    dto: UpdateLiveUpdateDto,
    client: ClientInfo,
  ) {
    this.requireUpdate(actor);
    const b = await this.load(id);
    const u = await this.loadUpdate(id, updateId);
    const data: Prisma.LiveBlogUpdateUncheckedUpdateInput = {
      updatedById: actor.staffId,
    };
    if (dto.title !== undefined || dto.content !== undefined) {
      if (u.kind === LiveUpdateKind.STORY) {
        throw new BadRequestException(
          'A story added to the live blog is edited in the story itself.',
        );
      }
    }
    if (dto.title !== undefined) data.title = dto.title.trim() || null;
    if (dto.content !== undefined) {
      const r = await this.render(dto.content);
      data.content = r.doc as unknown as Prisma.InputJsonValue;
      data.contentHtml = r.html;
      data.contentText = r.text;
      data.symbols = r.symbols;
      data.widgetIds = r.widgetIds;
    }
    if (dto.isPinned !== undefined && dto.isPinned !== u.isPinned) {
      if (dto.isPinned) await this.requirePinRoom(id);
      data.isPinned = dto.isPinned;
    }
    // Readers see "Edited" from updatedAt: pinning alone isn't an edit.
    if (dto.title === undefined && dto.content === undefined) {
      data.updatedAt = u.updatedAt;
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.liveBlogUpdate.update({ where: { id: updateId }, data });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.edit_update',
          entityType: 'LiveBlog',
          entityId: id,
          before: { updateId, title: u.title, isPinned: u.isPinned },
          after: {
            updateId,
            ...(dto.title !== undefined ? { title: data.title } : {}),
            ...(dto.content !== undefined ? { content: 'changed' } : {}),
            ...(dto.isPinned !== undefined ? { isPinned: dto.isPinned } : {}),
          },
          ...client,
        },
        tx,
      );
    });
    await this.refreshStats(id);
    if (isPublicStatus(b.status)) {
      await this.cache.invalidate('live update edited');
    }
    return { update: await this.deskUpdateById(updateId), notice: null };
  }

  async deleteUpdate(
    actor: StaffPrincipal,
    id: string,
    updateId: string,
    client: ClientInfo,
  ) {
    this.requireUpdate(actor);
    const b = await this.load(id);
    const u = await this.loadUpdate(id, updateId);
    await this.prisma.$transaction(async (tx) => {
      await tx.liveBlogUpdate.delete({ where: { id: updateId } });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action:
            u.kind === LiveUpdateKind.STORY
              ? 'news.live.remove_story'
              : 'news.live.delete_update',
          entityType: 'LiveBlog',
          entityId: id,
          before: {
            updateId,
            title: u.title ?? u.article?.title ?? null,
            excerpt: updateExcerpt(u),
          },
          ...client,
        },
        tx,
      );
    });
    await this.refreshStats(id, { recomputeLast: true });
    if (isPublicStatus(b.status)) {
      await this.cache.invalidate('live update removed');
      if (u.kind === LiveUpdateKind.STORY) {
        await this.newsCache.invalidate('story left a live blog');
      }
    }
    return { ok: true };
  }

  // ── "Add to live blog" on a story ───────────────────────────────────

  /**
   * The live blogs a story can join (running now, on its subject) and the
   * ones it is already in. The story editor shows the choice only when
   * there is one: a gold story sees a running Gold & Silver live blog, and
   * nothing at all when no live blog on gold is running.
   */
  async forArticle(actor: StaffPrincipal, articleId: string) {
    const story = await this.readableStory(actor, articleId);
    const now = new Date();
    const [blogs, links, parentOf] = await Promise.all([
      this.prisma.liveBlog.findMany({
        where: {
          status: S.LIVE,
          OR: [{ endsAt: null }, { endsAt: { gt: now } }],
        },
        orderBy: { lastUpdateAt: { sort: 'desc', nulls: 'last' } },
        select: {
          id: true,
          slug: true,
          title: true,
          status: true,
          endsAt: true,
          categoryId: true,
          topics: true,
          category: { select: { name: true } },
        },
      }),
      this.prisma.liveBlogUpdate.findMany({
        where: { articleId, kind: LiveUpdateKind.STORY },
        select: {
          id: true,
          publishedAt: true,
          createdAt: true,
          liveBlog: {
            select: {
              id: true,
              slug: true,
              title: true,
              status: true,
              endsAt: true,
              category: { select: { name: true } },
            },
          },
        },
      }),
      this.categoryParents(),
    ]);
    const tagIds = story.tags.map((t) => t.tagId);
    const linked = new Map(links.map((l) => [l.liveBlog.id, l]));
    const fitting = blogs.filter((bl) =>
      storyFits(
        { categoryId: bl.categoryId, topics: parseTopics(bl.topics) },
        { categoryId: story.categoryId, tagIds },
        parentOf,
      ),
    );
    const out = new Map<
      string,
      {
        id: string;
        slug: string;
        path: string;
        title: string;
        status: LiveBlogStatus;
        category: string | null;
        isRunning: boolean;
        added: boolean;
        addedAt: Date | null;
        /** Added but waiting for the story to be published. */
        waiting: boolean;
      }
    >();
    for (const bl of [...fitting, ...links.map((l) => l.liveBlog)]) {
      if (out.has(bl.id)) continue;
      const link = linked.get(bl.id);
      out.set(bl.id, {
        id: bl.id,
        slug: bl.slug,
        path: livePath(bl.slug),
        title: bl.title,
        status: bl.status,
        category: bl.category?.name ?? null,
        isRunning: running(bl, now),
        added: !!link,
        addedAt: link ? (link.publishedAt ?? link.createdAt) : null,
        waiting: !!link && !link.publishedAt,
      });
    }
    const closed = CLOSED_STORY.includes(story.status);
    return {
      canAdd: this.can(actor).update && !closed,
      blogs: [...out.values()],
    };
  }

  async addArticle(
    actor: StaffPrincipal,
    articleId: string,
    blogId: string,
    client: ClientInfo,
  ) {
    this.requireUpdate(actor);
    const story = await this.readableStory(actor, articleId);
    if (CLOSED_STORY.includes(story.status)) {
      throw new BadRequestException(
        'Reopen the story before adding it to a live blog.',
      );
    }
    const b = await this.load(blogId);
    const now = new Date();
    if (!running(b, now)) {
      throw new BadRequestException(
        'Stories can be added only while the live blog is running.',
      );
    }
    const fits = storyFits(
      { categoryId: b.categoryId, topics: parseTopics(b.topics) },
      { categoryId: story.categoryId, tagIds: story.tags.map((t) => t.tagId) },
      await this.categoryParents(),
    );
    if (!fits) {
      throw new BadRequestException(
        'This story isn’t on that live blog’s subject (its category or tags).',
      );
    }
    const already = await this.prisma.liveBlogUpdate.count({
      where: { liveBlogId: blogId, articleId },
    });
    if (already) return this.forArticle(actor, articleId);
    const listed = await this.prisma.newsArticle.count({
      where: { id: articleId, ...listedWhere(now) },
    });
    try {
      await this.prisma.$transaction(async (tx) => {
        await tx.liveBlogUpdate.create({
          data: {
            liveBlogId: blogId,
            kind: LiveUpdateKind.STORY,
            articleId,
            // Out already: it joins the timeline now; else when it goes live.
            publishedAt: listed ? now : null,
            createdById: actor.staffId,
            updatedById: actor.staffId,
          },
        });
        await this.audit.record(
          {
            actor: { userId: actor.userId, email: actor.email },
            action: 'news.live.add_story',
            entityType: 'LiveBlog',
            entityId: blogId,
            after: { articleId, title: story.title, waiting: !listed },
            ...client,
          },
          tx,
        );
      });
    } catch (err) {
      if (!(
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      )) {
        throw err;
      }
      // Added by someone else a moment ago: nothing to do.
      return this.forArticle(actor, articleId);
    }
    await this.refreshStats(blogId, listed ? { lastUpdateAt: now } : {});
    if (listed) {
      await this.cache.invalidate('story added to a live blog');
      await this.newsCache.invalidate('story added to a live blog');
      void this.cache.announce(b);
    }
    return this.forArticle(actor, articleId);
  }

  async removeArticle(
    actor: StaffPrincipal,
    articleId: string,
    blogId: string,
    client: ClientInfo,
  ) {
    this.requireUpdate(actor);
    const story = await this.readableStory(actor, articleId);
    const link = await this.prisma.liveBlogUpdate.findFirst({
      where: { liveBlogId: blogId, articleId, kind: LiveUpdateKind.STORY },
      select: {
        id: true,
        publishedAt: true,
        liveBlog: { select: { status: true } },
      },
    });
    if (!link) return this.forArticle(actor, articleId);
    await this.prisma.$transaction(async (tx) => {
      await tx.liveBlogUpdate.delete({ where: { id: link.id } });
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'news.live.remove_story',
          entityType: 'LiveBlog',
          entityId: blogId,
          before: { articleId, title: story.title },
          ...client,
        },
        tx,
      );
    });
    await this.refreshStats(blogId, { recomputeLast: true });
    if (link.publishedAt && isPublicStatus(link.liveBlog.status)) {
      await this.cache.invalidate('story left a live blog');
      await this.newsCache.invalidate('story left a live blog');
    }
    return this.forArticle(actor, articleId);
  }

  // ── Internals ───────────────────────────────────────────────────────

  private can(actor: StaffPrincipal) {
    const manage = has(actor, 'live.manage');
    return {
      manage,
      update: has(actor, 'live.update'),
      feature: manage && has(actor, 'news.feature'),
    };
  }

  private requireDesk(actor: StaffPrincipal) {
    const c = this.can(actor);
    if (!c.manage && !c.update) throw new ForbiddenException(UPDATE_DENIED);
  }

  private requireManage(actor: StaffPrincipal) {
    if (!this.can(actor).manage) throw new ForbiddenException(MANAGE_DENIED);
  }

  private requireUpdate(actor: StaffPrincipal) {
    if (!this.can(actor).update) throw new ForbiddenException(UPDATE_DENIED);
  }

  private async load(id: string): Promise<BlogRow> {
    const b = await this.prisma.liveBlog.findUnique({
      where: { id },
      select: BLOG_SELECT,
    });
    if (!b) throw new NotFoundException('Live blog not found.');
    return b;
  }

  private async loadUpdate(liveBlogId: string, id: string) {
    const u = await this.prisma.liveBlogUpdate.findFirst({
      where: { id, liveBlogId },
      select: UPDATE_SELECT,
    });
    if (!u) throw new NotFoundException('Update not found.');
    return u;
  }

  private async readableStory(actor: StaffPrincipal, articleId: string) {
    const access = await this.articles.loadAccess(articleId);
    if (!capabilities(access, actor).read) {
      throw new NotFoundException('Article not found.');
    }
    const story = await this.prisma.newsArticle.findUnique({
      where: { id: articleId },
      select: {
        id: true,
        title: true,
        status: true,
        categoryId: true,
        tags: { select: { tagId: true } },
      },
    });
    if (!story) throw new NotFoundException('Article not found.');
    return story;
  }

  private async requireCategory(id: string) {
    const ok = await this.prisma.newsCategory.count({ where: { id } });
    if (!ok) throw new BadRequestException('Pick a category from the list.');
  }

  /** Only categories and tags that exist. */
  private async cleanTopics(t: { categoryIds?: string[]; tagIds?: string[] }) {
    const wanted = parseTopics(t);
    const [cats, tags] = await Promise.all([
      wanted.categoryIds.length
        ? this.prisma.newsCategory.findMany({
            where: { id: { in: wanted.categoryIds } },
            select: { id: true },
          })
        : [],
      wanted.tagIds.length
        ? this.prisma.newsTag.findMany({
            where: { id: { in: wanted.tagIds } },
            select: { id: true },
          })
        : [],
    ]);
    const catIds = new Set(cats.map((c) => c.id));
    const tagIds = new Set(tags.map((x) => x.id));
    return {
      categoryIds: wanted.categoryIds.filter((x) => catIds.has(x)),
      tagIds: wanted.tagIds.filter((x) => tagIds.has(x)),
    };
  }

  private async categoryParents(): Promise<Map<string, string | null>> {
    const rows = await this.prisma.newsCategory.findMany({
      select: { id: true, parentId: true },
    });
    return new Map(rows.map((r) => [r.id, r.parentId]));
  }

  private async hasStories(id: string) {
    return !!(await this.prisma.liveBlogUpdate.count({
      where: { liveBlogId: id, kind: LiveUpdateKind.STORY },
    }));
  }

  private async requirePinRoom(id: string) {
    const pinned = await this.prisma.liveBlogUpdate.count({
      where: { liveBlogId: id, isPinned: true },
    });
    if (pinned >= MAX_PINNED) {
      throw new BadRequestException(
        `Up to ${MAX_PINNED} updates can be pinned. Unpin one first.`,
      );
    }
  }

  /** The stories' content pipeline, plus what the quote allowlist needs. */
  private async render(content: Record<string, unknown>) {
    const r = await this.articles.renderContent(content);
    const hasMedia = JSON.stringify(r.doc).includes('"type":"image"');
    if (!r.text.trim() && r.widgets.length === 0 && !hasMedia) {
      throw new BadRequestException('Write the update first.');
    }
    return {
      ...r,
      symbols: [
        ...new Set(r.widgets.flatMap((w) => this.widgets.symbolsOf(w))),
      ],
      widgetIds: [
        ...new Set(r.widgets.flatMap((w) => (w.widgetId ? [w.widgetId] : []))),
      ],
    };
  }

  /** Words in the posts (title and text), as stories count them. */
  private async postWords(id: string): Promise<number> {
    const [row] = await this.prisma.$queryRaw<{ n: bigint | null }[]>`
      SELECT sum(length(regexp_replace(regexp_replace(
               coalesce(title, '') || ' ' || "contentText",
               '\\S+', 'x', 'g'), '\\s+', '', 'g')))::bigint AS n
        FROM live_blog_updates
       WHERE "liveBlogId" = ${id}::uuid AND kind = 'POST'`;
    return Number(row?.n ?? 0);
  }

  /**
   * After the updates changed: the word count, the revision readers' pages
   * watch, and the newest update's time (set to `lastUpdateAt`, or worked
   * out again after a removal).
   */
  private async refreshStats(
    id: string,
    opts: { lastUpdateAt?: Date; recomputeLast?: boolean } = {},
  ) {
    const b = await this.prisma.liveBlog.findUnique({
      where: { id },
      select: { summary: true, keyPoints: true, publishedAt: true },
    });
    if (!b) return;
    const words =
      (await this.postWords(id)) +
      headWords(b.summary, cleanKeyPoints(b.keyPoints));
    let lastUpdateAt: Date | null | undefined = opts.lastUpdateAt;
    if (opts.recomputeLast) {
      const newest = await this.prisma.liveBlogUpdate.findFirst({
        where: { liveBlogId: id, publishedAt: { not: null } },
        orderBy: { publishedAt: 'desc' },
        select: { publishedAt: true },
      });
      lastUpdateAt = newest?.publishedAt ?? b.publishedAt;
    }
    await this.prisma.liveBlog.update({
      where: { id },
      data: {
        wordCount: words,
        revision: { increment: 1 },
        ...(lastUpdateAt !== undefined ? { lastUpdateAt } : {}),
      },
    });
  }

  /** A status change with its audit row; refuses a stale one. */
  private async transition(
    actor: StaffPrincipal,
    b: BlogRow,
    client: ClientInfo,
    action: string,
    data: Prisma.LiveBlogUncheckedUpdateManyInput,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const res = await tx.liveBlog.updateMany({
        where: { id: b.id, status: b.status },
        data: {
          ...data,
          updatedById: actor.staffId,
          revision: { increment: 1 },
        },
      });
      if (res.count === 0) {
        throw new ConflictException(
          'Someone else changed this live blog just now. Reload and try again.',
        );
      }
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action,
          entityType: 'LiveBlog',
          entityId: b.id,
          before: { status: b.status },
          after: jsonSafe({
            status: data.status ?? b.status,
            ...(data.endsAt !== undefined ? { endsAt: data.endsAt } : {}),
            ...(data.startsAt !== undefined ? { startsAt: data.startsAt } : {}),
          }),
          meta: { title: b.title },
          ...client,
        },
        tx,
      );
    });
  }

  /** Going live, ending, coming down: caches, search engines, stories. */
  private async afterPublicChange(b: BlogRow, force: boolean) {
    await this.cache.invalidate('live blog status');
    if (await this.hasStories(b.id)) {
      await this.newsCache.invalidate('live blog status');
    }
    void this.cache.announce(b, force);
  }

  private async staffNames(ids: (string | null)[]) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return new Map<string, string>();
    const rows = await this.prisma.staffProfile.findMany({
      where: { id: { in: wanted } },
      select: { id: true, displayName: true },
    });
    return new Map(rows.map((r) => [r.id, r.displayName]));
  }

  private async deskUpdateById(id: string) {
    const r = await this.prisma.liveBlogUpdate.findUniqueOrThrow({
      where: { id },
      select: UPDATE_SELECT,
    });
    const names = await this.staffNames([r.createdById, r.updatedById]);
    return this.deskUpdate(r, names, new Date());
  }

  private deskUpdate(r: UpdateRow, names: Map<string, string>, now: Date) {
    const a = r.article;
    const storyListed =
      !!a &&
      a.status === NewsStatus.PUBLISHED &&
      !a.retractedAt &&
      !!a.publishedAt &&
      a.publishedAt.getTime() <= now.getTime();
    return {
      id: r.id,
      kind: r.kind,
      title: r.title,
      content: r.kind === LiveUpdateKind.POST ? r.content : null,
      excerpt: updateExcerpt(r, 240),
      isPinned: r.isPinned,
      publishedAt: r.publishedAt,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
      edited: r.updatedAt.getTime() - r.createdAt.getTime() > 60_000,
      createdBy: names.get(r.createdById ?? '') ?? null,
      updatedBy: names.get(r.updatedById ?? '') ?? null,
      story: a
        ? {
            id: a.id,
            slug: a.slug,
            title: a.title,
            status: a.status,
            listed: storyListed,
          }
        : null,
    };
  }
}
