import { notFound } from 'next/navigation';
import { LearnHub } from '@/components/news/hubs/LearnHub';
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
    : landingMetadata('education', page);
}

/** /news/education: the section page; /news/education/page/N: its later stories. */
export default async function Page({ params }: Props) {
  const page = pageFromSegments((await params).page);
  if (page === null) notFound();
  return page === 1 ? <LearnHub /> : <HubMore slug="education" page={page} />;
}
