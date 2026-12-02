import type { Metadata } from 'next';
import { getHubListing } from '@/news/api';
import { LANDING_PAGES, newsPath, type LandingSlug } from '@/news/routes';
import { listingMetadata } from '@/news/seo';
import { hubDescription, hubTitle } from './hub-copy';

/**
 * A hub's metadata (spec §5.10): its name + " news", its description and
 * `index: total > 0`, so a hub with no stories yet (Learn in the test
 * fixture) stays noindex while it shows its data, diagrams and glossary to
 * every reader. The name is the hub's own (Markets…) once staff picked its
 * categories; before that, the CMS name of the category with the hub's
 * slug, as before. Later pages (/news/markets/page/2) carry their number.
 * Its own module, so a hub route doesn't pull the other hubs' client
 * modules into its bundle.
 */
export async function landingMetadata(slug: LandingSlug, page = 1): Promise<Metadata> {
  const listing = await getHubListing(slug, { page });
  if (page > 1 && (!listing || page > listing.totalPages)) {
    return { title: 'Page not found', robots: { index: false } };
  }
  return listingMetadata({
    title: `${hubTitle(slug, listing)} news`,
    description: hubDescription(slug, listing) || LANDING_PAGES[slug].description,
    path: newsPath.hub(slug, page),
    page,
    index: (listing?.total ?? 0) > 0,
  });
}
