/**
 * The ad places on the news pages (owner, 2 Dec 2026), mirrored from the
 * API's backend/src/site/ad-placements.ts: their ids, what staff call them
 * and where they sit. Pure data, safe for server, browser and portal.
 *
 * Ads go on the news pages only (the owner's rule since 6 Nov 2026), so
 * every place is on /news or a page under it, except the home-* places:
 * the home page takes ads while it is the news home page (owner, 14 Dec
 * 2026; Settings › Advertising › Home page). A place shows an ad only when
 * staff switched it on with an ad (portal › Ads); otherwise it renders an
 * empty, hidden marker that `#ad-places` outlines on the live site.
 */

export const AD_PLACEMENT_IDS = [
  'news-top',
  'front-top',
  'front-middle',
  'listing-top',
  'listing-inline',
  'listing-sidebar',
  'story-top',
  'story-inline',
  'story-end',
  'story-sidebar',
  'home-top',
  'home-middle',
  'home-sidebar',
  'home-bottom',
] as const;
export type AdPlacementId = (typeof AD_PLACEMENT_IDS)[number];

export type AdDevice = 'all' | 'desktop' | 'mobile';
export type AdsenseFormat = 'auto' | 'horizontal' | 'rectangle' | 'vertical' | 'in-article';

export type AdCreative =
  | { type: 'adsense'; slot: string; format: AdsenseFormat }
  | {
      type: 'image';
      imageUrl: string;
      alt: string;
      link: string;
      width: number | null;
      height: number | null;
    }
  | {
      type: 'video';
      videoUrl: string;
      posterUrl: string;
      link: string;
      width: number | null;
      height: number | null;
    }
  | { type: 'embed'; url: string; height: number }
  | { type: 'html'; code: string; height: number };

export type AdType = AdCreative['type'];

/** A place that shows an ad, as GET /api/site/ads serves it. */
export interface LiveAd {
  id: AdPlacementId;
  device: AdDevice;
  creative: AdCreative;
}

/** A place as staff edit it (GET /api/v1/staff/site/config/ad-placements). */
export interface AdPlacement {
  id: AdPlacementId;
  enabled: boolean;
  device: AdDevice;
  note: string;
  creative: AdCreative | null;
}

export type AdPageGroup = 'all' | 'front' | 'listing' | 'story' | 'home';

export interface AdPlaceInfo {
  id: AdPlacementId;
  group: AdPageGroup;
  /** Short name in the portal and on the site's markers. */
  label: string;
  /** Where exactly it sits. */
  where: string;
  /** The sizes that suit it. */
  sizes: string;
}

export const AD_GROUPS: { id: AdPageGroup; title: string; example: string }[] = [
  { id: 'all', title: 'Every news page', example: '/news' },
  { id: 'front', title: 'News home', example: '/news' },
  { id: 'listing', title: 'Section and category pages', example: '/news/markets' },
  { id: 'story', title: 'Story pages', example: '/news/latest' },
  { id: 'home', title: 'Home page (while it is the news home page)', example: '/' },
];

export const AD_PLACES: readonly AdPlaceInfo[] = [
  {
    id: 'news-top',
    group: 'all',
    label: 'Top banner',
    where: 'Under the header and the price ticker, on every news page.',
    sizes: '728×90 or 970×90 on computers; 320×100 or 320×50 on phones.',
  },
  {
    id: 'front-top',
    group: 'front',
    label: 'After the top stories',
    where: 'Between the first and second sections of the news home.',
    sizes: '970×250 or 728×90; 300×250 on phones.',
  },
  {
    id: 'front-middle',
    group: 'front',
    label: 'Middle of the news home',
    where: 'After the third section of the news home.',
    sizes: '970×250 or 728×90; 300×250 on phones.',
  },
  {
    id: 'listing-top',
    group: 'listing',
    label: 'After the lead story',
    where: 'Under the first story on section (Markets, IPOs…), category, tag, author and search pages.',
    sizes: '728×90; 300×250 or 320×100 on phones.',
  },
  {
    id: 'listing-inline',
    group: 'listing',
    label: 'In the list',
    where: 'After the sixth story in the list.',
    sizes: '728×90; 300×250 on phones.',
  },
  {
    id: 'listing-sidebar',
    group: 'listing',
    label: 'Sidebar',
    where: 'Above “Most read” beside the list (after the list on phones).',
    sizes: '300×250 or 300×600.',
  },
  {
    id: 'story-top',
    group: 'story',
    label: 'Under the picture',
    where: 'Between the story’s picture and its text.',
    sizes: '728×90; 300×250 or 320×100 on phones.',
  },
  {
    id: 'story-inline',
    group: 'story',
    label: 'In the story',
    where: 'After the third paragraph of the story (stories with at least four).',
    sizes: '300×250, 336×280 or AdSense “In-article”.',
  },
  {
    id: 'story-end',
    group: 'story',
    label: 'End of the story',
    where: 'After the story’s text, before its sources and tags.',
    sizes: '728×90 or 300×250.',
  },
  {
    id: 'story-sidebar',
    group: 'story',
    label: 'Sidebar',
    where: 'In the column beside the story, above “Most read” (after the story on phones).',
    sizes: '300×250 or 300×600.',
  },
  {
    id: 'home-top',
    group: 'home',
    label: 'Home: top banner',
    where: 'Under the header and the price ticker of the news home page.',
    sizes: '728×90 or 970×90 on computers; 320×100 or 320×50 on phones.',
  },
  {
    id: 'home-middle',
    group: 'home',
    label: 'Home: after the top stories',
    where: 'Between the top stories and the markets of the news home page.',
    sizes: '970×250 or 728×90; 300×250 on phones.',
  },
  {
    id: 'home-sidebar',
    group: 'home',
    label: 'Home: sidebar',
    where: 'In the right-hand column of the news home page, above “Most read” (lower down on phones).',
    sizes: '300×250 or 300×600.',
  },
  {
    id: 'home-bottom',
    group: 'home',
    label: 'Home: before the lessons',
    where: 'Between the section stories and the Academy lessons of the news home page.',
    sizes: '970×250 or 728×90; 300×250 on phones.',
  },
];

export const placeInfo = (id: AdPlacementId): AdPlaceInfo =>
  AD_PLACES.find((p) => p.id === id) as AdPlaceInfo;

export const isPlacementId = (v: unknown): v is AdPlacementId =>
  typeof v === 'string' && (AD_PLACEMENT_IDS as readonly string[]).includes(v);

/** The words over every ad (a reader always knows it is one). */
export const AD_LABEL = 'Advertisement';

/** The phone/computer split for `device` (the site's tablet breakpoint). */
export const DESKTOP_QUERY = '(min-width: 768px)';

/** The live site's marker mode: open a news page with this hash. */
export const AD_PLACES_HASH = '#ad-places';
