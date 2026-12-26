import Link from 'next/link';
import type { CSSProperties } from 'react';
import { Container } from '@/components/public/Container';
import { cn } from '@/lib/utils';
import { getLiveList } from '@/news/live-api';
import { livePath } from '@/news/live-types';
import { LiveCardItem } from './LiveParts';
import l from './live.module.css';

/**
 * "Live now" on the news home, under the nameplate: the running live blogs
 * the newsroom ticked as Featured (at most four), each with its newest
 * update. Nothing at all when none runs, or when the API can't say.
 * SERVER component.
 */
export async function LiveNowStrip({ className }: { className?: string }) {
  const { items } = await getLiveList({
    status: 'live',
    featured: true,
    limit: 4,
  });
  const running = items.filter((b) => b.isLive);
  if (!running.length) return null;
  return (
    <Container className={className}>
      <section aria-labelledby="live-now-strip" className={l.strip}>
        <div className={l.stripHead}>
          <h2 id="live-now-strip" className="t-head-3 text-fg">
            Live now
          </h2>
          <Link href={livePath.index()} className="sv-quiet t-small font-semibold">
            All live blogs
          </Link>
        </div>
        <div
          className={cn(l.stripList)}
          data-count={running.length}
          style={{ '--count': running.length } as CSSProperties}
        >
          {running.map((b) => (
            <LiveCardItem key={b.id} blog={b} headingLevel="h3" />
          ))}
        </div>
      </section>
    </Container>
  );
}
