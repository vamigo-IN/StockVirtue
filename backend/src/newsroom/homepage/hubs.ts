import { Prisma } from '@prisma/client';

/**
 * The news section pages ("hubs") at /news/<slug>: Markets, IPOs,
 * Commodities and Learn. Each shows the stories of the categories a staff
 * member picked for it (owner, 2 Dec 2026: "admin can decide a category for
 * that page … 1 or more"). Until someone picks, a hub shows the category
 * whose slug is the hub's own (the behaviour before), else no stories.
 */
export const HUB_SLUGS = [
  'markets',
  'ipo',
  'commodities',
  'education',
] as const;
export type HubSlug = (typeof HUB_SLUGS)[number];

/** Their names, as the website's menus and headings use them. */
export const HUB_TITLES: Record<HubSlug, string> = {
  markets: 'Markets',
  ipo: 'IPOs',
  commodities: 'Commodities',
  education: 'Learn',
};

/** The site_config row that holds the choice. */
export const HUBS_KEY = 'news.hubs';

/** Categories one hub may show (each with its subcategories). */
export const MAX_HUB_CATEGORIES = 10;

/** Category ids per hub, in the order the staff member put them. */
export type HubsConfig = Record<HubSlug, string[]>;

export const EMPTY_HUBS: HubsConfig = {
  markets: [],
  ipo: [],
  commodities: [],
  education: [],
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const isHubSlug = (v: unknown): v is HubSlug =>
  typeof v === 'string' && (HUB_SLUGS as readonly string[]).includes(v);

/**
 * A saved value → the config the site can trust: per hub, unique category
 * ids (uuids), at most MAX_HUB_CATEGORIES; anything malformed is dropped.
 */
export function parseHubs(
  raw: Prisma.JsonValue | null | undefined,
): HubsConfig {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw)
      ? ((raw as { hubs?: unknown }).hubs ?? null)
      : null;
  const out: HubsConfig = { ...EMPTY_HUBS };
  if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
  for (const slug of HUB_SLUGS) {
    const list = (src as Record<string, unknown>)[slug];
    if (!Array.isArray(list)) continue;
    const ids: string[] = [];
    for (const id of list) {
      if (typeof id !== 'string' || !UUID.test(id)) continue;
      const lower = id.toLowerCase();
      if (!ids.includes(lower)) ids.push(lower);
      if (ids.length >= MAX_HUB_CATEGORIES) break;
    }
    out[slug] = ids;
  }
  return out;
}

/** A category as a hub page shows it (its heading's chips and context). */
export interface HubCategoryView {
  slug: string;
  name: string;
  description: string;
  children: { slug: string; name: string }[];
}

/** What the public listing needs for a hub. */
export interface ResolvedHub {
  /** The categories' ids with their active subcategories' (may be empty). */
  ids: string[];
  /** The active categories it shows, in order. */
  categories: HubCategoryView[];
  /** False while nobody has picked (the hub's own-slug category is used). */
  configured: boolean;
}
