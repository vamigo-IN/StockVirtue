/**
 * Addresses of the Academy on the website. A lesson's id uses underscores
 * ("what_is_stock", fixed in the admin console); its address uses hyphens
 * (/academy/what-is-stock), which ids never contain, so each maps back.
 */
export const academyPath = {
  home: () => '/academy',
  lesson: (id: string) => `/academy/${id.replace(/_/g, '-')}`,
  module: (id: string) => `/academy#${id.replace(/_/g, '-')}`,
};

/** The lesson id an address's slug names, or null when it can't be one. */
export function lessonIdFromSlug(slug: string): string | null {
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(slug) || slug.includes('_')) return null;
  return slug.replace(/-/g, '_');
}

/** Lessons shorter than this aren't indexed (the news site's 300-word rule; seo.tsx). */
export const MIN_INDEXED_WORDS = 300;
