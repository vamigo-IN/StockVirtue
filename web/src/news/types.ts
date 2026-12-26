/** Shapes of the public news API (/api/v1/news). Dates arrive as ISO strings. */

export interface NewsImage {
  url: string;
  width: number | null;
  height: number | null;
  alt: string;
  credit: string | null;
  /** Smaller WebP copies, narrowest first. */
  variants: { url: string; width: number }[];
}

export interface NewsCard {
  id: string;
  slug: string;
  title: string;
  subtitle: string | null;
  summary: string;
  publishedAt: string;
  updatedAt: string;
  readingMinutes: number;
  /** Breaking now: marked, and inside its 24 hours (news/breaking.ts). */
  isBreaking: boolean;
  /**
   * When it became breaking, while it is (null otherwise). Missing from an
   * API older than 6 Nov 2026.
   */
  breakingAt?: string | null;
  isFeatured: boolean;
  isAiGenerated: boolean;
  category: { slug: string; name: string } | null;
  author: { slug: string; name: string; avatarUrl: string | null } | null;
  image: NewsImage | null;
}

export interface NewsPage<T = NewsCard> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
}

export interface CategoryContext {
  slug: string;
  name: string;
  description: string;
  parent: { slug: string; name: string } | null;
  children: { slug: string; name: string }[];
}

export interface AuthorContext {
  slug: string;
  name: string;
  bio: string;
  avatarUrl: string | null;
  socials: Partial<
    Record<
      'twitter' | 'linkedin' | 'instagram' | 'youtube' | 'facebook' | 'website',
      string
    >
  >;
}

export interface NewsListing extends NewsPage {
  category?: CategoryContext;
  tag?: { slug: string; name: string };
  author?: AuthorContext;
  /**
   * A section page's listing (`hub=`): the categories staff picked for it,
   * in their order (`configured` false while nobody has picked, when the
   * category with the hub's own slug stands in). With exactly one, its
   * full `category` context comes too.
   */
  hub?: {
    slug: string;
    configured: boolean;
    categories: { slug: string; name: string }[];
  };
}

export interface StockListing extends NewsPage {
  stock: { symbol: string; exchange: string; name: string | null };
  /** Set when the symbol is an MCX commodity: the stories are its news
   * categories', for the app's screen of it. The website has no page for it. */
  topic?: {
    kind: 'commodity';
    label: string;
    categories: { slug: string; name: string }[];
  };
}

export interface SearchResults extends NewsPage {
  query: string;
}

/** A story's body as drawn: sanitised HTML runs and live widgets. */
export type ReaderBlock =
  | { type: 'html'; html: string }
  | import('@/components/widgets/meta').WidgetBlock;

export interface NewsArticle extends Omit<NewsCard, 'category' | 'author'> {
  firstPublishedAt: string | null;
  contentHtml: string;
  blocks?: ReaderBlock[];
  imageCaption: string | null;
  category: {
    slug: string;
    name: string;
    parent: { slug: string; name: string } | null;
  } | null;
  author: AuthorContext | null;
  tags: { slug: string; name: string }[];
  sectors: string[];
  stocks: { exchange: string; symbol: string; name: string | null }[];
  /** Who is credited; readers get names, never links to the sources. */
  sources: { name: string; note: string | null }[];
  retractedAt: string | null;
  retractionNote: string | null;
  // No correctionNote: correction notes were retired on 6 Nov 2026 (a fixed
  // story shows only its updated time). An older API may still send the
  // field; nothing reads it.
  seo: {
    title: string | null;
    description: string | null;
    canonicalUrl: string | null;
    noIndex: boolean;
    noFollow: boolean;
    image: NewsImage | null;
  };
  related: NewsCard[];
}

export type HomeSectionType =
  'breaking' | 'featured' | 'latest' | 'category' | 'trending' | 'app_promo';

export interface HomeSection {
  id: string;
  type: HomeSectionType;
  title: string;
  category?: { slug: string; name: string };
  items: NewsCard[];
}

export interface NewsCategoryNode {
  slug: string;
  name: string;
  description: string;
  children: { slug: string; name: string; description: string }[];
}

export interface NewsSitemap {
  articles: {
    slug: string;
    title: string;
    publishedAt: string;
    updatedAt: string;
    image: { url: string; alt: string } | null;
  }[];
  /**
   * `stories`: how many published stories the page lists (a section counts
   * its subsections'), for listingIndexable(). Missing from an older API.
   */
  categories: { slug: string; updatedAt: string; stories?: number }[];
  tags: { slug: string; stories?: number }[];
  authors: { slug: string; updatedAt: string; stories?: number }[];
}
