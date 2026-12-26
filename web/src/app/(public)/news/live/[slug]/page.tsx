import type { Metadata } from 'next';
import { Fragment, type CSSProperties, type ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { AdSlot } from '@/components/ads/AdSlot';
import { NoAds } from '@/components/ads/NoAds';
import { Breadcrumbs } from '@/components/news/blocks';
import { LiveBlogView } from '@/components/news/live/LiveBlogView';
import { LiveCardItem } from '@/components/news/live/LiveParts';
import l from '@/components/news/live/live.module.css';
import { MOST_READ_POOL, MostRead, notShown } from '@/components/news/MostRead';
import { NewsImg } from '@/components/news/NewsImg';
import { ShareBar } from '@/components/news/ShareBar';
import { RelatedStories } from '@/components/news/story/RelatedStories';
import { categoryModule, renderModule } from '@/components/news/story/StoryRail';
import s from '@/components/news/story/story.module.css';
import { TryItPanel } from '@/components/news/story/TryItPanel';
import c from '@/components/news/StoryCard.module.css';
import { Container } from '@/components/public/Container';
import { playStoreUrl } from '@/lib/metadata';
import { getSettings } from '@/lib/settings';
import { cn } from '@/lib/utils';
import { getIpos, getSnapshot } from '@/market/server';
import { getListing, getTrending } from '@/news/api';
import { getLiveBlog, getLiveList } from '@/news/live-api';
import { liveBlogJsonLd, liveIndexable, liveMetadata } from '@/news/live-seo';
import { livePath, type LiveBlog, type LiveCard } from '@/news/live-types';
import { newsPath } from '@/news/routes';
import { absolute, breadcrumbJsonLd, JsonLdScript } from '@/news/seo';
import type { NewsCard } from '@/news/types';

/** The page is redrawn at most every 30 s, and at once on the API's `live` refresh. */
export const revalidate = 30;

/** Live blogs are rendered on first visit, then cached and refreshed (ISR). */
export function generateStaticParams() {
  return [];
}

type Props = { params: Promise<{ slug: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const blog = await getLiveBlog((await params).slug);
  return blog
    ? liveMetadata(blog)
    : { title: 'Live blog not found', robots: { index: false } };
}

/** The hero's `sizes`, as on stories. */
const HERO_SIZES = '(min-width:1280px) 916px, (min-width:1024px) 71vw, 100vw';

/**
 * A live blog (/news/live/<slug>), in the story grid so it reads like the
 * rest of the newsroom: head (crumbs, LIVE, headline, summary, byline, key
 * points) · picture · the timeline of updates (LiveBlogView, which keeps
 * itself up to date in the browser) · the ONE ShareBar · end · the rail
 * (the category's market module, more live coverage, Most read) · the app
 * panel. After the grid: More in {category}.
 *
 * Every update on the first page is in the server's HTML, with its own
 * anchor, and in the LiveBlogPosting data, so search engines read the
 * coverage as it grows.
 */
export default async function LiveBlogPage({ params }: Props) {
  const blog = await getLiveBlog((await params).slug);
  if (!blog) notFound();
  const probe = { category: blog.category, stocks: [], sectors: [] };
  const [settings, snapshot, trending, live, more, ipos] = await Promise.all([
    getSettings(),
    getSnapshot(),
    getTrending(MOST_READ_POOL),
    getLiveList({ status: 'live', limit: 6 }),
    blog.category
      ? getListing({ category: blog.category.slug, limit: 12 }).catch(
          () => null,
        )
      : Promise.resolve(null),
    categoryModule(probe, null) === 'ipo' ? getIpos() : Promise.resolve(null),
  ]);
  // No story twice on the page: the stories in the blog are left out of
  // Most read, and those and Most read's out of More in {category}.
  const inBlog = [...blog.pinned, ...blog.updates].flatMap((u) =>
    u.kind === 'STORY' ? [u.story] : [],
  );
  const mostRead = notShown(trending, inBlog);
  const moreItems = notShown(more?.items ?? [], [...inBlog, ...mostRead], 4);
  const alsoLive = live.items.filter((b) => b.id !== blog.id).slice(0, 4);
  // Ads only where search engines are asked to index the page (NoAds).
  const ads = liveIndexable(blog, settings);
  const url = absolute(livePath.blog(blog.slug));
  const trail = [
    { name: 'News', href: newsPath.home() },
    { name: 'Live', href: livePath.index() },
    ...(blog.category
      ? [{ name: blog.category.name, href: newsPath.category(blog.category.slug) }]
      : []),
  ];

  return (
    <>
      <JsonLdScript
        data={[
          liveBlogJsonLd(blog, {
            logoUrl: settings.config.branding.logo?.url,
          }),
          breadcrumbJsonLd([
            { name: 'News', path: newsPath.home() },
            { name: 'Live', path: livePath.index() },
            { name: blog.title, path: livePath.blog(blog.slug) },
          ]),
        ]}
      />
      {ads ? null : <NoAds />}
      <div className={s.reading}>
        <Container>
          <article className={s.grid}>
            <LiveBlogView
              initial={blog}
              crumbs={<Breadcrumbs items={trail} />}
              headClass={s.head}
              bodyClass={s.body}
              hero={blog.image ? <LiveHero blog={blog} className={s.hero} /> : null}
              top={ads ? <AdSlot id="story-top" /> : null}
              inline={ads ? <AdSlot id="story-inline" variant="story" /> : null}
            />
            <ShareBar url={url} title={blog.title} />
            <div className={s.end}>{ads ? <AdSlot id="story-end" /> : null}</div>
            <LiveRail
              className={s.rail}
              module={renderModule(categoryModule(probe, snapshot), snapshot, ipos)}
              alsoLive={alsoLive}
              mostRead={mostRead}
              ad={ads ? <AdSlot id="story-sidebar" variant="rail" /> : undefined}
            />
            <TryItPanel playUrl={playStoreUrl(settings)} className={s.panel} />
          </article>
        </Container>
      </div>
      <RelatedStories
        related={[]}
        more={moreItems}
        category={blog.category}
        className="mt-[var(--sv-section-site)]"
      />
      <div className="h-[var(--sv-section-site)]" aria-hidden="true" />
    </>
  );
}

/** The live blog's picture: the LCP image, as a story's hero. */
function LiveHero({ blog, className }: { blog: LiveBlog; className?: string }) {
  const img = blog.image;
  if (!img) return null;
  const ratio =
    img.width && img.height ? Math.max(img.width / img.height, 1.5) : 1.5;
  return (
    <figure className={className}>
      <div
        className={s.heroMedia}
        style={{ '--sv-hero-ratio': ratio.toFixed(4) } as CSSProperties}
      >
        <NewsImg
          image={img}
          sizes={HERO_SIZES}
          priority
          className="size-full object-cover"
        />
      </div>
      {img.credit ? (
        <figcaption className={cn('t-meta text-fg-3', s.heroCaption)}>
          {img.credit}
        </figcaption>
      ) : null}
    </figure>
  );
}

/**
 * The rail, as on stories: the category's market module sticks beside the
 * timeline (gold and silver prices beside a commodities blog), then other
 * running live blogs, the sidebar ad and Most read.
 */
function LiveRail({
  module,
  alsoLive,
  mostRead,
  ad,
  className,
}: {
  module: ReactNode;
  alsoLive: LiveCard[];
  mostRead: NewsCard[];
  ad?: ReactNode;
  className?: string;
}) {
  const foot: ReactNode[] = [];
  if (alsoLive.length) {
    foot.push(
      <div key="live" className={c.railCard}>
        <h3 className={cn('t-rail-title text-fg', c.railHead)}>Also live</h3>
        <div className={cn(l.railList, 'mt-3')}>
          {alsoLive.map((b) => (
            <LiveCardItem key={b.id} blog={b} headingLevel="h3" />
          ))}
        </div>
      </div>,
    );
  }
  if (ad) foot.push(<Fragment key="ad">{ad}</Fragment>);
  if (mostRead.length) {
    foot.push(<MostRead key="most-read" title="Most read" items={mostRead} />);
  }
  if (!module && !foot.length) return null;
  return (
    <aside
      aria-label="Market data and more coverage"
      className={cn(s.rail, className)}
    >
      <div className={s.stickyZone}>
        {module ? <div className={s.sticky}>{module}</div> : null}
      </div>
      {foot.length ? <div className={s.foot}>{foot}</div> : null}
    </aside>
  );
}
