import type { Metadata } from 'next';
import {
  LIVE_INDEX_DESCRIPTION,
  LIVE_INDEX_TITLE,
  LiveIndexView,
} from '@/components/news/live/LiveIndex';
import { getSnapshot } from '@/market/server';
import { getLiveList } from '@/news/live-api';
import { livePath } from '@/news/live-types';
import { listingMetadata } from '@/news/seo';

export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const listing = await getLiveList({ status: 'all' });
  return listingMetadata({
    title: LIVE_INDEX_TITLE,
    description: LIVE_INDEX_DESCRIPTION,
    path: livePath.index(),
    page: 1,
    index: listing.total > 0,
  });
}

/** /news/live: running live blogs, then past coverage (LiveIndexView). */
export default async function LiveIndexPage() {
  const [listing, snapshot] = await Promise.all([
    getLiveList({ status: 'all' }),
    getSnapshot(),
  ]);
  return <LiveIndexView listing={listing} snapshot={snapshot} />;
}
