import { AdSlot } from '@/components/ads/AdSlot';
import { NoAds } from '@/components/ads/NoAds';
import { EmptyState, Pagination } from '@/components/news/blocks';
import { ListingHead } from '@/components/news/listing/ListingHead';
import s from '@/components/news/listing/listing.module.css';
import { MarketsNowAside } from '@/components/news/listing/MarketsNowAside';
import { Container } from '@/components/public/Container';
import { cn } from '@/lib/utils';
import type { Snapshot } from '@/market/types';
import { livePath, type LiveListing } from '@/news/live-types';
import { newsPath } from '@/news/routes';
import { breadcrumbJsonLd, JsonLdScript } from '@/news/seo';
import { LiveCardItem } from './LiveParts';
import l from './live.module.css';

/** The address of page `n` of the live blogs index. */
export const liveIndexPath = (n: number) =>
  n > 1 ? `${livePath.index()}/page/${n}` : livePath.index();

export const LIVE_INDEX_TITLE = 'Live blogs';
export const LIVE_INDEX_DESCRIPTION =
  'Follow the markets as they move: live updates from the StockVirtue newsroom on gold and silver, MCX, the Indian stock market and more.';

export const liveTotalPages = (l: LiveListing) =>
  l.pageSize > 0 ? Math.max(1, Math.ceil(l.total / l.pageSize)) : 1;

/**
 * The live blogs index (/news/live and its later pages): the running blogs
 * first ("Live now", page 1), then the coverage that has ended, newest
 * first. Ads only when there is something to read. SERVER component.
 */
export function LiveIndexView({
  listing,
  snapshot,
}: {
  listing: LiveListing;
  snapshot: Snapshot | null;
}) {
  const running = listing.items.filter((b) => b.isLive);
  const ended = listing.items.filter((b) => !b.isLive);
  const empty = listing.items.length === 0;
  const crumbs = [
    { name: 'News', href: newsPath.home() },
    { name: 'Live' },
  ];
  return (
    <>
      <JsonLdScript
        data={breadcrumbJsonLd([
          { name: 'News', path: newsPath.home() },
          { name: 'Live', path: livePath.index() },
        ])}
      />
      {empty ? <NoAds /> : null}
      <ListingHead
        title={LIVE_INDEX_TITLE}
        summary={LIVE_INDEX_DESCRIPTION}
        crumbs={crumbs}
      />
      <Container className={s.area}>
        <div className={cn('sv-grid', s.grid)}>
          <div className={s.main}>
            {empty ? (
              <EmptyState title="No live blogs yet">
                When the newsroom follows a market as it moves, the live blog
                appears here.
              </EmptyState>
            ) : null}
            {running.length ? (
              <section aria-labelledby="live-now" className={l.indexSection}>
                <h2 id="live-now" className={cn('t-head-3 text-fg', l.sectionHead)}>
                  Live now
                </h2>
                <div className={cn(l.indexList, 'mt-5')}>
                  {running.map((b, i) => (
                    <LiveCardItem key={b.id} blog={b} media={i < 2} headingLevel="h3" />
                  ))}
                </div>
              </section>
            ) : null}
            {!empty ? <AdSlot id="listing-top" className="mt-8" /> : null}
            {ended.length ? (
              <section aria-labelledby="live-past" className={l.indexSection}>
                <h2 id="live-past" className={cn('t-head-3 text-fg', l.sectionHead)}>
                  Past live coverage
                </h2>
                <div className={cn(l.indexList, 'mt-5')}>
                  {ended.map((b) => (
                    <LiveCardItem key={b.id} blog={b} headingLevel="h3" />
                  ))}
                </div>
              </section>
            ) : null}
            <Pagination
              page={listing.page}
              totalPages={liveTotalPages(listing)}
              hrefFor={liveIndexPath}
            />
          </div>
          <div className={s.side}>
            {!empty ? <AdSlot id="listing-sidebar" variant="rail" /> : null}
            {snapshot && snapshot.right !== 'OFF' ? (
              <MarketsNowAside initial={snapshot} />
            ) : null}
          </div>
        </div>
      </Container>
    </>
  );
}
