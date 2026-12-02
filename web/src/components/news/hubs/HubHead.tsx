import { MarketStatus } from '@/components/market/MarketStatus';
import { ListingHead } from '@/components/news/listing/ListingHead';
import s from '@/components/news/listing/listing.module.css';
import { SubSections } from '@/components/news/ListingView';
import { newsPath, type LandingSlug } from '@/news/routes';
import type { NewsListing } from '@/news/types';
import { hubChips, hubDescription, hubTitle } from './hub-copy';

export { hubTitle } from './hub-copy';

/**
 * The shared hub head (spec §5.10; W5): white and compact, on W0's
 * PageHead. Breadcrumbs (News / {title}); the H1 (`hub-1`): the hub's name
 * (hub-copy.ts: its own once staff picked its categories, else the CMS
 * name of its own-slug category), with nothing above it but the
 * breadcrumbs (R1); the description (`standfirst`) on the same rule; the
 * categories it shows (several) or its category's sub-sections as quiet
 * links in a row (public-e2e: "Derivatives" on Markets); and, on Markets
 * and Commodities, a MarketStatus line on the right from 1024 px. On
 * Markets, the market calendar's quiet line sits under it (on its own row
 * below 1024 px, where the status line is hidden). No count line. Server
 * component.
 */
export function HubHead({
  slug,
  listing,
  status = false,
  calendar,
}: {
  slug: LandingSlug;
  /** The hub's listing (its `category` and `hub` contexts), if it loaded. */
  listing?: Pick<NewsListing, 'category' | 'hub'> | null;
  /** The MarketStatus line (Markets and Commodities only). */
  status?: boolean;
  /**
   * The market calendar's line (Markets): a special session today or the
   * next holiday within a week (calendarLine). Nothing when null.
   */
  calendar?: string | null;
}) {
  const title = hubTitle(slug, listing);
  const subs = hubChips(listing);
  return (
    <ListingHead
      title={title}
      summary={hubDescription(slug, listing)}
      crumbs={[{ name: 'News', href: newsPath.home() }, { name: title }]}
    >
      {subs.length || status || calendar ? (
        <div className={s.headRow}>
          <SubSections items={subs} />
          {status || calendar ? (
            <div
              className={s.headStatus}
              data-calendar={calendar ? '' : undefined}
            >
              {status ? (
                <MarketStatus variant="line" media="(min-width: 1024px)" />
              ) : null}
              {calendar ? (
                <p className={s.headCalendar} data-market-calendar="">
                  {calendar}
                </p>
              ) : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </ListingHead>
  );
}
