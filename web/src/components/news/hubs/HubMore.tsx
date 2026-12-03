import { notFound } from 'next/navigation';
import { MOST_READ_POOL } from '@/components/news/MostRead';
import { getHubListing } from '@/news/api';
import type { LandingSlug } from '@/news/routes';
import { HubHead, hubTitle } from './HubHead';
import { HubStories } from './HubStories';

/** The stories heading where it isn't "{name} stories". */
const STORIES_TITLE: Partial<Record<LandingSlug, string>> = { ipo: 'IPO stories' };

/**
 * A hub's later pages (/news/markets/page/2…): the head, then that page of
 * the hub's stories (rows, no splash) with "Most read in {hub}" and the
 * pagination; the market data, diagrams and boards stay on page 1. A page
 * past the last is a 404. Server component.
 */
export async function HubMore({ slug, page }: { slug: LandingSlug; page: number }) {
  const [listing, trending] = await Promise.all([
    getHubListing(slug, { page }),
    getHubListing(slug, { sort: 'trending', limit: MOST_READ_POOL }),
  ]);
  if (!listing || page > listing.totalPages) notFound();
  return (
    <>
      <HubHead slug={slug} listing={listing} />
      <HubStories
        slug={slug}
        title={hubTitle(slug, listing)}
        storiesTitle={STORIES_TITLE[slug]}
        listing={listing}
        mostRead={trending?.items ?? []}
      />
    </>
  );
}
