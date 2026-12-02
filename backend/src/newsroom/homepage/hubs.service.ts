import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { ClientInfo, StaffPrincipal } from '../../staff/staff-request';
import { NewsCache } from '../public/news-cache';
import { listedWhere } from '../public/public-articles';
import {
  EMPTY_HUBS,
  HUB_SLUGS,
  HUB_TITLES,
  HUBS_KEY,
  HubCategoryView,
  HubSlug,
  HubsConfig,
  MAX_HUB_CATEGORIES,
  parseHubs,
  ResolvedHub,
} from './hubs';
import type { UpdateHubsDto } from './hubs.dto';

const STALE =
  'Someone else changed the section pages after you opened them. Reload to get their changes, then make yours again.';

const CATEGORY_VIEW = {
  id: true,
  slug: true,
  name: true,
  description: true,
  children: {
    where: { isActive: true },
    orderBy: [{ position: 'asc' }, { name: 'asc' }],
    select: { id: true, slug: true, name: true },
  },
} satisfies Prisma.NewsCategorySelect;

type CategoryRow = Prisma.NewsCategoryGetPayload<{
  select: typeof CATEGORY_VIEW;
}>;

const view = (c: CategoryRow): HubCategoryView => ({
  slug: c.slug,
  name: c.name,
  description: c.description,
  children: c.children.map((x) => ({ slug: x.slug, name: x.name })),
});

/**
 * Which categories each news section page (Markets, IPOs, Commodities,
 * Learn) shows: one `site_config` row, versioned and audited like the
 * homepage layout, edited by holders of `site.manage` on the portal's News
 * homepage page. A save refreshes the news cache and the website.
 */
@Injectable()
export class NewsHubsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: NewsCache,
  ) {}

  /** The saved choice, or none until someone saves. */
  async current(): Promise<{
    config: HubsConfig;
    version: number;
    updatedAt: Date | null;
    updatedById: string | null;
  }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: HUBS_KEY },
    });
    if (!row) {
      return {
        config: { ...EMPTY_HUBS },
        version: 0,
        updatedAt: null,
        updatedById: null,
      };
    }
    return {
      config: parseHubs(row.value),
      version: row.version,
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    };
  }

  /** The editor's view: each hub with its categories, and every category to pick from. */
  async forStaff() {
    const cur = await this.current();
    const [categories, updatedBy] = await Promise.all([
      this.prisma.newsCategory.findMany({
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
        select: {
          id: true,
          slug: true,
          name: true,
          isActive: true,
          parent: { select: { id: true, name: true } },
          // What readers see: published, listed stories only.
          _count: { select: { articles: { where: listedWhere() } } },
        },
      }),
      cur.updatedById
        ? this.prisma.staffProfile.findUnique({
            where: { id: cur.updatedById },
            select: { id: true, displayName: true },
          })
        : null,
    ]);
    return {
      hubs: HUB_SLUGS.map((slug) => ({
        slug,
        title: HUB_TITLES[slug],
        path: `/news/${slug}`,
        categoryIds: cur.config[slug],
      })),
      version: cur.version,
      updatedAt: cur.updatedAt,
      updatedBy,
      categories: categories.map((c) => ({
        id: c.id,
        slug: c.slug,
        name: c.name,
        isActive: c.isActive,
        parent: c.parent,
        stories: c._count.articles,
      })),
      maxPerHub: MAX_HUB_CATEGORIES,
    };
  }

  async update(actor: StaffPrincipal, dto: UpdateHubsDto, client: ClientInfo) {
    const next = await this.clean(dto);
    const before = await this.current();
    if (before.version !== dto.version) throw new ConflictException(STALE);
    const value = { hubs: next } as unknown as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      if (dto.version === 0) {
        try {
          await tx.siteConfig.create({
            data: {
              key: HUBS_KEY,
              value,
              version: 1,
              updatedById: actor.staffId,
            },
          });
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            throw new ConflictException(STALE);
          }
          throw err;
        }
      } else {
        const res = await tx.siteConfig.updateMany({
          where: { key: HUBS_KEY, version: dto.version },
          data: {
            value,
            version: { increment: 1 },
            updatedById: actor.staffId,
          },
        });
        if (res.count === 0) throw new ConflictException(STALE);
      }
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: 'site.hubs.update',
          entityType: 'SiteConfig',
          entityId: HUBS_KEY,
          before: { hubs: before.config },
          after: { hubs: next },
          ...client,
        },
        tx,
      );
    });
    await this.cache.invalidate('hubs');
    return this.forStaff();
  }

  /**
   * What a hub page lists: the picked categories that are active (in their
   * order) with their active subcategories. Nothing picked: the category
   * whose slug is the hub's own, as before; none of those either: no stories.
   */
  async resolve(slug: HubSlug): Promise<ResolvedHub> {
    const { config } = await this.current();
    const picked = config[slug];
    let rows: CategoryRow[];
    if (picked.length) {
      const found = await this.prisma.newsCategory.findMany({
        where: { id: { in: picked }, isActive: true },
        select: CATEGORY_VIEW,
      });
      const byId = new Map(found.map((c) => [c.id, c]));
      rows = picked
        .map((id) => byId.get(id))
        .filter((c): c is CategoryRow => !!c);
    } else {
      const own = await this.prisma.newsCategory.findFirst({
        where: { slug, isActive: true },
        select: CATEGORY_VIEW,
      });
      rows = own ? [own] : [];
    }
    const ids = new Set<string>();
    for (const c of rows) {
      ids.add(c.id);
      for (const x of c.children) ids.add(x.id);
    }
    return {
      ids: [...ids],
      categories: rows.map(view),
      configured: picked.length > 0,
    };
  }

  /** The request → a config: known hubs only, existing categories, no repeats. */
  private async clean(dto: UpdateHubsDto): Promise<HubsConfig> {
    const out: HubsConfig = { ...EMPTY_HUBS };
    const all = new Set<string>();
    for (const slug of HUB_SLUGS) {
      const list = (dto.hubs as Partial<Record<HubSlug, string[]>>)[slug] ?? [];
      const ids: string[] = [];
      for (const raw of list) {
        const id = raw.toLowerCase();
        if (ids.includes(id)) {
          throw new BadRequestException(
            `${HUB_TITLES[slug]} lists the same category twice.`,
          );
        }
        ids.push(id);
      }
      if (ids.length > MAX_HUB_CATEGORIES) {
        throw new BadRequestException(
          `${HUB_TITLES[slug]} can show at most ${MAX_HUB_CATEGORIES} categories.`,
        );
      }
      out[slug] = ids;
      ids.forEach((id) => all.add(id));
    }
    if (all.size) {
      const found = await this.prisma.newsCategory.findMany({
        where: { id: { in: [...all] } },
        select: { id: true },
      });
      const known = new Set(found.map((c) => c.id));
      const missing = [...all].filter((id) => !known.has(id));
      if (missing.length) {
        throw new BadRequestException(
          'A category you picked no longer exists. Reload the page and pick again.',
        );
      }
    }
    return out;
  }
}
