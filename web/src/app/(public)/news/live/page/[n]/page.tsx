import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  LIVE_INDEX_DESCRIPTION,
  LIVE_INDEX_TITLE,
  liveIndexPath,
  LiveIndexView,
  liveTotalPages,
} from '@/components/news/live/LiveIndex';
import { getSnapshot } from '@/market/server';
import { getLiveList } from '@/news/live-api';
import { listingMetadata } from '@/news/seo';

export const revalidate = 30;

export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ n: string }> };

/** Page 2 and later of the live blogs index; anything else is not a page. */
async function load(props: Props) {
  const { n } = await props.params;
  if (!/^[1-9]\d{0,2}$/.test(n) || Number(n) < 2) return null;
  const page = Number(n);
  const listing = await getLiveList({ status: 'all', page });
  if (page > liveTotalPages(listing) || !listing.items.length) return null;
  return { page, listing };
}

export async function generateMetadata(props: Props): Promise<Metadata> {
  const d = await load(props);
  if (!d) return { title: 'Page not found', robots: { index: false } };
  return listingMetadata({
    title: LIVE_INDEX_TITLE,
    description: LIVE_INDEX_DESCRIPTION,
    path: liveIndexPath(d.page),
    page: d.page,
  });
}

export default async function LiveIndexMorePage(props: Props) {
  const [d, snapshot] = await Promise.all([load(props), getSnapshot()]);
  if (!d) notFound();
  return <LiveIndexView listing={d.listing} snapshot={snapshot} />;
}
