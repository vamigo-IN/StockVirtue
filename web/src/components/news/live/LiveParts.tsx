import Link from 'next/link';
import { NewsImg } from '@/components/news/NewsImg';
import { cn } from '@/lib/utils';
import { cardTime, clockTime } from '@/news/format';
import { livePath, type LiveCard } from '@/news/live-types';
import l from './live.module.css';

/**
 * Small pieces shared by the live blog page, the /news/live index, the
 * "Live now" strip and rails. No hooks and nothing server-only, so both the
 * server and the browser's live page can draw them.
 */

/** "LIVE" with a pulsing dot while running; a quiet "Ended" after. */
export function LiveBadge({
  live,
  className,
}: {
  live: boolean;
  className?: string;
}) {
  return live ? (
    <span className={cn(l.badge, className)}>
      <span className={l.dot} aria-hidden="true" />
      Live
    </span>
  ) : (
    <span className={cn(l.badge, l.badgeEnded, className)}>Ended</span>
  );
}

/** "Just now", "5 min ago", "2 hr ago"; nothing past a day (the date shows). */
export function agoLabel(iso: string | null, now: number): string {
  if (!iso) return '';
  const s = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h} hr ago` : '';
}

/** The newest update's time: "Updated 2:05 pm" today, else with the day. */
export function updatedLabel(iso: string | null, now = new Date()): string {
  if (!iso) return '';
  const d = new Date(iso);
  const sameDay =
    d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) ===
    now.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' });
  return sameDay ? `Updated ${clockTime(iso)} IST` : `Updated ${cardTime(iso, now)} IST`;
}

/**
 * A live blog as a card: the badge, the category, the headline, the newest
 * update and its time. `media` adds the picture (the index).
 */
export function LiveCardItem({
  blog,
  media = false,
  headingLevel = 'h3',
  className,
}: {
  blog: LiveCard;
  media?: boolean;
  headingLevel?: 'h2' | 'h3';
  className?: string;
}) {
  const H = headingLevel;
  const when = blog.latest?.publishedAt ?? blog.lastUpdateAt;
  return (
    <Link href={livePath.blog(blog.slug)} className={cn(l.card, className)}>
      {media && blog.image ? (
        <div className="aspect-[16/9] overflow-hidden rounded-[4px] bg-surface-2">
          <NewsImg
            image={blog.image}
            sizes="(min-width: 768px) 45vw, 100vw"
            className="size-full object-cover"
          />
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <LiveBadge live={blog.isLive} />
        {blog.category ? (
          <span className="t-meta font-semibold text-fg-2">
            {blog.category.name}
          </span>
        ) : null}
      </div>
      <H className="t-head-3 text-fg">{blog.title}</H>
      {blog.latest?.text ? (
        <p className={cn('t-small text-fg-2', l.cardLatest)}>
          {blog.latest.text}
        </p>
      ) : blog.summary ? (
        <p className={cn('t-small text-fg-2', l.cardLatest)}>{blog.summary}</p>
      ) : null}
      {when ? (
        <p className="t-meta mt-auto text-fg-3">
          {blog.isLive ? updatedLabel(when) : `Ended ${cardTime(blog.endsAt ?? when)}`}
          {blog.updateCount
            ? ` · ${blog.updateCount.toLocaleString('en-IN')} ${blog.updateCount === 1 ? 'update' : 'updates'}`
            : ''}
        </p>
      ) : null}
    </Link>
  );
}
