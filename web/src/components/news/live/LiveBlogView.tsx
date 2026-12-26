'use client';

import { ArrowUp, Check, Link2, Pin } from 'lucide-react';
import Link from 'next/link';
import {
  Fragment,
  useCallback,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { ArticleBody } from '@/components/news/ArticleBody';
import { NewsImg } from '@/components/news/NewsImg';
import { Avatar } from '@/components/news/story/Byline';
import { useHydrated } from '@/lib/hooks/useHydrated';
import { cn } from '@/lib/utils';
import { clockTime, dateline, dayHeading } from '@/news/format';
import {
  livePath,
  updateAnchor,
  type LiveBlog,
  type LiveRevision,
  type LiveUpdate,
} from '@/news/live-types';
import { newsPath } from '@/news/routes';
import c from '../StoryCard.module.css';
import s from '../story/story.module.css';
import { agoLabel, LiveBadge, updatedLabel } from './LiveParts';
import l from './live.module.css';

/// How often an open page asks whether the live blog changed.
const POLL_MS = 30_000;
/// The in-timeline ad place sits after this many updates.
const INLINE_AFTER = 3;

interface State {
  blog: LiveBlog;
  /** The timeline, newest first (pinned updates are apart, in blog.pinned). */
  updates: LiveUpdate[];
  /** New updates that came in while the reader was further down. */
  pending: LiveUpdate[];
  /** Just shown, for a brief highlight. */
  fresh: Set<string>;
  hasMore: boolean;
  nextBefore: string | null;
}

const at = (iso: string) => new Date(iso).getTime();

/** Newest first; the id settles updates posted in the same millisecond. */
const newestFirst = (a: LiveUpdate, b: LiveUpdate) =>
  at(b.publishedAt) - at(a.publishedAt) || (b.id > a.id ? 1 : -1);

/**
 * Brings a newer copy of the first page into what the reader has. Edits
 * replace their update; updates gone from the newest page's range were
 * removed (or pinned); updates newer than the top go in at once when the
 * reader is at the top of the timeline, or wait behind the "new updates"
 * pill while they read further down. Anything else that turns up (an update
 * unpinned again) takes its place by time.
 */
function merge(prev: State, next: LiveBlog, atTop: boolean): State {
  const fetched = new Map(next.updates.map((u) => [u.id, u]));
  // The page covers everything down to its oldest update.
  const floor =
    next.hasMore && next.updates.length
      ? at(next.updates[next.updates.length - 1].publishedAt)
      : null;
  const kept = prev.updates.flatMap((u) => {
    const fresh = fetched.get(u.id);
    if (fresh) return [fresh];
    return floor !== null && at(u.publishedAt) < floor ? [u] : [];
  });
  const shown = new Set([...prev.updates, ...prev.pending].map((u) => u.id));
  const top = prev.updates[0] ? at(prev.updates[0].publishedAt) : 0;
  const added = next.updates.filter((u) => !shown.has(u.id));
  const newer = added.filter((u) => at(u.publishedAt) > top);
  const between = added.filter((u) => at(u.publishedAt) <= top);
  // Pending updates that were since removed or pinned drop out too.
  const pending = [
    ...newer,
    ...prev.pending.flatMap((u) => {
      const fresh = fetched.get(u.id);
      return fresh ? [fresh] : [];
    }),
  ].sort(newestFirst);
  const blog: LiveBlog = { ...next, updates: [] };
  const timeline = [...kept, ...between].sort(newestFirst);
  if (atTop || !pending.length) {
    return {
      ...prev,
      blog,
      updates: [...pending, ...timeline],
      pending: [],
      fresh: new Set(pending.map((u) => u.id)),
    };
  }
  return { ...prev, blog, updates: timeline, pending };
}

/** The time now, ticking every minute once the page is in the browser. */
function useMinute(): number | null {
  const hydrated = useHydrated();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(id);
  }, []);
  return hydrated ? now : null;
}

/** India-time calendar day of an instant, for the day headings. */
const IST_DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const dayOf = (iso: string) => IST_DAY.format(new Date(iso));

/**
 * A live blog's head and timeline (the `head`, `hero` and `body` rows of the
 * story grid). Drawn on the server with the first page, so readers without
 * JavaScript and search engines get every update in the page. In the
 * browser it asks every 30 seconds (while the tab is visible and the blog
 * runs) whether anything changed, and fetches the new page only then.
 *
 * Order: crumbs · LIVE and the last update's time · the headline · the
 * summary · byline · KEY POINTS · the picture · pinned updates · the
 * timeline (newest first, under day headings) · older updates.
 */
export function LiveBlogView({
  initial,
  crumbs,
  headClass,
  bodyClass,
  hero,
  top,
  inline,
}: {
  initial: LiveBlog;
  /**
   * The breadcrumb trail, drawn by the page: Breadcrumbs lives in
   * news/blocks, which imports the server-only StoryCard, so this client
   * component must not import it.
   */
  crumbs: ReactNode;
  headClass: string;
  bodyClass: string;
  /** The featured picture, between the head and the timeline. */
  hero?: ReactNode;
  /** Before the updates (the "under the picture" ad place). */
  top?: ReactNode;
  /** In the timeline, after the third update (the in-story ad place). */
  inline?: ReactNode;
}) {
  const [state, setState] = useState<State>(() => ({
    blog: initial,
    updates: initial.updates,
    pending: [],
    fresh: new Set(),
    hasMore: initial.hasMore,
    nextBefore: initial.nextBefore,
  }));
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [olderFailed, setOlderFailed] = useState(false);
  const timeline = useRef<HTMLDivElement>(null);
  const revision = useRef(initial.revision);
  const now = useMinute();
  const { blog } = state;
  const slug = blog.slug;
  const api = `/api/news/live/${encodeURIComponent(slug)}`;

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(api, { cache: 'no-store' });
      if (!res.ok) return;
      const next = (await res.json()) as LiveBlog;
      revision.current = next.revision;
      // "At the top": the timeline's start is on screen or below it.
      const y = timeline.current?.getBoundingClientRect().top ?? 0;
      setState((prev) => merge(prev, next, y > -40));
    } catch {
      // The next check tries again.
    }
  }, [api]);

  useEffect(() => {
    if (!blog.isLive) return;
    let stopped = false;
    const check = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch(`${api}/revision`, { cache: 'no-store' });
        if (!res.ok || stopped) return;
        const r = (await res.json()) as LiveRevision;
        if (r.revision !== revision.current || !r.isLive) await refresh();
      } catch {
        // Offline for a moment: the next check tries again.
      }
    };
    const id = setInterval(() => void check(), POLL_MS);
    // Back on the tab after a while: look at once.
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [blog.isLive, api, refresh]);

  const showPending = () => {
    setState((prev) => ({
      ...prev,
      updates: [...prev.pending, ...prev.updates],
      pending: [],
      fresh: new Set(prev.pending.map((u) => u.id)),
    }));
    timeline.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const loadOlder = async () => {
    if (!state.nextBefore || loadingOlder) return;
    setLoadingOlder(true);
    setOlderFailed(false);
    try {
      const res = await fetch(
        `${api}?before=${encodeURIComponent(state.nextBefore)}`,
        { cache: 'no-store' },
      );
      if (!res.ok) throw new Error(String(res.status));
      const page = (await res.json()) as LiveBlog;
      setState((prev) => {
        const have = new Set(prev.updates.map((u) => u.id));
        return {
          ...prev,
          updates: [
            ...prev.updates,
            ...page.updates.filter((u) => !have.has(u.id)),
          ],
          hasMore: page.hasMore,
          nextBefore: page.nextBefore,
        };
      });
    } catch {
      setOlderFailed(true);
    } finally {
      setLoadingOlder(false);
    }
  };

  const started = blog.startsAt ?? blog.publishedAt;
  const count = blog.updateCount ?? 0;
  const ago =
    blog.isLive && now !== null ? agoLabel(blog.lastUpdateAt, now) : '';
  const announce = state.pending.length
    ? `${state.pending.length} new ${state.pending.length === 1 ? 'update' : 'updates'}`
    : '';

  return (
    <>
      <header className={headClass}>
        {crumbs}
        <div className={cn(l.status, 'mt-5')}>
          <LiveBadge live={blog.isLive} />
          <span className="t-meta text-fg-2">
            {blog.isLive
              ? updatedLabel(blog.lastUpdateAt)
              : blog.endsAt
                ? `Coverage ended ${dateline(blog.endsAt)}`
                : 'Coverage has ended'}
            {ago ? ` · ${ago}` : ''}
          </span>
        </div>
        <h1 className={cn('t-head-1 mt-3 text-fg', c.hlBig)}>{blog.title}</h1>
        {blog.summary ? (
          <p
            className={cn(
              't-standfirst mt-4 text-fg-2',
              c.standfirst,
              s.standfirst,
            )}
          >
            {blog.summary}
          </p>
        ) : null}
        <div className="mt-6 flex items-center gap-3">
          {blog.author ? (
            <Avatar
              name={blog.author.name}
              url={blog.author.avatarUrl}
              size={40}
            />
          ) : null}
          <div className="min-w-0">
            {blog.author ? (
              <p className="font-sans text-[16px] leading-[22px] font-semibold text-fg">
                By{' '}
                <Link
                  href={newsPath.author(blog.author.slug)}
                  className="sv-quiet"
                >
                  {blog.author.name}
                </Link>
              </p>
            ) : null}
            <p className={cn('t-meta mt-0.5 text-fg-2', c.meta)}>
              {started ? (
                <span className="whitespace-nowrap">
                  Started <time dateTime={started}>{dateline(started)}</time>
                </span>
              ) : null}
              {blog.isLive && blog.endsAt ? (
                <>
                  {' · '}
                  <span className="whitespace-nowrap">
                    Runs until{' '}
                    <time dateTime={blog.endsAt}>{dateline(blog.endsAt)}</time>
                  </span>
                </>
              ) : null}
            </p>
          </div>
        </div>
        {blog.keyPoints.length ? (
          <section className={l.keyPoints} aria-labelledby="live-key-points">
            <h2 id="live-key-points" className="t-label text-fg">
              Key points
            </h2>
            <ul>
              {blog.keyPoints.map((p, i) => (
                <li key={`${i}-${p}`}>{p}</li>
              ))}
            </ul>
          </section>
        ) : null}
      </header>

      {hero}

      <div className={bodyClass}>
        {top}

        {blog.pinned.length ? (
          <section aria-label="Pinned updates" className="mt-6">
            {blog.pinned.map((u) => (
              <UpdateItem
                key={u.id}
                update={u}
                slug={slug}
                now={now}
                pinned
                fresh={state.fresh.has(u.id)}
              />
            ))}
          </section>
        ) : null}

        <div className={l.sectionHead}>
          <h2 className="t-head-3 text-fg">Live updates</h2>
          {count ? (
            <span className="t-meta text-fg-3">
              {count.toLocaleString('en-IN')}{' '}
              {count === 1 ? 'update' : 'updates'}
            </span>
          ) : null}
        </div>

        <p className="sr-only" aria-live="polite">
          {announce}
        </p>
        {state.pending.length ? (
          <div className={l.pillTrack}>
            <button type="button" className={l.pill} onClick={showPending}>
              <ArrowUp className="size-4" aria-hidden="true" />
              {announce}
            </button>
          </div>
        ) : null}

        <div ref={timeline} className={l.timeline} id="live-updates">
          {state.updates.length === 0 && !blog.pinned.length ? (
            <p className="t-body mt-6 text-fg-2">
              {blog.isLive
                ? 'The first updates are on their way. This page refreshes by itself.'
                : 'There are no updates in this live blog.'}
            </p>
          ) : null}
          {state.updates.map((u, i) => {
            const day = dayOf(u.publishedAt);
            const newDay =
              i === 0 || dayOf(state.updates[i - 1].publishedAt) !== day;
            return (
              <Fragment key={u.id}>
                {newDay ? (
                  <h3 className={cn('t-label', l.day)}>
                    {dayHeading(u.publishedAt)}
                  </h3>
                ) : null}
                <UpdateItem
                  update={u}
                  slug={slug}
                  now={now}
                  fresh={state.fresh.has(u.id)}
                />
                {i === INLINE_AFTER - 1 && state.updates.length > INLINE_AFTER
                  ? inline
                  : null}
              </Fragment>
            );
          })}
        </div>

        {state.hasMore ? (
          <button
            type="button"
            className={l.older}
            onClick={() => void loadOlder()}
            disabled={loadingOlder}
          >
            {loadingOlder
              ? 'Loading…'
              : olderFailed
                ? 'Couldn’t load them. Try again'
                : 'Show older updates'}
          </button>
        ) : null}

        {!blog.isLive ? (
          <div className={l.endedNote} role="note">
            <p className="t-small text-fg">
              This live blog has ended
              {blog.endsAt ? ` (${dateline(blog.endsAt)})` : ''}. It stays here
              as a record of the coverage.
            </p>
            <p className="t-small mt-1">
              <Link
                href={livePath.index()}
                className="font-semibold text-[var(--sv-green-700)] hover:underline"
              >
                See what we’re covering live now
              </Link>
            </p>
          </div>
        ) : null}
      </div>
    </>
  );
}

function UpdateItem({
  update: u,
  slug,
  now,
  pinned = false,
  fresh = false,
}: {
  update: LiveUpdate;
  slug: string;
  now: number | null;
  pinned?: boolean;
  fresh?: boolean;
}) {
  const ago = now !== null ? agoLabel(u.publishedAt, now) : '';
  // Timeline updates sit under their day's heading: the clock is enough.
  const when = pinned ? dateline(u.publishedAt) : `${clockTime(u.publishedAt)} IST`;
  const Title = pinned ? 'h3' : 'h4';
  return (
    <article
      id={updateAnchor(u.id)}
      className={cn(l.update, pinned && l.pinned, fresh && l.fresh)}
    >
      <div className={cn(l.when, 't-meta')}>
        {pinned ? (
          <span className={l.pinLabel}>
            <Pin className="size-3.5" aria-hidden="true" />
            Pinned
          </span>
        ) : null}
        <time dateTime={u.publishedAt} className={l.time}>
          {when}
        </time>
        {ago ? <span className={l.ago}>{ago}</span> : null}
      </div>
      {u.title ? (
        <Title className={cn('t-head-2 text-fg', l.updateTitle)}>
          {u.title}
        </Title>
      ) : null}
      {u.kind === 'POST' ? (
        <ArticleBody blocks={u.blocks} className={l.updateBody} />
      ) : (
        <StoryUpdate story={u.story} />
      )}
      <div className={l.updateFoot}>
        <CopyLink slug={slug} id={u.id} />
        {u.kind === 'POST' && u.editedAt ? (
          <span className="t-meta text-fg-3">
            Edited {clockTime(u.editedAt)} IST
          </span>
        ) : null}
      </div>
    </article>
  );
}

/** A story added to the live blog: its card, linking to the story. */
function StoryUpdate({
  story,
}: {
  story: Extract<LiveUpdate, { kind: 'STORY' }>['story'];
}) {
  return (
    <Link href={newsPath.article(story.slug)} className={l.story}>
      {story.image ? (
        <div className={l.storyMedia}>
          <NewsImg
            image={story.image}
            sizes="(min-width: 768px) 144px, 96px"
            className="size-full object-cover"
          />
        </div>
      ) : null}
      <div className="min-w-0">
        <p className="t-meta font-semibold text-[var(--sv-green-700)]">
          {story.category ? `${story.category.name} · ` : ''}Full story
        </p>
        <p className="t-head-3 mt-1 text-fg">{story.title}</p>
        {story.summary ? (
          <p className={cn('t-small mt-1 text-fg-2', l.cardLatest)}>
            {story.summary}
          </p>
        ) : null}
      </div>
    </Link>
  );
}

/** Copies the address of one update (its anchor on this page). */
function CopyLink({ slug, id }: { slug: string; id: string }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const copy = async () => {
    const url = `${window.location.origin}${livePath.update(slug, id)}`;
    try {
      await navigator.clipboard.writeText(url);
      setDone(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setDone(false), 2000);
    } catch {
      window.prompt('Copy this link:', url);
    }
  };
  return (
    <button type="button" className={l.linkBtn} onClick={() => void copy()}>
      {done ? (
        <Check className="size-4" aria-hidden="true" />
      ) : (
        <Link2 className="size-4" aria-hidden="true" />
      )}
      <span aria-live="polite">{done ? 'Link copied' : 'Copy link'}</span>
    </button>
  );
}
