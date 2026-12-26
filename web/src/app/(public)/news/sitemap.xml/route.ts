import { getSettings } from '@/lib/settings';
import { getSitemap } from '@/news/api';
import { getLiveSitemap } from '@/news/live-api';
import { livePath } from '@/news/live-types';
import { newsPath } from '@/news/routes';
import { absolute, listingIndexable, MIN_INDEXED_STORIES } from '@/news/seo';
import { escapeXml, xmlResponse } from '@/news/xml';

/**
 * Every indexable news address. Refreshed with the news pages, so a publish,
 * edit or takedown reaches it within seconds (tag "news", 30 s fallback).
 * Categories, tags and authors with too few stories to index are left out,
 * by the rule their pages use for robots (listingIndexable), and each kind
 * can be switched off in Settings › Search. Live blogs (tag "live") are
 * listed when the API calls them indexable, with their newest update as
 * lastmod, and /news/live when there is at least one.
 */
export const dynamic = 'force-static';
export const revalidate = 30;

function url(loc: string, opts: { lastmod?: string; image?: string } = {}) {
  return [
    '<url>',
    `<loc>${escapeXml(loc)}</loc>`,
    opts.lastmod
      ? `<lastmod>${new Date(opts.lastmod).toISOString()}</lastmod>`
      : '',
    opts.image
      ? `<image:image><image:loc>${escapeXml(opts.image)}</image:loc></image:image>`
      : '',
    '</url>',
  ].join('');
}

/** A page the sitemap may list; an older API sends no counts, so keep it. */
const indexable =
  (kind: keyof typeof MIN_INDEXED_STORIES) => (x: { stories?: number }) =>
    x.stories === undefined || listingIndexable(kind, x.stories);

export async function GET() {
  const [map, live, settings] = await Promise.all([
    getSitemap(),
    getLiveSitemap(),
    getSettings(),
  ]);
  const { search } = settings.config;
  const liveLastmod = (b: (typeof live.blogs)[number]) =>
    b.lastUpdateAt ?? b.updatedAt;
  const newestLive = live.blogs
    .map(liveLastmod)
    .sort()
    .at(-1);
  const newest = map.articles[0]?.updatedAt;
  const categories = search.sitemapCategories ? map.categories : [];
  const tags = search.sitemapTags ? map.tags : [];
  const authors = search.sitemapAuthors ? map.authors : [];
  const entries = [
    url(absolute(newsPath.home()), { lastmod: newest }),
    url(absolute(newsPath.latest()), { lastmod: newest }),
    ...(live.blogs.length
      ? [url(absolute(livePath.index()), { lastmod: newestLive })]
      : []),
    ...live.blogs.map((b) =>
      url(absolute(livePath.blog(b.slug)), {
        lastmod: liveLastmod(b),
        image: b.image?.url,
      }),
    ),
    ...categories
      .filter(indexable('category'))
      .map((c) =>
        url(absolute(newsPath.category(c.slug)), { lastmod: c.updatedAt }),
      ),
    ...tags
      .filter(indexable('tag'))
      .map((t) => url(absolute(newsPath.tag(t.slug)))),
    ...authors
      .filter(indexable('author'))
      .map((a) =>
        url(absolute(newsPath.author(a.slug)), { lastmod: a.updatedAt }),
      ),
    ...map.articles.map((a) =>
      url(absolute(newsPath.article(a.slug)), {
        lastmod: a.updatedAt,
        image: a.image?.url,
      }),
    ),
  ];
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entries.join('\n')}
</urlset>`;
  return xmlResponse(xml);
}
