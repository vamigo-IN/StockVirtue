import { Injectable, NotFoundException } from '@nestjs/common';
import {
  LiveBlogStatus,
  LiveUpdateKind,
  MediaAsset,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import {
  APP_DOC_VERSION,
  ArticleBlocksService,
} from '../content/article-blocks.service';
import { MediaService } from '../media/media.service';
import {
  CARD_SELECT,
  listedWhere,
  MIN_INDEXABLE_WORDS,
  PublicImage,
  storyImage,
  toCard,
} from '../public/public-articles';
import { LiveCache } from './live-cache';
import {
  cleanKeyPoints,
  coverageEnd,
  LIVE_PAGE_SIZE,
  PUBLIC_STATUSES,
  publicUpdateWhere,
  updateExcerpt,
} from './live-rules';

const S = LiveBlogStatus;
/// Live blogs in a sitemap answer.
const SITEMAP_LIMIT = 1000;
/// Plain text of an update the website puts in its structured data.
const UPDATE_TEXT_MAX = 1200;

export type LiveFormat = 'web' | 'app';

interface LiveSeo {
  title?: unknown;
  description?: unknown;
  noIndex?: unknown;
}

const text = (v: unknown) =>
  typeof v === 'string' && v.trim() ? v.trim() : null;

const CARD = {
  id: true,
  slug: true,
  title: true,
  summary: true,
  keyPoints: true,
  status: true,
  startsAt: true,
  endsAt: true,
  endedAt: true,
  publishedAt: true,
  lastUpdateAt: true,
  revision: true,
  isFeatured: true,
  category: { select: { slug: true, name: true, isActive: true } },
  featuredImage: true,
  featuredImageAlt: true,
} satisfies Prisma.LiveBlogSelect;

const UPDATE = {
  id: true,
  kind: true,
  title: true,
  content: true,
  contentText: true,
  articleId: true,
  isPinned: true,
  publishedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.LiveBlogUpdateSelect;
type UpdateRow = Prisma.LiveBlogUpdateGetPayload<{ select: typeof UPDATE }>;

/** Running for readers: live and not past its end, whatever the sweep did. */
function isRunning(
  b: { status: LiveBlogStatus; endsAt: Date | null },
  now: Date,
): boolean {
  return (
    b.status === S.LIVE && (!b.endsAt || b.endsAt.getTime() > now.getTime())
  );
}

/**
 * Live blogs for readers: the website, the app and sitemaps. Only LIVE and
 * ENDED blogs exist here, and only the updates publicUpdateWhere allows.
 * Every answer is cached until something in a live blog changes (LiveCache).
 */
@Injectable()
export class PublicLiveService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: LiveCache,
    private readonly media: MediaService,
    private readonly readerBlocks: ArticleBlocksService,
  ) {}

  private readonly image = (a: MediaAsset | null): PublicImage | null =>
    this.media.publicImage(a);

  /**
   * Live blogs, running ones first, then by their newest update. `live`
   * only running ones; `category` one section's (its subsections'
   * included); `featured` the ones staff put in the "Live now" strip.
   */
  list(q: {
    status?: 'live' | 'all';
    category?: string;
    featured?: boolean;
    page?: number;
    limit?: number;
  }) {
    const status = q.status ?? 'all';
    const page = q.page ?? 1;
    const size = Math.min(q.limit ?? 12, 30);
    const key = `list:${status}:${q.category ?? ''}:${q.featured ? 1 : 0}:${page}:${size}`;
    return this.cache.get(key, async () => {
      const now = new Date();
      const and: Prisma.LiveBlogWhereInput[] = [
        status === 'live'
          ? { status: S.LIVE, OR: [{ endsAt: null }, { endsAt: { gt: now } }] }
          : { status: { in: PUBLIC_STATUSES } },
      ];
      if (q.featured) and.push({ isFeatured: true });
      if (q.category) {
        const cat = await this.prisma.newsCategory.findFirst({
          where: { slug: q.category, isActive: true },
          select: {
            id: true,
            children: { where: { isActive: true }, select: { id: true } },
          },
        });
        if (!cat) return { items: [], page, pageSize: size, total: 0 };
        and.push({
          categoryId: { in: [cat.id, ...cat.children.map((c) => c.id)] },
        });
      }
      const where: Prisma.LiveBlogWhereInput = { AND: and };
      const pub = publicUpdateWhere(now);
      const [rows, total] = await Promise.all([
        this.prisma.liveBlog.findMany({
          where,
          orderBy: [
            { status: 'asc' },
            { lastUpdateAt: { sort: 'desc', nulls: 'last' } },
            { id: 'desc' },
          ],
          skip: (page - 1) * size,
          take: size,
          select: {
            ...CARD,
            _count: { select: { updates: { where: pub } } },
            updates: {
              where: { AND: [pub, { kind: LiveUpdateKind.POST }] },
              orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
              take: 1,
              select: { title: true, contentText: true, publishedAt: true },
            },
          },
        }),
        this.prisma.liveBlog.count({ where }),
      ]);
      return {
        items: rows.map((r) => ({
          ...this.card(r, now),
          updateCount: r._count.updates,
          latest: r.updates[0]
            ? {
                text: updateExcerpt(r.updates[0], 140),
                publishedAt: r.updates[0].publishedAt,
              }
            : null,
        })),
        page,
        pageSize: size,
        total,
      };
    });
  }

  /**
   * One live blog: its head (headline, summary, key points, coverage) and
   * its updates, newest first, with the pinned ones apart on the first
   * page. `before` (an update's id) gives the next older page. Web readers
   * get each post as HTML runs and widgets; the app, its document.
   */
  blog(slug: string, format: LiveFormat, before?: string) {
    return this.cache.get(
      `blog:${slug}:${format}:${before ?? ''}`,
      async () => {
        const now = new Date();
        const b = await this.prisma.liveBlog.findFirst({
          where: { slug, status: { in: PUBLIC_STATUSES } },
          select: {
            ...CARD,
            categoryId: true,
            updatedAt: true,
            seo: true,
            wordCount: true,
            category: {
              select: {
                slug: true,
                name: true,
                isActive: true,
                parent: { select: { slug: true, name: true, isActive: true } },
              },
            },
            author: {
              select: {
                slug: true,
                name: true,
                avatarUrl: true,
                isActive: true,
              },
            },
          },
        });
        if (!b) throw new NotFoundException('Live blog not found.');
        const pub = publicUpdateWhere(now);

        let older: Prisma.LiveBlogUpdateWhereInput = {};
        if (before) {
          const ref = await this.prisma.liveBlogUpdate.findFirst({
            where: { id: before, liveBlogId: b.id },
            select: { id: true, publishedAt: true },
          });
          if (!ref?.publishedAt) {
            return {
              ...this.head(b, now),
              pinned: [],
              updates: [],
              hasMore: false,
              nextBefore: null,
              updateCount: null,
            };
          }
          older = {
            OR: [
              { publishedAt: { lt: ref.publishedAt } },
              { publishedAt: ref.publishedAt, id: { lt: ref.id } },
            ],
          };
        }
        const order: Prisma.LiveBlogUpdateOrderByWithRelationInput[] = [
          { publishedAt: 'desc' },
          { id: 'desc' },
        ];
        const [pinnedRows, rows, updateCount] = await Promise.all([
          before
            ? Promise.resolve([] as UpdateRow[])
            : this.prisma.liveBlogUpdate.findMany({
                where: { AND: [{ liveBlogId: b.id, isPinned: true }, pub] },
                orderBy: order,
                select: UPDATE,
              }),
          this.prisma.liveBlogUpdate.findMany({
            where: { AND: [{ liveBlogId: b.id, isPinned: false }, pub, older] },
            orderBy: order,
            take: LIVE_PAGE_SIZE + 1,
            select: UPDATE,
          }),
          before
            ? Promise.resolve(null)
            : this.prisma.liveBlogUpdate.count({
                where: { AND: [{ liveBlogId: b.id }, pub] },
              }),
        ]);
        const page = rows.slice(0, LIVE_PAGE_SIZE);
        const render = await this.renderer(
          [...pinnedRows, ...page],
          { id: b.id, categoryId: b.categoryId, stocks: [] },
          format,
          now,
        );
        const pinned = (await Promise.all(pinnedRows.map(render))).filter(
          (u) => u !== null,
        );
        const updates = (await Promise.all(page.map(render))).filter(
          (u) => u !== null,
        );
        const hasMore = rows.length > LIVE_PAGE_SIZE;
        return {
          ...this.head(b, now),
          updateCount,
          pinned,
          updates,
          hasMore,
          nextBefore: hasMore ? (page[page.length - 1]?.id ?? null) : null,
        };
      },
    );
  }

  /**
   * What an open page or app screen asks every half minute: whether the
   * live blog changed (`revision`), and whether it still runs.
   */
  revision(slug: string) {
    return this.cache.get(`rev:${slug}`, async () => {
      const b = await this.prisma.liveBlog.findFirst({
        where: { slug, status: { in: PUBLIC_STATUSES } },
        select: {
          revision: true,
          status: true,
          endsAt: true,
          lastUpdateAt: true,
        },
      });
      if (!b) throw new NotFoundException('Live blog not found.');
      return {
        revision: b.revision,
        isLive: isRunning(b, new Date()),
        lastUpdateAt: b.lastUpdateAt,
      };
    });
  }

  /**
   * Live blogs search engines are offered: published, not marked noindex,
   * and long enough to index (MIN_INDEXABLE_WORDS, like stories).
   */
  sitemap() {
    return this.cache.get('sitemap', async () => {
      const rows = await this.prisma.liveBlog.findMany({
        where: {
          status: { in: PUBLIC_STATUSES },
          wordCount: { gte: MIN_INDEXABLE_WORDS },
        },
        orderBy: [{ lastUpdateAt: { sort: 'desc', nulls: 'last' } }],
        take: SITEMAP_LIMIT,
        select: {
          slug: true,
          title: true,
          status: true,
          endsAt: true,
          publishedAt: true,
          lastUpdateAt: true,
          updatedAt: true,
          seo: true,
          featuredImage: true,
          featuredImageAlt: true,
        },
      });
      const now = new Date();
      return {
        blogs: rows
          .filter((r) => (r.seo as LiveSeo | null)?.noIndex !== true)
          .map((r) => {
            const img = storyImage(this.image, r);
            return {
              slug: r.slug,
              title: r.title,
              isLive: isRunning(r, now),
              publishedAt: r.publishedAt,
              lastUpdateAt: r.lastUpdateAt ?? r.publishedAt,
              updatedAt: r.updatedAt,
              image: img ? { url: img.url, alt: img.alt } : null,
            };
          }),
      };
    });
  }

  // ── Internals ───────────────────────────────────────────────────────

  private card(
    r: Prisma.LiveBlogGetPayload<{ select: typeof CARD }>,
    now: Date,
  ) {
    const live = isRunning(r, now);
    return {
      id: r.id,
      slug: r.slug,
      title: r.title,
      summary: r.summary,
      keyPoints: cleanKeyPoints(r.keyPoints),
      status: live ? S.LIVE : S.ENDED,
      isLive: live,
      isFeatured: r.isFeatured,
      startsAt: r.startsAt ?? r.publishedAt,
      // When it ends (planned) while running; when it ended once over.
      endsAt: live ? r.endsAt : (coverageEnd(r) ?? r.lastUpdateAt),
      publishedAt: r.publishedAt,
      lastUpdateAt: r.lastUpdateAt ?? r.publishedAt,
      revision: r.revision,
      category:
        r.category?.isActive === true
          ? { slug: r.category.slug, name: r.category.name }
          : null,
      image: storyImage(this.image, r),
    };
  }

  private head(
    b: Prisma.LiveBlogGetPayload<{ select: typeof CARD }> & {
      updatedAt: Date;
      seo: Prisma.JsonValue;
      wordCount: number;
      category: {
        slug: string;
        name: string;
        isActive: boolean;
        parent: { slug: string; name: string; isActive: boolean } | null;
      } | null;
      author: {
        slug: string;
        name: string;
        avatarUrl: string | null;
        isActive: boolean;
      } | null;
    },
    now: Date,
  ) {
    const seo = (b.seo ?? {}) as LiveSeo;
    const card = this.card(b, now);
    return {
      ...card,
      category: b.category?.isActive
        ? {
            slug: b.category.slug,
            name: b.category.name,
            parent: b.category.parent?.isActive
              ? { slug: b.category.parent.slug, name: b.category.parent.name }
              : null,
          }
        : null,
      author: b.author?.isActive
        ? {
            slug: b.author.slug,
            name: b.author.name,
            avatarUrl:
              b.author.avatarUrl && /^https:\/\//i.test(b.author.avatarUrl)
                ? b.author.avatarUrl
                : null,
          }
        : null,
      updatedAt: b.updatedAt,
      seo: {
        title: text(seo.title),
        description: text(seo.description),
        // Thin pages stay out of search engines and ads, as stories do.
        noIndex: seo.noIndex === true || b.wordCount < MIN_INDEXABLE_WORDS,
      },
    };
  }

  /** Draws updates for readers; a story update whose story is gone is null. */
  private async renderer(
    rows: UpdateRow[],
    ref: { id: string; categoryId: string | null; stocks: [] },
    format: LiveFormat,
    now: Date,
  ) {
    const storyIds = rows.flatMap((u) =>
      u.kind === LiveUpdateKind.STORY && u.articleId ? [u.articleId] : [],
    );
    const stories = storyIds.length
      ? await this.prisma.newsArticle.findMany({
          where: { AND: [listedWhere(now), { id: { in: storyIds } }] },
          select: CARD_SELECT,
        })
      : [];
    const cards = new Map(
      stories.map((s) => [s.id, toCard(s, this.image, now)]),
    );
    return async (u: UpdateRow) => {
      const base = {
        id: u.id,
        kind: u.kind,
        title: u.title,
        isPinned: u.isPinned,
        publishedAt: u.publishedAt,
        // Shown as "Updated" only for a real later edit.
        editedAt:
          u.kind === LiveUpdateKind.POST &&
          u.updatedAt.getTime() - u.createdAt.getTime() > 60_000
            ? u.updatedAt
            : null,
      };
      if (u.kind === LiveUpdateKind.STORY) {
        const story = u.articleId ? cards.get(u.articleId) : undefined;
        return story ? { ...base, story } : null;
      }
      if (format === 'app') {
        const doc = await this.readerBlocks.appDoc(u.content, ref);
        return { ...base, doc, docVersion: APP_DOC_VERSION };
      }
      const blocks = await this.readerBlocks.blocks(u.content, ref, 'public');
      return {
        ...base,
        blocks,
        text: u.contentText
          .replace(/\s+/g, ' ')
          .trim()
          .slice(0, UPDATE_TEXT_MAX),
      };
    };
  }
}
