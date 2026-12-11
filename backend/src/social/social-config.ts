import { SocialNetwork } from '@prisma/client';

/**
 * Social media posting: the rules shared by the API (portal routes) and the
 * worker (the posting sweep). Nothing here touches the database.
 */

/** The site_config row with the networks' developer apps and link tagging. */
export const SOCIAL_SETUP_KEY = 'social.setup';

/// A story's page gets this long after it goes live before it is posted, so
/// the website has it (and its share picture) ready when the networks look.
export const GRACE_MS = 60_000;
/// Automatic posts only for stories first published this recently: after a
/// worker outage, yesterday's news isn't posted as if it were new.
export const AUTO_WINDOW_MS = 12 * 3_600_000;
/// Tries before a post is given up (network trouble, rate limits).
export const MAX_ATTEMPTS = 5;
/// How long to wait after each failed try.
export const RETRY_AFTER_MS = [60_000, 120_000, 300_000, 600_000, 1_200_000];
/// A post still marked as going out after this long was cut off by a restart.
export const STUCK_MS = 15 * 60_000;
/// Posts sent per sweep (every 30 seconds), oldest first.
export const POSTS_PER_SWEEP = 10;

/** Which new stories an account posts by itself. */
export type StoryChoice = 'ALL' | 'NEWSROOM';
export const STORY_CHOICES: readonly StoryChoice[] = ['ALL', 'NEWSROOM'];

export interface AccountSettings {
  /**
   * ALL: every new story. NEWSROOM: only stories made in the newsroom, not
   * the News Desk's automatic copies of source items.
   */
  stories: StoryChoice;
  /** Hashtags made from the story's tags, at most. */
  hashtags: number;
  /** Automatic posts per day (India time), at most. "Share now" doesn't count. */
  dailyLimit: number;
}

export interface NetworkRules {
  label: string;
  /** Most hashtags in one post: the network's own limit, or what reads well. */
  maxHashtags: number;
  defaultHashtags: number;
  defaultDailyLimit: number;
  maxDailyLimit: number;
  /** Posts are pictures (Instagram): a story without one is skipped. */
  needsPicture: boolean;
}

export const NETWORK_RULES: Record<SocialNetwork, NetworkRules> = {
  FACEBOOK: {
    label: 'Facebook',
    maxHashtags: 10,
    defaultHashtags: 3,
    defaultDailyLimit: 50,
    maxDailyLimit: 250,
    needsPicture: false,
  },
  // Instagram takes 5 hashtags a post since December 2025, and the API
  // publishes at most 50–100 posts a day per account.
  INSTAGRAM: {
    label: 'Instagram',
    maxHashtags: 5,
    defaultHashtags: 5,
    defaultDailyLimit: 25,
    maxDailyLimit: 50,
    needsPicture: true,
  },
  // X bills every API post (posts with a link cost the most), so its
  // default day is short.
  X: {
    label: 'X',
    maxHashtags: 5,
    defaultHashtags: 2,
    defaultDailyLimit: 20,
    maxDailyLimit: 250,
    needsPicture: false,
  },
  LINKEDIN: {
    label: 'LinkedIn',
    maxHashtags: 10,
    defaultHashtags: 3,
    defaultDailyLimit: 20,
    maxDailyLimit: 150,
    needsPicture: false,
  },
  // A Threads post carries one topic tag.
  THREADS: {
    label: 'Threads',
    maxHashtags: 1,
    defaultHashtags: 1,
    defaultDailyLimit: 50,
    maxDailyLimit: 250,
    needsPicture: false,
  },
  TELEGRAM: {
    label: 'Telegram',
    maxHashtags: 10,
    defaultHashtags: 3,
    defaultDailyLimit: 100,
    maxDailyLimit: 500,
    needsPicture: false,
  },
};

export function defaultAccountSettings(
  network: SocialNetwork,
): AccountSettings {
  const r = NETWORK_RULES[network];
  return {
    stories: 'ALL',
    hashtags: r.defaultHashtags,
    dailyLimit: r.defaultDailyLimit,
  };
}

const whole = (v: unknown, min: number, max: number, fallback: number) =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(max, Math.max(min, Math.round(v)))
    : fallback;

/** An account's stored settings, filled in and kept within the network's limits. */
export function readAccountSettings(
  network: SocialNetwork,
  stored: unknown,
): AccountSettings {
  const r = NETWORK_RULES[network];
  const d = defaultAccountSettings(network);
  const s = (stored && typeof stored === 'object' ? stored : {}) as Record<
    string,
    unknown
  >;
  return {
    stories: STORY_CHOICES.includes(s.stories as StoryChoice)
      ? (s.stories as StoryChoice)
      : d.stories,
    hashtags: whole(s.hashtags, 0, r.maxHashtags, d.hashtags),
    dailyLimit: whole(s.dailyLimit, 1, r.maxDailyLimit, d.dailyLimit),
  };
}

// ── Developer apps ───────────────────────────────────────────────────────

/**
 * The networks' developer apps the newsroom signs in through. Facebook and
 * Instagram share one Meta app; Threads has its own app id and secret in
 * the same Meta app. Telegram needs none (each channel has its bot token).
 */
export type AppKey = 'x' | 'meta' | 'threads' | 'linkedin';

/** As stored: the secrets are sealed (SecretBox purpose social-app), '' when none. */
export interface SocialSetup {
  x: { clientId: string; clientSecret: string };
  meta: {
    appId: string;
    appSecret: string;
    /**
     * Facebook Login for Business configuration id. Business apps sign in
     * with a configuration (which lists the permissions) instead of asking
     * for permissions by name. Blank: ask by name.
     */
    configId: string;
    /** Also offer the Instagram accounts linked to the Pages. */
    instagram: boolean;
  };
  threads: { appId: string; appSecret: string };
  linkedin: {
    clientId: string;
    clientSecret: string;
    /**
     * The app has LinkedIn's Community Management API, so it may post as
     * company pages. Without it, only the signed-in member's own profile.
     */
    organizations: boolean;
  };
  /** Add utm_source=<network>&utm_medium=social to story links. */
  utm: boolean;
}

export function emptySetup(): SocialSetup {
  return {
    x: { clientId: '', clientSecret: '' },
    meta: { appId: '', appSecret: '', configId: '', instagram: true },
    threads: { appId: '', appSecret: '' },
    linkedin: { clientId: '', clientSecret: '', organizations: false },
    utm: true,
  };
}

const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const obj = (v: unknown) =>
  (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;

export function readSetup(stored: unknown): SocialSetup {
  const s = obj(stored);
  const x = obj(s.x);
  const meta = obj(s.meta);
  const threads = obj(s.threads);
  const linkedin = obj(s.linkedin);
  return {
    x: { clientId: str(x.clientId), clientSecret: str(x.clientSecret) },
    meta: {
      appId: str(meta.appId),
      appSecret: str(meta.appSecret),
      configId: str(meta.configId),
      instagram: meta.instagram !== false,
    },
    threads: {
      appId: str(threads.appId),
      appSecret: str(threads.appSecret),
    },
    linkedin: {
      clientId: str(linkedin.clientId),
      clientSecret: str(linkedin.clientSecret),
      organizations: linkedin.organizations === true,
    },
    utm: s.utm !== false,
  };
}

/**
 * The networks a person signs in to from the portal, by the name in the
 * address the network sends them back to (/admin/connect/<slug>).
 */
export type ConnectSlug = 'x' | 'facebook' | 'linkedin' | 'threads';
export const CONNECT_SLUGS: readonly ConnectSlug[] = [
  'x',
  'facebook',
  'linkedin',
  'threads',
];

/** The developer app each sign-in uses. */
export const APP_FOR_SLUG: Record<ConnectSlug, AppKey> = {
  x: 'x',
  facebook: 'meta',
  linkedin: 'linkedin',
  threads: 'threads',
};

/**
 * Where a network sends the browser back after sign-in: a portal page that
 * hands the code to the API. Register exactly this address with the app.
 */
export function connectRedirectUri(siteUrl: string, slug: ConnectSlug): string {
  return `${siteUrl.replace(/\/+$/, '')}/admin/connect/${slug}`;
}

/** The story's address on the website. */
export function storyUrl(siteUrl: string, slug: string): string {
  return `${siteUrl.replace(/\/+$/, '')}/news/${encodeURIComponent(slug)}`;
}

/** The address posted, tagged for analytics when that's on. */
export function trackedStoryUrl(
  siteUrl: string,
  slug: string,
  network: SocialNetwork,
  utm: boolean,
): string {
  const url = storyUrl(siteUrl, slug);
  if (!utm) return url;
  const q = new URLSearchParams({
    utm_source: network.toLowerCase(),
    utm_medium: 'social',
  });
  return `${url}?${q.toString()}`;
}

/**
 * The story's picture as the website makes it (news/[slug]/image/[size]):
 * og.jpg is the link-card crop, instagram.jpg the whole picture, uncropped.
 */
export function storyImageUrl(
  siteUrl: string,
  slug: string,
  size: 'og.jpg' | 'instagram.jpg',
): string {
  return `${storyUrl(siteUrl, slug)}/image/${size}`;
}
