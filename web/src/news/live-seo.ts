import type { Metadata } from 'next';
import { getSettings, type SiteSettings } from '@/lib/settings';
import { SITE } from '@/lib/site';
import { livePath, updateAnchor, type LiveBlog, type LiveUpdate } from './live-types';
import { newsPath } from './routes';
import {
  absolute,
  articleHeadline,
  defaultShareImage,
  istIso,
  NEWS_NAME,
  ORGANIZATION_ID,
  RSS_TYPES,
  SHARE_SIZES,
  type ShareSize,
} from './seo';

/**
 * Search and social data for live blogs (/news/live/<slug>): the page's
 * metadata and its LiveBlogPosting structured data, the markup Google and
 * Bing read for a "LIVE" label on a running blog. Each update on the page
 * is a BlogPosting with its own address (the update's anchor).
 */

/** Bylines that are the newsroom itself (seo.tsx keeps the same list). */
const ORGANISATION_BYLINES = new Set(['news-desk']);

/** Whether search engines may index the site at all (Site settings). */
const siteIndexable = (s: SiteSettings) => !s.config.search.noindex;

/** Whether a live blog is indexed, which is also where it may carry ads. */
export function liveIndexable(blog: LiveBlog, s: SiteSettings): boolean {
  return !blog.seo.noIndex && siteIndexable(s);
}

/** A live blog's picture cropped for search and social (see its image route). */
export const liveImage = (slug: string, size: ShareSize) =>
  absolute(`${livePath.blog(encodeURIComponent(slug))}/image/${size}`);

/**
 * The page title: the editor's SEO title, or the headline with "LIVE:" in
 * front while it runs (unless the headline already says live).
 */
export function liveTitle(blog: LiveBlog): string {
  if (blog.seo.title) return blog.seo.title;
  return blog.isLive && !/\blive\b/i.test(blog.title)
    ? `LIVE: ${blog.title}`
    : blog.title;
}

const liveDescription = (blog: LiveBlog) =>
  blog.seo.description || blog.summary || blog.keyPoints[0] || undefined;

export async function liveMetadata(blog: LiveBlog): Promise<Metadata> {
  const settings = await getSettings();
  const title = liveTitle(blog);
  const description = liveDescription(blog);
  const canonical = absolute(livePath.blog(blog.slug));
  const og = blog.image
    ? {
        url: liveImage(blog.slug, 'og.jpg'),
        width: 1200,
        height: 630,
        alt: blog.image.alt || blog.title,
        type: 'image/jpeg',
      }
    : defaultShareImage(settings);
  const index = liveIndexable(blog, settings);
  const follow = siteIndexable(settings);
  const authorUrl = blog.author
    ? absolute(newsPath.author(blog.author.slug))
    : undefined;
  return {
    title,
    description,
    alternates: { canonical, types: RSS_TYPES },
    robots: {
      index,
      follow,
      googleBot: { index, follow, 'max-image-preview': 'large' },
    },
    authors: blog.author
      ? [{ name: blog.author.name, url: authorUrl }]
      : undefined,
    openGraph: {
      type: 'article',
      url: canonical,
      siteName: NEWS_NAME,
      locale: 'en_IN',
      title,
      description,
      publishedTime: blog.publishedAt ?? undefined,
      modifiedTime: blog.lastUpdateAt ?? blog.updatedAt,
      section: blog.category?.name,
      authors: authorUrl ? [authorUrl] : undefined,
      images: [og],
    },
    twitter: {
      card: 'summary_large_image',
      site: settings.config.search.twitterHandle || SITE.twitter,
      title,
      description,
      images: [{ url: og.url, alt: og.alt }],
    },
  };
}

/**
 * When the coverage is planned to end. A running blog with no end set (one
 * that runs for months or years) says the end of today, India time, so the
 * page never claims coverage that has stopped; the next crawl moves it on.
 */
function coverageEnd(blog: LiveBlog, now: Date): string | undefined {
  if (blog.endsAt) return istIso(blog.endsAt);
  if (!blog.isLive) return istIso(blog.lastUpdateAt ?? blog.updatedAt);
  const ist = new Date(now.getTime() + 330 * 60_000);
  const day = ist.toISOString().slice(0, 10);
  return `${day}T23:59:59+05:30`;
}

/** One update as a BlogPosting: its own address, headline, time and text. */
function updateJsonLd(blog: LiveBlog, u: LiveUpdate, author: object) {
  const url = `${absolute(livePath.blog(blog.slug))}#${updateAnchor(u.id)}`;
  if (u.kind === 'STORY') {
    return {
      '@type': 'BlogPosting',
      '@id': url,
      url: absolute(newsPath.article(u.story.slug)),
      headline: articleHeadline(u.title || u.story.title),
      datePublished: istIso(u.publishedAt),
      articleBody: u.story.summary || u.story.title,
      author,
    };
  }
  const text = u.text.trim();
  return {
    '@type': 'BlogPosting',
    '@id': url,
    url,
    headline: articleHeadline(u.title || text || blog.title),
    datePublished: istIso(u.publishedAt),
    dateModified: istIso(u.editedAt ?? u.publishedAt),
    articleBody: text || u.title || undefined,
    author,
  };
}

/**
 * LiveBlogPosting structured data, matching what the page shows: the
 * headline, the summary, the picture in Google's three article shapes, the
 * coverage times, the byline, the publisher (the home page's
 * NewsMediaOrganization by @id, as on stories) and the updates on the page,
 * newest first.
 */
export function liveBlogJsonLd(
  blog: LiveBlog,
  opts: { logoUrl?: string | null; now?: Date } = {},
) {
  const url = absolute(livePath.blog(blog.slug));
  const author = blog.author
    ? {
        '@type': ORGANISATION_BYLINES.has(blog.author.slug)
          ? 'Organization'
          : 'Person',
        name: blog.author.name,
        url: absolute(newsPath.author(blog.author.slug)),
      }
    : {
        '@type': 'Organization',
        name: `${SITE.name} News Desk`,
        url: SITE.url,
      };
  const updates = [...blog.pinned, ...blog.updates].sort(
    (a, b) =>
      new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime(),
  );
  return {
    '@context': 'https://schema.org',
    '@type': 'LiveBlogPosting',
    '@id': url,
    headline: articleHeadline(blog.title),
    description: liveDescription(blog),
    image: blog.image
      ? (['16x9.jpg', '4x3.jpg', '1x1.jpg'] as const).map((size) => ({
          '@type': 'ImageObject',
          url: liveImage(blog.slug, size),
          width: SHARE_SIZES[size].width,
          height: SHARE_SIZES[size].height,
        }))
      : undefined,
    datePublished: istIso(blog.publishedAt),
    dateModified: istIso(blog.lastUpdateAt ?? blog.updatedAt),
    coverageStartTime: istIso(blog.startsAt ?? blog.publishedAt),
    coverageEndTime: coverageEnd(blog, opts.now ?? new Date()),
    author: [author],
    publisher: {
      '@type': 'NewsMediaOrganization',
      '@id': ORGANIZATION_ID,
      name: SITE.name,
      url: SITE.url,
      logo: {
        '@type': 'ImageObject',
        url: opts.logoUrl || `${SITE.url}/logo.png`,
      },
    },
    mainEntityOfPage: { '@type': 'WebPage', '@id': url },
    url,
    articleSection: blog.category?.name,
    liveBlogUpdate: updates.map((u) => updateJsonLd(blog, u, author)),
    isAccessibleForFree: true,
    inLanguage: 'en-IN',
  };
}
