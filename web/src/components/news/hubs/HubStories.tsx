import { EmptyState, Pagination } from '@/components/news/blocks';
import s from '@/components/news/listing/listing.module.css';
import { AdSlot } from '@/components/ads/AdSlot';
import { listingAds, StoryList } from '@/components/news/ListingView';
import { MostRead, notShown } from '@/components/news/MostRead';
import { Container } from '@/components/public/Container';
import { RuleHead } from '@/components/public/Heads';
import { cn } from '@/lib/utils';
import { newsPath, type LandingSlug } from '@/news/routes';
import type { NewsCard, NewsListing } from '@/news/types';
import h from './hubs.module.css';

const HEAD_ID = 'hub-stories';
const MOST_READ_ID = 'hub-most-read';

/**
 * A hub's stories (spec §5.10, §9.6): RuleHead "{Hub name} stories", then
 * page 1 as a `splash` and `row`s (12 per page) in cols 1–9 with "Most read
 * in {hub}" in the aside (cols 10–12; 5 + 3 on tablets, or after the list
 * with `mostReadBelowOnTablet`, the Markets hub), then Pagination to
 * /news/category/<slug>/page/N. The existing empty state when the category
 * has no stories. `main article` is these stories only. Server component.
 */
export function HubStories({
  slug,
  title,
  listing,
  mostRead,
  mostReadBelowOnTablet = false,
  storiesTitle,
  className,
}: {
  slug: LandingSlug;
  /** The hub's name (the CMS name, else the LANDING_PAGES title). */
  title: string;
  listing: NewsListing | null;
  /**
   * getHubListing(slug, { sort: 'trending', limit: MOST_READ_POOL }).items:
   * the aside shows five of them that the list doesn't (no story twice).
   */
  mostRead: NewsCard[];
  mostReadBelowOnTablet?: boolean;
  /** The RuleHead's text when it isn't "{title} stories" (IPOs: "IPO stories"). */
  storiesTitle?: string;
  className?: string;
}) {
  const items = listing?.items ?? [];
  const rest = notShown(mostRead, items);
  const aside = rest.length > 0;
  return (
    <section aria-labelledby={`section-${HEAD_ID}`} className={className}>
      <Container className={h.stories}>
        <RuleHead id={HEAD_ID} title={storiesTitle ?? `${title} stories`} className="mb-[var(--sv-head-gap)]" />
        <div
          className={cn('sv-grid', s.grid)}
          data-aside={mostReadBelowOnTablet ? 'below-tablet' : ''}
        >
          <div className={s.main}>
            {items.length ? (
              <StoryList
                items={items}
                splash={listing?.page === 1}
                headingLevel="h3"
                inserts={listingAds(items.length)}
              />
            ) : (
              // Existing copy (the old LandingPage's empty state).
              <EmptyState title={`No ${title} stories yet`} headingLevel="h3">
                Stories appear here as soon as the newsroom publishes them.
              </EmptyState>
            )}
            {listing ? (
              <Pagination
                page={listing.page}
                totalPages={listing.totalPages}
                hrefFor={(p) => newsPath.hub(slug, p)}
              />
            ) : null}
          </div>
          {/* Always there for the sidebar ad place; it closes when nothing
              in it shows (listing.module.css). */}
          <div className={s.side}>
            <AdSlot id="listing-sidebar" variant="rail" />
            {aside ? (
              <aside aria-labelledby={MOST_READ_ID}>
                <MostRead title={`Most read in ${title}`} items={rest} headingId={MOST_READ_ID} />
              </aside>
            ) : null}
          </div>
        </div>
      </Container>
    </section>
  );
}
