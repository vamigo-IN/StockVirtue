/**
 * Marks the page open now as taking no ads: ConsentScripts doesn't load
 * AdSense on it (Auto ads included), and every ad place on it, the news
 * layout's banner included, stays empty (AdUnit). For pages that search
 * engines are asked not to index (a story too short to stand on its own, a
 * listing with too few stories, search results): ads only go where the
 * content is worth indexing. Server or client component.
 */
export function NoAds() {
  return <span data-no-ads="" hidden />;
}
