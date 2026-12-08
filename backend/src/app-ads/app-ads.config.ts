/**
 * Google AdMob in the StockVirtue app (owner, 8 Dec 2026): three formats
 * (banner, native advanced, rewarded), with every setting and ad unit id
 * managed in the admin console (api.stockvirtue.com/admin/ads). One
 * `site_config` row holds them, versioned; each save is in the admin audit
 * log. The app reads them from GET /api/app/ads once signed in.
 *
 * The ad places are fixed in the app's screens, and the ids here must match
 * the app's (mobile/lib/features/ads/ad_places.dart). AdMob policy shaped the
 * list: no ads on sign-in, legal or form screens, next to order buttons or
 * quiz answers, beside the keyboard, or around third-party web pages
 * (see NO_AD_SCREENS); inline ads keep their distance from tappable rows.
 */

export const APP_ADS_KEY = 'app.ads';

/** The path AdMob calls with rewarded-ad confirmations (AppAdsController). */
export const SSV_PATH = '/api/app/ads/ssv';

/**
 * The full callback URL to paste into AdMob, on the API's public address
 * (API_PUBLIC_URL, as media links use; blank means api.stockvirtue.com).
 */
export function ssvCallbackUrl(apiPublicUrl?: string): string {
  const base = (apiPublicUrl || 'https://api.stockvirtue.com')
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api$/, '');
  return `${base}${SSV_PATH}`;
}

export type AdFormat = 'banner' | 'native' | 'off';

/** inline: inside the screen's scrolling content; bottom: anchored under it. */
export type AdPlaceKind = 'inline' | 'bottom';

export interface AdPlace {
  id: string;
  screen: string;
  where: string;
  kind: AdPlaceKind;
  formats: readonly AdFormat[];
  default: AdFormat;
}

const INLINE: readonly AdFormat[] = ['banner', 'native', 'off'];
const BOTTOM: readonly AdFormat[] = ['banner', 'off'];

function inline(
  id: string,
  screen: string,
  where: string,
  def: AdFormat,
): AdPlace {
  return { id, screen, where, kind: 'inline', formats: INLINE, default: def };
}

function bottom(id: string, screen: string): AdPlace {
  return {
    id,
    screen,
    where: 'Banner along the bottom of the screen',
    kind: 'bottom',
    formats: BOTTOM,
    default: 'banner',
  };
}

export const AD_PLACES: readonly AdPlace[] = [
  inline(
    'home_news',
    'Home',
    'In the market news, after a few stories',
    'banner',
  ),
  inline('home_ipo', 'Home', 'Above IPO watch', 'banner'),
  inline('portfolio_cash', 'Portfolio', 'Below the cash balance', 'banner'),
  inline('portfolio_end', 'Portfolio', 'After the holdings list', 'native'),
  inline(
    'orders_list',
    'Orders',
    'In the orders list, after a few orders',
    'native',
  ),
  inline('rooms', 'Rooms', 'Below your rooms', 'banner'),
  inline(
    'stock',
    'Stock page',
    'Below the key numbers (the Buy/Sell bar stays clear)',
    'banner',
  ),
  inline('watchlist', 'Watchlist', 'After the watchlist’s stocks', 'banner'),
  inline(
    'story_inline',
    'News story',
    'Between the story’s paragraphs (spacing below)',
    'native',
  ),
  inline(
    'news_list',
    'All news',
    'Between the stories in the list (spacing below)',
    'native',
  ),
  bottom('story', 'News story'),
  bottom('news', 'All news'),
  bottom('ipo', 'IPOs'),
  bottom('indices', 'Indices'),
  bottom('commodities', 'Commodities'),
  bottom('scanners', 'Scanners'),
  bottom('market_calendar', 'Market calendar'),
  bottom('fno', 'F&O'),
  bottom('option_chain', 'Option chain'),
  bottom('leaderboard', 'Leaderboard'),
  bottom('room', 'Room page'),
  bottom('academy', 'Trading Academy'),
  bottom('achievements', 'Achievements'),
  bottom('glossary', 'Glossary'),
  bottom('notifications', 'Notifications'),
  bottom('trade_summary', 'Daily trade summary'),
  bottom('portfolio_history', 'Portfolio history'),
  bottom('analytics', 'Portfolio analytics'),
  bottom('sector_heatmap', 'Sector heatmap'),
  bottom('profile', 'Profile'),
];

export const AD_PLACE_IDS = AD_PLACES.map((p) => p.id);

/** Screens that never show an ad, and why (shown on the admin page). */
export const NO_AD_SCREENS: readonly { screens: string; why: string }[] = [
  {
    screens: 'Sign-in, sign-up, phone code, password reset, welcome slides',
    why: 'AdMob does not allow ads on screens without content, such as sign-in.',
  },
  {
    screens:
      'Privacy notice, privacy settings, delete account, complete profile',
    why: 'Legal and account forms.',
  },
  {
    screens: 'Buy/sell tickets, basket, modify order, strategy builder',
    why: 'An ad next to order buttons invites accidental taps, which AdMob forbids.',
  },
  {
    screens: 'Lesson reader and quiz',
    why: 'Answer and Next buttons sit where a banner would go; the Academy uses rewarded ads instead.',
  },
  {
    screens: 'Search',
    why: 'A banner beside the keyboard invites accidental taps.',
  },
  {
    screens: 'Headline articles from other websites',
    why: 'AdMob does not allow ads around web content the app does not own.',
  },
  {
    screens: 'Full-screen chart, settings',
    why: 'Full-screen tool and a settings menu.',
  },
];

export type MaxRating = 'G' | 'PG' | 'T' | 'MA';
export const MAX_RATINGS: readonly MaxRating[] = ['G', 'PG', 'T', 'MA'];

export type RewardVerify = 'app' | 'ssv';

export interface UnitIds {
  banner: string;
  native: string;
  rewarded: string;
}

export interface RewardSettings {
  /** Bonus for passing a lesson's quick quiz, in rupees. 0 turns it off. */
  lessonBonus: number;
  /** Claiming the bonus needs a rewarded ad (when ads are on). */
  rewardedAds: boolean;
  /**
   * Who confirms the ad was watched: the app ("app"), or AdMob's signed
   * server-side verification callback ("ssv"), which needs the callback URL
   * set on the rewarded ad unit in AdMob.
   */
  verify: RewardVerify;
  /** When no ad can be shown, pay the bonus anyway. */
  noAdFallback: boolean;
  /** After a failed quiz, offer a rewarded ad to try again straight away. */
  retryWithAd: boolean;
}

export interface AppAdsSettings {
  /** Master switch: no ad shows anywhere while off. */
  enabled: boolean;
  /** Show Google's demo ads instead of the real ad units. */
  testMode: boolean;
  /** Personalised ads; off means non-personalised ads only. */
  personalised: boolean;
  maxRating: MaxRating;
  units: { android: UnitIds; ios: UnitIds };
  places: Record<string, AdFormat>;
  /** Home: the news banner goes after this many stories. */
  newsAfter: number;
  /** Orders: the list's ad goes after this many orders. */
  ordersAfter: number;
  /**
   * News story: an in-story ad (place story_inline) after every this many
   * paragraphs. The app places them only between paragraphs and headings
   * (never beside a picture, table or market widget), and never last.
   */
  storyEvery: number;
  /** News story: the most in-story ads one story shows. */
  storyMax: number;
  /**
   * All news: an ad (place news_list) after every this many stories. The
   * app never puts one last in the list, and moves one that would sit
   * against the Official updates block a story further down.
   */
  newsListEvery: number;
  rewards: RewardSettings;
}

export const LIMITS = {
  newsAfter: { min: 1, max: 10 },
  ordersAfter: { min: 1, max: 20 },
  storyEvery: { min: 2, max: 10 },
  storyMax: { min: 1, max: 3 },
  newsListEvery: { min: 3, max: 20 },
  lessonBonus: { min: 0, max: 100_000 },
} as const;

/** An AdMob ad unit id: ca-app-pub-<16 digits>/<10 digits>. */
export const UNIT_ID_RE = /^ca-app-pub-\d{16}\/\d{10}$/;

const UNIT_FORMATS = ['banner', 'native', 'rewarded'] as const;
const PLATFORMS = ['android', 'ios'] as const;

export function defaultSettings(): AppAdsSettings {
  return {
    // Off until the owner has set the ad units up.
    enabled: false,
    testMode: true,
    // Non-personalised until the privacy notice covers advertising.
    personalised: false,
    maxRating: 'PG',
    units: {
      android: { banner: '', native: '', rewarded: '' },
      ios: { banner: '', native: '', rewarded: '' },
    },
    places: Object.fromEntries(AD_PLACES.map((p) => [p.id, p.default])),
    newsAfter: 3,
    ordersAfter: 4,
    // The owner asked for two or three ads in a story (8 Dec 2026): one in
    // a story of 4–6 paragraphs, two in 7–9, three in 10 or more.
    storyEvery: 3,
    storyMax: 3,
    // Native ads between the All news stories (owner, 8 Dec 2026): one after
    // every five stories, so two in the first page of 12.
    newsListEvery: 5,
    rewards: {
      lessonBonus: 10_000,
      rewardedAds: true,
      verify: 'app',
      noAdFallback: true,
      retryWithAd: true,
    },
  };
}

function obj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : {};
}

function bool(v: unknown, fallback: boolean): boolean {
  return typeof v === 'boolean' ? v : fallback;
}

function int(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
    ? v
    : fallback;
}

function unit(v: unknown): string {
  return typeof v === 'string' && UNIT_ID_RE.test(v) ? v : '';
}

function placeFormat(place: AdPlace, v: unknown): AdFormat {
  return typeof v === 'string' && place.formats.includes(v as AdFormat)
    ? (v as AdFormat)
    : place.default;
}

/**
 * The stored row, read tolerantly: anything missing or malformed falls back
 * to its default, so a new place or setting needs no migration.
 */
export function parseSettings(raw: unknown): AppAdsSettings {
  const d = defaultSettings();
  const r = obj(raw);
  const units = obj(r.units);
  const places = obj(r.places);
  const rewards = obj(r.rewards);
  return {
    enabled: bool(r.enabled, d.enabled),
    testMode: bool(r.testMode, d.testMode),
    personalised: bool(r.personalised, d.personalised),
    maxRating: MAX_RATINGS.includes(r.maxRating as MaxRating)
      ? (r.maxRating as MaxRating)
      : d.maxRating,
    units: {
      android: parseUnits(units.android),
      ios: parseUnits(units.ios),
    },
    places: Object.fromEntries(
      AD_PLACES.map((p) => [p.id, placeFormat(p, places[p.id])]),
    ),
    newsAfter: int(
      r.newsAfter,
      d.newsAfter,
      LIMITS.newsAfter.min,
      LIMITS.newsAfter.max,
    ),
    ordersAfter: int(
      r.ordersAfter,
      d.ordersAfter,
      LIMITS.ordersAfter.min,
      LIMITS.ordersAfter.max,
    ),
    storyEvery: int(
      r.storyEvery,
      d.storyEvery,
      LIMITS.storyEvery.min,
      LIMITS.storyEvery.max,
    ),
    storyMax: int(
      r.storyMax,
      d.storyMax,
      LIMITS.storyMax.min,
      LIMITS.storyMax.max,
    ),
    newsListEvery: int(
      r.newsListEvery,
      d.newsListEvery,
      LIMITS.newsListEvery.min,
      LIMITS.newsListEvery.max,
    ),
    rewards: {
      lessonBonus: int(
        rewards.lessonBonus,
        d.rewards.lessonBonus,
        LIMITS.lessonBonus.min,
        LIMITS.lessonBonus.max,
      ),
      rewardedAds: bool(rewards.rewardedAds, d.rewards.rewardedAds),
      verify: rewards.verify === 'ssv' ? 'ssv' : 'app',
      noAdFallback: bool(rewards.noAdFallback, d.rewards.noAdFallback),
      retryWithAd: bool(rewards.retryWithAd, d.rewards.retryWithAd),
    },
  };
}

function parseUnits(v: unknown): UnitIds {
  const u = obj(v);
  return {
    banner: unit(u.banner),
    native: unit(u.native),
    rewarded: unit(u.rewarded),
  };
}

export interface FormProblem {
  field: string;
  message: string;
}

/**
 * The admin page's form (urlencoded strings; ticked checkboxes are present,
 * unticked ones absent) as settings. Problems name the field and say what is
 * wrong; the settings returned keep the person's input where it was valid.
 */
export function settingsFromForm(form: Record<string, unknown>): {
  settings: AppAdsSettings;
  problems: FormProblem[];
  /** Unit ids as typed, for redrawing the form after a problem. */
  typedUnits: Record<string, string>;
} {
  const problems: FormProblem[] = [];
  const text = (k: string) => {
    const v = form[k];
    return typeof v === 'string' ? v.trim() : '';
  };
  const ticked = (k: string) => form[k] === 'on' || form[k] === 'true';
  const number = (
    k: string,
    label: string,
    min: number,
    max: number,
    fallback: number,
  ) => {
    const raw = text(k).replace(/[,₹\s]/g, '');
    const n = Number(raw);
    if (!raw || !Number.isInteger(n) || n < min || n > max) {
      problems.push({
        field: k,
        message: `${label} must be a whole number from ${min.toLocaleString('en-IN')} to ${max.toLocaleString('en-IN')}.`,
      });
      return fallback;
    }
    return n;
  };
  const d = defaultSettings();
  const typedUnits: Record<string, string> = {};
  const units = { android: { ...d.units.android }, ios: { ...d.units.ios } };
  for (const platform of PLATFORMS) {
    for (const format of UNIT_FORMATS) {
      const key = `unit_${platform}_${format}`;
      const v = text(key);
      typedUnits[key] = v;
      if (v && !UNIT_ID_RE.test(v)) {
        problems.push({
          field: key,
          message: `The ${platform === 'ios' ? 'iOS' : 'Android'} ${format} ad unit id should look like ca-app-pub-1234567890123456/1234567890.`,
        });
      } else {
        units[platform][format] = v;
      }
    }
  }
  const places: Record<string, AdFormat> = {};
  for (const place of AD_PLACES) {
    const v = text(`place_${place.id}`);
    if (!place.formats.includes(v as AdFormat)) {
      problems.push({
        field: `place_${place.id}`,
        message: `Pick an ad for ${place.screen} (${place.where.toLowerCase()}).`,
      });
      places[place.id] = place.default;
    } else {
      places[place.id] = v as AdFormat;
    }
  }
  const rating = text('maxRating');
  if (!MAX_RATINGS.includes(rating as MaxRating)) {
    problems.push({
      field: 'maxRating',
      message: 'Pick a maximum ad content rating.',
    });
  }
  const verify = text('verify');
  if (verify !== 'app' && verify !== 'ssv') {
    problems.push({
      field: 'verify',
      message: 'Pick how rewarded ads are confirmed.',
    });
  }
  const settings: AppAdsSettings = {
    enabled: ticked('enabled'),
    testMode: ticked('testMode'),
    personalised: ticked('personalised'),
    maxRating: MAX_RATINGS.includes(rating as MaxRating)
      ? (rating as MaxRating)
      : d.maxRating,
    units,
    places,
    newsAfter: number(
      'newsAfter',
      'News ad position',
      LIMITS.newsAfter.min,
      LIMITS.newsAfter.max,
      d.newsAfter,
    ),
    ordersAfter: number(
      'ordersAfter',
      'Orders ad position',
      LIMITS.ordersAfter.min,
      LIMITS.ordersAfter.max,
      d.ordersAfter,
    ),
    storyEvery: number(
      'storyEvery',
      'Paragraphs between story ads',
      LIMITS.storyEvery.min,
      LIMITS.storyEvery.max,
      d.storyEvery,
    ),
    storyMax: number(
      'storyMax',
      'Ads per story',
      LIMITS.storyMax.min,
      LIMITS.storyMax.max,
      d.storyMax,
    ),
    newsListEvery: number(
      'newsListEvery',
      'Stories between All news ads',
      LIMITS.newsListEvery.min,
      LIMITS.newsListEvery.max,
      d.newsListEvery,
    ),
    rewards: {
      lessonBonus: number(
        'lessonBonus',
        'The lesson bonus',
        LIMITS.lessonBonus.min,
        LIMITS.lessonBonus.max,
        d.rewards.lessonBonus,
      ),
      rewardedAds: ticked('rewardedAds'),
      verify: verify === 'ssv' ? 'ssv' : 'app',
      noAdFallback: ticked('noAdFallback'),
      retryWithAd: ticked('retryWithAd'),
    },
  };
  return { settings, problems, typedUnits };
}

/** True when claiming a bonus needs a rewarded ad. */
export function rewardNeedsAd(s: AppAdsSettings): boolean {
  return s.enabled && s.rewards.rewardedAds;
}

/** What the app reads (GET /api/app/ads). Unit ids aren't secret: they ship in every app. */
export function appView(s: AppAdsSettings) {
  return {
    enabled: s.enabled,
    testMode: s.testMode,
    personalised: s.personalised,
    maxRating: s.maxRating,
    units: s.units,
    places: s.places,
    newsAfter: s.newsAfter,
    ordersAfter: s.ordersAfter,
    storyEvery: s.storyEvery,
    storyMax: s.storyMax,
    newsListEvery: s.newsListEvery,
    rewards: {
      lessonBonus: s.rewards.lessonBonus,
      needsAd: rewardNeedsAd(s),
      verify: s.rewards.verify,
      noAdFallback: s.rewards.noAdFallback,
      retryWithAd: rewardNeedsAd(s) && s.rewards.retryWithAd,
    },
  };
}

function shown(v: unknown): string {
  if (typeof v === 'boolean') return v ? 'on' : 'off';
  return v === '' ? '(empty)' : String(v);
}

/** What a save changed, for the admin audit log ("enabled: off → on; …"). */
export function settingsChanges(
  before: AppAdsSettings,
  after: AppAdsSettings,
): string {
  const out: string[] = [];
  const diff = (label: string, a: unknown, b: unknown) => {
    if (a !== b) out.push(`${label}: ${shown(a)} → ${shown(b)}`);
  };
  diff('enabled', before.enabled, after.enabled);
  diff('testMode', before.testMode, after.testMode);
  diff('personalised', before.personalised, after.personalised);
  diff('maxRating', before.maxRating, after.maxRating);
  for (const platform of PLATFORMS) {
    for (const format of UNIT_FORMATS) {
      diff(
        `${platform}.${format}`,
        before.units[platform][format],
        after.units[platform][format],
      );
    }
  }
  for (const place of AD_PLACES) {
    diff(`place.${place.id}`, before.places[place.id], after.places[place.id]);
  }
  diff('newsAfter', before.newsAfter, after.newsAfter);
  diff('ordersAfter', before.ordersAfter, after.ordersAfter);
  diff('storyEvery', before.storyEvery, after.storyEvery);
  diff('storyMax', before.storyMax, after.storyMax);
  diff('newsListEvery', before.newsListEvery, after.newsListEvery);
  diff('lessonBonus', before.rewards.lessonBonus, after.rewards.lessonBonus);
  diff('rewardedAds', before.rewards.rewardedAds, after.rewards.rewardedAds);
  diff('verify', before.rewards.verify, after.rewards.verify);
  diff('noAdFallback', before.rewards.noAdFallback, after.rewards.noAdFallback);
  diff('retryWithAd', before.rewards.retryWithAd, after.rewards.retryWithAd);
  return out.length ? out.join('; ') : 'no changes';
}
