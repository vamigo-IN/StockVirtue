import { notFound } from 'next/navigation';
import { MarketsHub } from '@/components/news/hubs/MarketsHub';
import { HubMore } from '@/components/news/hubs/HubMore';
import { landingMetadata } from '@/components/news/hubs/metadata';
import { pageFromSegments } from '@/news/routes';

export const revalidate = 30;

/** Rendered on first visit, then cached and refreshed (ISR). */
export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ page?: string[] }> };

export async function generateMetadata({ params }: Props) {
  const page = pageFromSegments((await params).page);
  return page === null
    ? { title: 'Page not found', robots: { index: false } }
    : landingMetadata('markets', page);
}

/** /news/markets: the section page; /news/markets/page/N: its later stories. */
export default async function Page({ params }: Props) {
  const page = pageFromSegments((await params).page);
  if (page === null) notFound();
  return page === 1 ? <MarketsHub /> : <HubMore slug="markets" page={page} />;
}
