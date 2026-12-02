import { LANDING_PAGES, type LandingSlug } from '@/news/routes';
import type { NewsListing } from '@/news/types';

/**
 * A hub's name: its own (Markets, IPOs, Commodities, Learn) once staff
 * picked its categories (the page then shows several categories, or one
 * under the hub's name); before that the CMS name of the category with the
 * hub's slug, as these pages showed before, else its own.
 */
export function hubTitle(
  slug: LandingSlug,
  listing: Pick<NewsListing, 'category' | 'hub'> | null | undefined,
): string {
  if (listing?.hub?.configured) return LANDING_PAGES[slug].title;
  return listing?.category?.name || LANDING_PAGES[slug].title;
}

/** Its description, on the same rule. */
export function hubDescription(
  slug: LandingSlug,
  listing: Pick<NewsListing, 'category' | 'hub'> | null | undefined,
): string {
  if (listing?.hub?.configured) return LANDING_PAGES[slug].description;
  return listing?.category?.description || LANDING_PAGES[slug].description;
}

/**
 * The chips under a hub's heading: the categories it shows when there are
 * several, else the subcategories of its one category.
 */
export function hubChips(
  listing: Pick<NewsListing, 'category' | 'hub'> | null | undefined,
): { slug: string; name: string }[] {
  const picked = listing?.hub?.categories ?? [];
  if (listing?.hub?.configured && picked.length > 1) return picked;
  return listing?.category?.children ?? [];
}
