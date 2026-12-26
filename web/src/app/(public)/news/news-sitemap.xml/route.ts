import { getSettings } from '@/lib/settings';
import { getSitemap } from '@/news/api';
import { getLiveSitemap } from '@/news/live-api';
import { livePath } from '@/news/live-types';
import { newsPath } from '@/news/routes';
import { absolute, NEWS_NAME } from '@/news/seo';
import { escapeXml, xmlResponse } from '@/news/xml';

/**
 * Google News sitemap: stories from the last two days, at most 1,000, and
 * live blogs first published in that time (a blog that runs for weeks keeps
 * its first publication date, as Google asks: it is listed for two days).
 */
export const dynamic = 'force-static';
export const revalidate = 30;

const WINDOW_MS = 48 * 3600_000;

export async function GET() {
  const [map, live, settings] = await Promise.all([
    getSitemap(),
    getLiveSitemap(),
    getSettings(),
  ]);
  // Switched off under Site settings → Search & indexing.
  if (!settings.config.search.googleNewsSitemap) {
    return new Response('Not found', { status: 404 });
  }
  const since = Date.now() - WINDOW_MS;
  const recentLive = live.blogs.flatMap((b) =>
    b.publishedAt && new Date(b.publishedAt).getTime() >= since
      ? [{ path: livePath.blog(b.slug), title: b.title, publishedAt: b.publishedAt }]
      : [],
  );
  const recent = [
    ...recentLive,
    ...map.articles
      .filter((a) => new Date(a.publishedAt).getTime() >= since)
      .map((a) => ({
        path: newsPath.article(a.slug),
        title: a.title,
        publishedAt: a.publishedAt,
      })),
  ].slice(0, 1000);
  const entries = recent.map((a) =>
    [
      '<url>',
      `<loc>${escapeXml(absolute(a.path))}</loc>`,
      '<news:news>',
      '<news:publication>',
      `<news:name>${escapeXml(NEWS_NAME)}</news:name>`,
      '<news:language>en</news:language>',
      '</news:publication>',
      `<news:publication_date>${new Date(a.publishedAt).toISOString()}</news:publication_date>`,
      `<news:title>${escapeXml(a.title)}</news:title>`,
      '</news:news>',
      '</url>',
    ].join(''),
  );
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:news="http://www.google.com/schemas/sitemap-news/0.9">
${entries.join('\n')}
</urlset>`;
  return xmlResponse(xml);
}
