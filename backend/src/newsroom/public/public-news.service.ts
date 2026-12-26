import { createHash, randomBytes } from 'node:crypto';
import { HttpException, Injectable, NotFoundException } from '@nestjs/common';
import { MediaAsset, Prisma } from '@prisma/client';
import { commoditySpec } from '../../common/contract-specs';
import { enforceRateLimit } from '../../common/rate-limit';
import { CompanyDirectoryService } from '../../market/company-directory.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { ClientInfo } from '../../staff/staff-request';
import { breakingWhere } from '../breaking';
import {
  APP_DOC_VERSION,
  ArticleBlocksService,
} from '../content/article-blocks.service';
import { DEFAULT_LIMITS, HomeSectionType } from '../homepage/homepage.dto';
import { HomepageService } from '../homepage/homepage.service';
import type { HubSlug } from '../homepage/hubs';
import { NewsHubsService } from '../homepage/hubs.service';
import { MediaService } from '../media/media.service';
import { NewsCache } from './news-cache';
import {
  CARD_SELECT,
  DETAIL_SELECT,
  DetailRow,
  LISTED_SQL,
  PublicCard,
  PublicImage,
  inOrder,
  istDay,
  listedWhere,
  longEnoughToIndex,
  MIN_INDEXABLE_WORDS,
  publicSocials,
  publicWhere,
  storyImage,
  toCard,
} from './public-articles';

const PAGE_SIZE = 12;
const MAX_PAGE_SIZE = 50;
/// "Trending" = most read today and yesterday (IST).
const TRENDING_DAYS = 2;
/// Most-read stories considered when ranking a trending list.
const TRENDING_POOL = 200;
const SITEMAP_LIMIT = 5000;
/// Views counted per reader per minute, at most.
const VIEWS_PER_MINUTE = 120;
const SEARCHES_PER_MINUTE = 60;

/// Automated clients aren't readers.
const BOT_UA =
  /bot|crawl|spider|slurp|preview|facebookexternalhit|headless|lighthouse|pingdom|uptime|curl|wget|python-requests|go-http-client|node-fetch|axios|scrapy/i;

export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export { istDay };

function pageSize(limit?: number) {
  return Math.min(Math.max(limit ?? PAGE_SIZE, 1), MAX_PAGE_SIZE);
}

function pageOf<T>(
  items: T[],
  page: number,
  size: number,
  total: number,
): Page<T> {
  return {
    items,
    page,
    pageSize: size,
    total,
    totalPages: Math.max(1, Math.ceil(total / size)),
  };
}

function httpsOnly(url: string | null): string | null {
  return url && /^https:\/\/[^\s"'<>]+$/i.test(url) ? url : null;
}

function text(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v.trim() : null;
}

/**
 * The public reading of `sourceAttribution`: who is credited, and any note.
 * Links to the sources stay in the newsroom (duplicate checks, the editor);
 * readers get names only.
 */
export function publicSources(raw: Prisma.JsonValue) {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((s) => {
    if (!s || typeof s !== 'object' || Array.isArray(s)) return [];
    const name = text((s as Record<string, unknown>).name);
    if (!name) return [];
    return [{ name, note: text((s as Record<string, unknown>).note) }];
  });
}

/**
 * The main news: stories in no category, or in one that isn't kept separate
 * (Official updates has its own homepage section and page instead).
 */
const MAIN_NEWS: Prisma.NewsArticleWhereInput = {
  OR: [{ categoryId: null }, { category: { keepSeparate: false } }],
};

/**
 * The news categories an MCX commodity's screen shows, by commodity group:
 * the group's own category first, then exchange news (MCX). Commodities in
 * no group (base metals, farm goods) show Commodity Market, which takes in
 * its subcategories, as does every group whose own category isn't active.
 */
const COMMODITY_TOPICS: { test: RegExp; slugs: string[] }[] = [
  { test: /^(GOLD|SILVER)/, slugs: ['gold-and-silver', 'mcx'] },
  {
    test: /^(CRUDE|NATURALGAS|NATGAS|ELEC)/,
    slugs: ['crude-oil-and-energy', 'mcx'],
  },
];
const COMMODITY_PARENT = 'commodity-market';

/**
 * The MCX commodity a symbol names, or null. The app asks for a commodity's
 * stories by its name ("GOLD") or by a contract ("GOLDM05FEB27FUT"); no
 * story is tagged with either.
 */
export function mcxUnderlying(symbol: string): string | null {
  const name = /^[A-Z]+/.exec(symbol.toUpperCase())?.[0] ?? '';
  return commoditySpec('MCX', name) ? name : null;
}

/// Who a story is shaped for: the website (HTML blocks) or the app's native reader.
export type ArticleFormat = 'web' | 'app';

/**
 * Related-story cards built into the stored HTML when it was saved. They are
 * dropped from the fallback copy, because the story they name may not be out
 * (or may have been taken down) — readers only see related stories that are
 * listed now.
 */
export function withoutRelatedCards(html: string): string {
  return html.replace(/<aside class="sv-related">[\s\S]*?<\/aside>/g, '');
}

interface ArticleSeo {
  title?: unknown;
  description?: unknown;
  canonicalUrl?: unknown;
  noIndex?: unknown;
  noFollow?: unknown;
  ogImageId?: unknown;
}

/**
 * What readers get: the website, the app and feeds. Every query starts from
 * publicWhere/listedWhere (public-articles.ts), and every response is cached
 * in Redis until something public changes (NewsCache).
 */
@Injectable()
export class PublicNewsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly cache: NewsCache,
    private readonly media: MediaService,
    private readonly homepage: HomepageService,
    private readonly directory: CompanyDirectoryService,
    private readonly readerBlocks: ArticleBlocksService,
    private readonly hubs: NewsHubsService,
  ) {}

  private readonly image = (a: MediaAsset | null): PublicImage | null =>
    this.media.publicImage(a);

  // ── Listings ────────────────────────────────────────────────────────

  list(q: {
    page?: number;
    limit?: number;
    category?: string;
    tag?: string;
    author?: string;
    sort?: 'latest' | 'trending';
    hub?: HubSlug;
  }) {
    const page = q.page ?? 1;
    const size = pageSize(q.limit);
    const sort = q.sort ?? 'latest';
    const key = `list:${q.category ?? ''}:${q.tag ?? ''}:${q.author ?? ''}:${sort}:${page}:${size}${q.hub ? `:hub=${q.hub}` : ''}`;
    return this.cache.get(key, async () => {
      const and: Prisma.NewsArticleWhereInput[] = [listedWhere()];
      // The plain latest list is the main news; a filter shows all it matches.
      if (sort === 'latest' && !q.category && !q.tag && !q.author && !q.hub) {
        and.push(MAIN_NEWS);
      }
      const context: Record<string, unknown> = {};
      if (q.hub) {
        // A section page: the stories of the categories staff picked for it
        // (with their subcategories). None to show is an empty page, not a 404.
        const h = await this.hubs.resolve(q.hub);
        context.hub = {
          slug: q.hub,
          configured: h.configured,
          categories: h.categories.map((c) => ({ slug: c.slug, name: c.name })),
        };
        if (h.categories.length === 1) {
          const c = h.categories[0];
          context.category = {
            slug: c.slug,
            name: c.name,
            description: c.description,
            parent: null,
            children: c.children,
          };
        }
        if (!h.ids.length) {
          return { ...pageOf([] as PublicCard[], page, size, 0), ...context };
        }
        and.push({ categoryId: { in: h.ids } });
      }
      if (q.category) {
        const c = await this.categoryContext(q.category);
        and.push({ categoryId: { in: c.ids } });
        context.category = c.view;
      }
      if (q.tag) {
        const tag = await this.prisma.newsTag.findUnique({
          where: { slug: q.tag },
          select: { id: true, slug: true, name: true },
        });
        if (!tag) throw new NotFoundException('Tag not found.');
        and.push({ tags: { some: { tagId: tag.id } } });
        context.tag = { slug: tag.slug, name: tag.name };
      }
      if (q.author) {
        const author = await this.prisma.newsAuthor.findFirst({
          where: { slug: q.author, isActive: true },
        });
        if (!author) throw new NotFoundException('Author not found.');
        and.push({ authorId: author.id });
        context.author = {
          slug: author.slug,
          name: author.name,
          bio: author.bio,
          avatarUrl: httpsOnly(author.avatarUrl),
          socials: publicSocials(author.socials),
        };
      }

      if (sort === 'trending') {
        const views = await this.trendingViews();
        const rows = await this.prisma.newsArticle.findMany({
          where: { AND: [...and, { id: { in: [...views.keys()] } }] },
          select: CARD_SELECT,
        });
        rows.sort(
          (a, b) =>
            (views.get(b.id) ?? 0) - (views.get(a.id) ?? 0) ||
            b.publishedAt!.getTime() - a.publishedAt!.getTime(),
        );
        const slice = rows.slice((page - 1) * size, page * size);
        return {
          ...pageOf(
            slice.map((r) => toCard(r, this.image)),
            page,
            size,
            rows.length,
          ),
          ...context,
        };
      }

      const where = { AND: and };
      const [total, rows] = await Promise.all([
        this.prisma.newsArticle.count({ where }),
        this.prisma.newsArticle.findMany({
          where,
          orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * size,
          take: size,
          select: CARD_SELECT,
        }),
      ]);
      return {
        ...pageOf(
          rows.map((r) => toCard(r, this.image)),
          page,
          size,
          total,
        ),
        ...context,
      };
    });
  }

  featured(limit = 5) {
    return this.cache.get(`featured:${limit}`, () =>
      this.cards({ isFeatured: true }, limit),
    );
  }

  breaking(limit = 3) {
    return this.cache.get(`breaking:${limit}`, () => this.breakingCards(limit));
  }

  trending(limit = 5) {
    return this.cache.get(`trending:${limit}`, () => this.trendingCards(limit));
  }

  /**
   * Active categories as a tree (one level of children). `keepSeparate`
   * marks a section whose stories the plain latest list leaves out (Official
   * updates), so the app can give it its own way in, as the website's front
   * does.
   */
  categories() {
    return this.cache.get('categories', () =>
      this.prisma.newsCategory.findMany({
        where: { isActive: true, parentId: null },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
        select: {
          slug: true,
          name: true,
          description: true,
          keepSeparate: true,
          children: {
            where: { isActive: true },
            orderBy: [{ position: 'asc' }, { name: 'asc' }],
            select: { slug: true, name: true, description: true },
          },
        },
      }),
    );
  }

  /** Full-text search over headline, standfirst, summary and body. */
  search(raw: string | undefined, page = 1, limit?: number) {
    const q = (raw ?? '').trim().replace(/\s+/g, ' ').slice(0, 120);
    const size = pageSize(limit);
    if (q.length < 2) {
      return Promise.resolve({ query: q, ...pageOf([], 1, size, 0) });
    }
    const digest = createHash('sha1').update(q.toLowerCase()).digest('hex');
    return this.cache.get(`search:${digest}:${page}:${size}`, async () => {
      const match = Prisma.sql`a."searchVector" @@ websearch_to_tsquery('english', ${q}) AND ${LISTED_SQL}`;
      const [{ n }] = await this.prisma.$queryRaw<{ n: bigint }[]>`
        SELECT count(*)::bigint AS n FROM news_articles a WHERE ${match}`;
      const total = Number(n);
      const hits = total
        ? await this.prisma.$queryRaw<{ id: string }[]>`
            SELECT a.id FROM news_articles a WHERE ${match}
             ORDER BY ts_rank(a."searchVector", websearch_to_tsquery('english', ${q})) DESC,
                      a."publishedAt" DESC
             LIMIT ${size} OFFSET ${(page - 1) * size}`
        : [];
      const ids = hits.map((h) => h.id);
      const rows = ids.length
        ? await this.prisma.newsArticle.findMany({
            where: { AND: [listedWhere(), { id: { in: ids } }] },
            select: CARD_SELECT,
          })
        : [];
      return {
        query: q,
        ...pageOf(
          inOrder(ids, rows).map((r) => toCard(r, this.image)),
          page,
          size,
          total,
        ),
      };
    });
  }

  /**
   * Stories tagged with a listed company. A symbol with no stories is an
   * empty page, not a 404: `stock.name` (null when the directory doesn't
   * know the symbol) is what tells the website there's no page to show,
   * and the app, which asks for the stories of every symbol it opens
   * (indices and contracts too), simply falls back to headlines. As an
   * answer it's also cached like any other, where the 404 never was.
   *
   * An MCX commodity ("GOLD", or a contract on it) gets its categories'
   * stories instead (commodityStories), so its screen in the app, any
   * version, shows Gold & Silver or MCX news.
   */
  stock(symbolRaw: string, exchange: 'NSE' | 'BSE', page = 1, limit?: number) {
    const symbol = symbolRaw.trim().toUpperCase();
    const size = pageSize(limit);
    return this.cache.get(
      `stock:${exchange}:${symbol}:${page}:${size}`,
      async () => {
        const where = {
          AND: [listedWhere(), { stocks: { some: { exchange, symbol } } }],
        };
        const [total, rows] = await Promise.all([
          this.prisma.newsArticle.count({ where }),
          this.prisma.newsArticle.findMany({
            where,
            orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
            skip: (page - 1) * size,
            take: size,
            select: CARD_SELECT,
          }),
        ]);
        const name = this.directory.nameFor(symbol);
        if (total === 0 && name === null) {
          const commodity = await this.commodityStories(
            symbol,
            exchange,
            page,
            size,
          );
          if (commodity) return commodity;
        }
        return {
          stock: { symbol, exchange, name },
          ...pageOf(
            rows.map((r) => toCard(r, this.image)),
            page,
            size,
            total,
          ),
        };
      },
    );
  }

  /**
   * An MCX commodity's stories, from the categories that cover it
   * (COMMODITY_TOPICS), newest first; null for any other symbol, or when
   * none of those categories is active. `topic` names them for the app and
   * tells the website this is no stock page (its category pages list these
   * stories already).
   */
  private async commodityStories(
    symbol: string,
    exchange: 'NSE' | 'BSE',
    page: number,
    size: number,
  ) {
    const underlying = mcxUnderlying(symbol);
    if (!underlying) return null;
    const slugs = COMMODITY_TOPICS.find((t) => t.test.test(underlying))
      ?.slugs ?? [COMMODITY_PARENT];
    let categories = await this.activeCategories(slugs);
    if (
      slugs[0] !== COMMODITY_PARENT &&
      !categories.some((c) => c.slug === slugs[0])
    ) {
      categories = await this.activeCategories([COMMODITY_PARENT]);
    }
    if (categories.length === 0) return null;
    const where = {
      AND: [
        listedWhere(),
        { categoryId: { in: categories.flatMap((c) => c.ids) } },
      ],
    };
    const [total, rows] = await Promise.all([
      this.prisma.newsArticle.count({ where }),
      this.prisma.newsArticle.findMany({
        where,
        orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * size,
        take: size,
        select: CARD_SELECT,
      }),
    ]);
    return {
      stock: { symbol, exchange, name: null },
      topic: {
        kind: 'commodity' as const,
        label: commoditySpec('MCX', underlying)?.label ?? underlying,
        categories: categories.map((c) => ({ slug: c.slug, name: c.name })),
      },
      ...pageOf(
        rows.map((r) => toCard(r, this.image)),
        page,
        size,
        total,
      ),
    };
  }

  /** Active categories by slug, in that order, each with its active subcategories' ids. */
  private async activeCategories(slugs: string[]) {
    const rows = await this.prisma.newsCategory.findMany({
      where: { slug: { in: slugs }, isActive: true },
      select: {
        id: true,
        slug: true,
        name: true,
        children: { where: { isActive: true }, select: { id: true } },
      },
    });
    return slugs.flatMap((slug) => {
      const c = rows.find((r) => r.slug === slug);
      return c
        ? [{ slug, name: c.name, ids: [c.id, ...c.children.map((x) => x.id)] }]
        : [];
    });
  }

  /**
   * One story, by its address. Retracted stories stay readable (noindex).
   * The website gets the body as HTML blocks; the app gets the document
   * itself for its native reader.
   */
  article(slug: string, format: ArticleFormat = 'web') {
    const key = format === 'app' ? `article:${slug}:app` : `article:${slug}`;
    return this.cache.get(key, async () => {
      const a = await this.prisma.newsArticle.findFirst({
        where: { AND: [publicWhere(), { slug }] },
        select: DETAIL_SELECT,
      });
      if (!a) throw new NotFoundException('Article not found.');
      return this.detailView(a, format);
    });
  }

  /**
   * The /news homepage: the configured sections, filled in order, with no
   * story twice. Each section takes only stories that no section above it
   * shows (the breaking banner and Most read included), so a story appears
   * once, in the highest section that wants it; a section with nothing new
   * to show is left out. Each section asks for enough stories to fill its
   * places after the ones already shown are set aside.
   */
  home() {
    return this.cache.get('home', async () => {
      const { config } = await this.homepage.current();
      const shown = new Set<string>();
      /** Stories no section above shows, each once, in their order. */
      const fresh = (cards: PublicCard[]) =>
        cards.filter((c, i) => {
          if (shown.has(c.id)) return false;
          return cards.findIndex((x) => x.id === c.id) === i;
        });
      const sections: {
        id: string;
        type: HomeSectionType;
        title: string;
        category?: { slug: string; name: string };
        items: PublicCard[];
      }[] = [];
      for (const s of config.sections) {
        if (!s.enabled) continue;
        const limit = s.limit ?? DEFAULT_LIMITS[s.type];
        let items: PublicCard[] = [];
        let category: { slug: string; name: string } | undefined;
        switch (s.type) {
          case 'app_promo':
            sections.push({ id: s.id, type: s.type, title: s.title, items });
            continue;
          case 'breaking':
            items = fresh(await this.breakingCards(limit + shown.size)).slice(
              0,
              limit,
            );
            break;
          case 'trending':
            items = fresh(await this.trendingCards(limit + shown.size)).slice(
              0,
              limit,
            );
            break;
          case 'featured':
            // Featured stories first, topped up with the latest main news.
            items = fresh([
              ...(await this.cards({ isFeatured: true }, limit)),
              ...(await this.cards(MAIN_NEWS, limit + shown.size + limit)),
            ]).slice(0, limit);
            break;
          case 'latest':
            items = fresh(
              await this.cards(MAIN_NEWS, limit + shown.size),
            ).slice(0, limit);
            break;
          case 'category': {
            const cat = await this.prisma.newsCategory.findFirst({
              where: { slug: s.categorySlug, isActive: true },
              select: {
                id: true,
                slug: true,
                name: true,
                children: { where: { isActive: true }, select: { id: true } },
              },
            });
            if (!cat) continue;
            category = { slug: cat.slug, name: cat.name };
            // The section's newest stories that aren't on the page yet: on a
            // quiet news day it shows older ones, or fewer, never a repeat.
            items = fresh(
              await this.cards(
                {
                  categoryId: {
                    in: [cat.id, ...cat.children.map((c) => c.id)],
                  },
                },
                limit + shown.size,
              ),
            ).slice(0, limit);
            break;
          }
        }
        if (!items.length) continue;
        for (const c of items) shown.add(c.id);
        sections.push({
          id: s.id,
          type: s.type,
          title: s.title,
          ...(category ? { category } : {}),
          items,
        });
      }
      return { sections };
    });
  }

  /**
   * Everything a sitemap lists. Stories marked noindex, canonical elsewhere
   * or too short to index (MIN_INDEXABLE_WORDS) are left out. Sections,
   * tags and authors carry `stories`, how many listed stories their page
   * shows, so the website can leave out pages too thin to index.
   */
  sitemap() {
    return this.cache.get('sitemap', async () => {
      const listed = listedWhere();
      const [articles, categories, perCategory, tags, authors] =
        await Promise.all([
          this.prisma.newsArticle.findMany({
            where: {
              AND: [listed, { wordCount: { gte: MIN_INDEXABLE_WORDS } }],
            },
            orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
            take: SITEMAP_LIMIT,
            select: {
              slug: true,
              title: true,
              publishedAt: true,
              updatedAt: true,
              seo: true,
              featuredImage: true,
              featuredImageAlt: true,
            },
          }),
          this.prisma.newsCategory.findMany({
            where: { isActive: true },
            select: {
              id: true,
              slug: true,
              updatedAt: true,
              children: { where: { isActive: true }, select: { id: true } },
            },
          }),
          this.prisma.newsArticle.groupBy({
            by: ['categoryId'],
            where: listed,
            _count: { _all: true },
          }),
          this.prisma.newsTag.findMany({
            where: { articles: { some: { article: listed } } },
            select: {
              slug: true,
              _count: { select: { articles: { where: { article: listed } } } },
            },
            take: SITEMAP_LIMIT,
          }),
          this.prisma.newsAuthor.findMany({
            where: { isActive: true, articles: { some: listed } },
            select: {
              slug: true,
              updatedAt: true,
              _count: { select: { articles: { where: listed } } },
            },
          }),
        ]);
      // A section page lists its own stories and its subsections'.
      const inCategory = new Map(
        perCategory.map((g) => [g.categoryId, g._count._all]),
      );
      return {
        articles: articles
          .filter((a) => {
            const seo = (a.seo ?? {}) as ArticleSeo;
            const canonical = text(seo.canonicalUrl);
            return (
              seo.noIndex !== true &&
              (!canonical || canonical.endsWith(`/news/${a.slug}`))
            );
          })
          .map((a) => {
            const img = storyImage(this.image, a);
            return {
              slug: a.slug,
              title: a.title,
              publishedAt: a.publishedAt,
              updatedAt: a.updatedAt,
              image: img ? { url: img.url, alt: img.alt } : null,
            };
          }),
        categories: categories
          .map((c) => ({
            slug: c.slug,
            updatedAt: c.updatedAt,
            stories: [c.id, ...c.children.map((x) => x.id)].reduce(
              (n, id) => n + (inCategory.get(id) ?? 0),
              0,
            ),
          }))
          .filter((c) => c.stories > 0),
        tags: tags.map((t) => ({ slug: t.slug, stories: t._count.articles })),
        authors: authors.map((a) => ({
          slug: a.slug,
          updatedAt: a.updatedAt,
          stories: a._count.articles,
        })),
      };
    });
  }

  // ── Engagement ──────────────────────────────────────────────────────

  /**
   * Counts a page view once per reader, story and day. The reader is a
   * salted hash of IP and browser — or, for the signed-in app, of the
   * account, since many phones share one address and one user agent — that
   * lives in Redis for a day and a half; nothing about the reader is stored
   * in the database.
   */
  async recordView(id: string, client: ClientInfo, appUserId?: string | null) {
    const ip = client.ip ?? 'unknown';
    const ua = client.userAgent ?? '';
    const who = appUserId ? `u:${appUserId}` : `${ip}|${ua}`;
    try {
      await enforceRateLimit(
        this.redis.client,
        appUserId ? `rl:news:view:u:${appUserId}` : `rl:news:view:${ip}`,
        VIEWS_PER_MINUTE,
        60,
        'Too many requests. Try again in a minute.',
      );
    } catch (err) {
      if (err instanceof HttpException) throw err;
      return { counted: false };
    }
    const live = await this.prisma.newsArticle.findFirst({
      where: { AND: [publicWhere(), { id }] },
      select: { id: true },
    });
    if (!live) throw new NotFoundException('Article not found.');
    if (!ua || BOT_UA.test(ua)) return { counted: false };
    const day = istDay();
    try {
      const salt = await this.daySalt(day);
      const reader = createHash('sha256')
        .update(`${salt}|${who}|${id}`)
        .digest('hex');
      const first = await this.redis.client.set(
        `news:view:${day}:${reader}`,
        '1',
        'EX',
        36 * 3600,
        'NX',
      );
      if (first !== 'OK') return { counted: false };
    } catch {
      return { counted: false };
    }
    await this.prisma.$executeRaw`
      INSERT INTO news_daily_stats ("articleId", day, views)
      VALUES (${id}::uuid, ${day}::date, 1)
      ON CONFLICT ("articleId", day)
      DO UPDATE SET views = news_daily_stats.views + 1`;
    return { counted: true };
  }

  /** Per-reader search limit (per IP, or per app account), so the full-text query can't be hammered. */
  async limitSearch(client: ClientInfo, appUserId?: string | null) {
    try {
      await enforceRateLimit(
        this.redis.client,
        appUserId
          ? `rl:news:search:u:${appUserId}`
          : `rl:news:search:${client.ip ?? 'unknown'}`,
        SEARCHES_PER_MINUTE,
        60,
        'Too many searches. Try again in a minute.',
      );
    } catch (err) {
      if (err instanceof HttpException) throw err;
    }
  }

  // ── Internals ───────────────────────────────────────────────────────

  /** Newest listed stories matching `where`. */
  private async cards(where: Prisma.NewsArticleWhereInput, take: number) {
    const rows = await this.prisma.newsArticle.findMany({
      where: { AND: [listedWhere(), where] },
      orderBy: [{ publishedAt: 'desc' }, { id: 'desc' }],
      take,
      select: CARD_SELECT,
    });
    return rows.map((r) => toCard(r, this.image));
  }

  /** Inside their 24 hours (newsroom/breaking.ts), most recently marked first. */
  private async breakingCards(limit: number) {
    const rows = await this.prisma.newsArticle.findMany({
      where: { AND: [listedWhere(), breakingWhere()] },
      orderBy: [
        { breakingAt: { sort: 'desc', nulls: 'last' } },
        { publishedAt: 'desc' },
        { id: 'desc' },
      ],
      take: limit,
      select: CARD_SELECT,
    });
    return rows.map((r) => toCard(r, this.image));
  }

  private async trendingCards(limit: number) {
    const views = await this.trendingViews();
    if (!views.size) return [];
    const rows = await this.prisma.newsArticle.findMany({
      where: { AND: [listedWhere(), { id: { in: [...views.keys()] } }] },
      select: CARD_SELECT,
    });
    return rows
      .sort(
        (a, b) =>
          (views.get(b.id) ?? 0) - (views.get(a.id) ?? 0) ||
          b.publishedAt!.getTime() - a.publishedAt!.getTime(),
      )
      .slice(0, limit)
      .map((r) => toCard(r, this.image));
  }

  /** Views per story over the trending window, most read first. */
  private async trendingViews(): Promise<Map<string, number>> {
    const since = istDay(new Date(), -(TRENDING_DAYS - 1));
    const rows = await this.prisma.$queryRaw<{ id: string; views: bigint }[]>`
      SELECT "articleId" AS id, SUM(views)::bigint AS views
        FROM news_daily_stats
       WHERE day >= ${since}::date
       GROUP BY "articleId"
       ORDER BY views DESC
       LIMIT ${TRENDING_POOL}`;
    return new Map(rows.map((r) => [r.id, Number(r.views)]));
  }

  private async categoryContext(slug: string) {
    const c = await this.prisma.newsCategory.findFirst({
      where: { slug, isActive: true },
      select: {
        id: true,
        slug: true,
        name: true,
        description: true,
        parent: { select: { slug: true, name: true, isActive: true } },
        children: {
          where: { isActive: true },
          orderBy: [{ position: 'asc' }, { name: 'asc' }],
          select: { id: true, slug: true, name: true },
        },
      },
    });
    if (!c) throw new NotFoundException('Category not found.');
    return {
      ids: [c.id, ...c.children.map((x) => x.id)],
      view: {
        slug: c.slug,
        name: c.name,
        description: c.description,
        parent: c.parent?.isActive
          ? { slug: c.parent.slug, name: c.parent.name }
          : null,
        children: c.children.map((x) => ({ slug: x.slug, name: x.name })),
      },
    };
  }

  /** A random value per day: reader hashes can't be linked across days or reversed. */
  private async daySalt(day: string): Promise<string> {
    const key = `news:viewsalt:${day}`;
    await this.redis.client.set(
      key,
      randomBytes(16).toString('hex'),
      'EX',
      2 * 86_400,
      'NX',
    );
    return (await this.redis.client.get(key)) ?? day;
  }

  private async detailView(a: DetailRow, format: ArticleFormat) {
    const seo = (a.seo ?? {}) as ArticleSeo;
    const relatedIds = a.related.map((r) => r.relatedId);
    const ogImageId = text(seo.ogImageId);
    const [relatedRows, ogAsset, body] = await Promise.all([
      relatedIds.length
        ? this.prisma.newsArticle.findMany({
            where: { AND: [listedWhere(), { id: { in: relatedIds } }] },
            select: CARD_SELECT,
          })
        : Promise.resolve([]),
      ogImageId
        ? this.prisma.mediaAsset.findUnique({ where: { id: ogImageId } })
        : Promise.resolve(null),
      format === 'app'
        ? this.readerBlocks
            .appDoc(a.content, a)
            .then((doc) => ({ doc, docVersion: APP_DOC_VERSION }))
        : this.readerBlocks.reader(a.content, a, 'public').then((r) =>
            r
              ? { contentHtml: r.html, blocks: r.blocks }
              : {
                  contentHtml: withoutRelatedCards(a.contentHtml),
                  blocks: [],
                },
          ),
    ]);
    return {
      ...toCard(a, this.image),
      firstPublishedAt: a.firstPublishedAt,
      ...body,
      imageCaption: a.featuredImageCaption,
      category: a.category?.isActive
        ? {
            slug: a.category.slug,
            name: a.category.name,
            parent: a.category.parent?.isActive
              ? { slug: a.category.parent.slug, name: a.category.parent.name }
              : null,
          }
        : null,
      author: a.author?.isActive
        ? {
            slug: a.author.slug,
            name: a.author.name,
            avatarUrl: httpsOnly(a.author.avatarUrl),
            bio: a.author.bio,
            socials: publicSocials(a.author.socials),
          }
        : null,
      tags: a.tags.map((t) => t.tag),
      sectors: a.sectors,
      stocks: a.stocks.map((s) => ({
        exchange: s.exchange,
        symbol: s.symbol,
        name: this.directory.nameFor(s.symbol),
      })),
      sources: publicSources(a.sourceAttribution),
      retractedAt: a.retractedAt,
      retractionNote: a.retractionNote,
      seo: {
        title: text(seo.title),
        description: text(seo.description),
        canonicalUrl: text(seo.canonicalUrl),
        // Also kept out of search engines (and, on the website, ads): a
        // retracted story, and one too short to stand on its own.
        noIndex:
          seo.noIndex === true ||
          !!a.retractedAt ||
          !longEnoughToIndex(a.wordCount),
        noFollow: seo.noFollow === true,
        image: this.image(ogAsset),
      },
      related: inOrder(relatedIds, relatedRows).map((r) =>
        toCard(r, this.image),
      ),
    };
  }
}
