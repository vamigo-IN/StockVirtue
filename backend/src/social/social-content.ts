import { SocialNetwork } from '@prisma/client';

/**
 * What a story becomes on each network: its meta description as the
 * caption, its tags as hashtags and its address, whose Open Graph tags
 * (headline, description, picture) the networks turn into a link card.
 * Pure functions, shared by the worker and the portal preview.
 */

/** What posting needs to know about a story. */
export interface SocialStory {
  slug: string;
  title: string;
  /** The meta description (see metaDescription). */
  description: string;
  /** Tag names, in order. */
  tags: string[];
}

export interface SocialContent {
  /** The caption or message, as posted (LinkedIn: before its own escaping). */
  text: string;
  /** The description as it fits this network (LinkedIn builds its own text from it). */
  body: string;
  /** The address to attach (tagged for analytics when that's on). */
  link: string;
  title: string;
  description: string;
  /** Hashtags used, without the #. */
  hashtags: string[];
}

const collapse = (s: string) => s.replace(/\s+/g, ' ').trim();

/**
 * The story's meta description, as the website's <meta name="description">
 * and og:description: the SEO description, else the summary, else the
 * standfirst, else the headline (web/src/news/seo.tsx articleMetadata).
 */
export function metaDescription(a: {
  title: string;
  subtitle: string | null;
  summary: string;
  seo: unknown;
}): string {
  const seo = (a.seo && typeof a.seo === 'object' ? a.seo : {}) as {
    description?: unknown;
  };
  const fromSeo =
    typeof seo.description === 'string' ? collapse(seo.description) : '';
  return (
    fromSeo || collapse(a.summary) || collapse(a.subtitle ?? '') || a.title
  );
}

// ── Hashtags ─────────────────────────────────────────────────────────────

/// Letters (any script), their marks (Devanagari vowel signs) and digits.
const WORD = /[\p{L}\p{M}\p{N}]+/gu;
const MAX_HASHTAG_CHARS = 40;

/**
 * A tag name as a hashtag, without the #: its words run together, each
 * lowercase word capitalised ("stock market" → StockMarket, "Nifty 50" →
 * Nifty50). Null when nothing usable is left, or it is digits only (no
 * network links "#2026").
 */
export function hashtag(name: string): string | null {
  const words = name.normalize('NFKC').match(WORD);
  if (!words) return null;
  const tag = words
    .map((w) => (/^[a-z]/.test(w) ? w[0].toUpperCase() + w.slice(1) : w))
    .join('');
  if (!/\p{L}/u.test(tag)) return null;
  if ([...tag].length > MAX_HASHTAG_CHARS) return null;
  return tag;
}

/** Up to `max` hashtags from the tags, without repeats (case aside). */
export function hashtagsFrom(names: string[], max: number): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    if (out.length >= max) break;
    const tag = hashtag(name);
    if (!tag) continue;
    const key = tag.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(tag);
  }
  return out;
}

const tagLine = (tags: string[]) => tags.map((t) => `#${t}`).join(' ');

// ── Lengths ──────────────────────────────────────────────────────────────

/// X counts every link as 23 characters, whatever its length.
const X_LINK_WEIGHT = 23;
const X_MAX = 280;
const LINK = /https?:\/\/\S+/g;

/**
 * X's weighted length (twitter-text v3): most Latin, Indian and other
 * scripts count 1 a character; CJK, emoji and the like count 2; links 23.
 */
export function xLength(text: string): number {
  let n = 0;
  const rest = text.normalize('NFC').replace(LINK, () => {
    n += X_LINK_WEIGHT;
    return '';
  });
  for (const ch of rest) {
    const cp = ch.codePointAt(0)!;
    n +=
      cp <= 4351 ||
      (cp >= 8192 && cp <= 8205) ||
      (cp >= 8208 && cp <= 8223) ||
      (cp >= 8242 && cp <= 8247)
        ? 1
        : 2;
  }
  return n;
}

/** Characters as people count them (code points). */
export const charLength = (text: string) => [...text].length;

const ELLIPSIS = '…';

/**
 * `text` cut to fit `budget` (measured by `weigh`), at a word break when
 * one is near, with an ellipsis. Unchanged when it fits.
 */
export function shorten(
  text: string,
  budget: number,
  weigh: (s: string) => number = charLength,
): string {
  if (weigh(text) <= budget) return text;
  const chars = [...text];
  const fits = (n: number) =>
    weigh(chars.slice(0, n).join('').trimEnd() + ELLIPSIS) <= budget;
  let lo = 0;
  let hi = chars.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (fits(mid)) lo = mid;
    else hi = mid - 1;
  }
  let cut = chars.slice(0, lo).join('');
  const lastBreak = cut.search(/\s\S*$/);
  if (lastBreak > cut.length * 0.6) cut = cut.slice(0, lastBreak);
  cut = cut.replace(/[\s,;:.\-–—]+$/u, '');
  return cut ? cut + ELLIPSIS : '';
}

// ── Per network ──────────────────────────────────────────────────────────

/// Instagram's caption limit (2,200 characters) and Threads' (500).
const INSTAGRAM_MAX = 2_200;
const THREADS_MAX = 500;
/// LinkedIn takes 3,000 characters of commentary; Telegram 4,096 a message.
const LINKEDIN_MAX = 3_000;
const TELEGRAM_MAX = 4_096;
/// A description shorter than this would rather lose a hashtag on X.
const X_MIN_DESCRIPTION = 100;

export interface ComposeOptions {
  /** Hashtags at most (the account's setting). */
  hashtags: number;
  /** The address to attach, tagged for analytics when that's on. */
  link: string;
  /** The plain address, for Instagram's caption (its links can't be tapped). */
  plainLink: string;
}

/**
 * The post for one network:
 * - X: description, hashtags and the link (its card), within 280.
 * - Facebook, LinkedIn: description and hashtags; the link goes with the
 *   post as its card (LinkedIn's card is built from the title, description
 *   and picture we send, as LinkedIn doesn't read the page).
 * - Instagram: a picture post. Its links can't be tapped and it shows no
 *   card, so the caption leads with the headline and spells out the address.
 * - Threads: description, with the link as its card and the first hashtag
 *   as the post's one topic tag.
 * - Telegram: description, hashtags and the link, which Telegram previews.
 */
export function composePost(
  network: SocialNetwork,
  story: SocialStory,
  opts: ComposeOptions,
): SocialContent {
  const description = story.description || story.title;
  const tags = hashtagsFrom(story.tags, Math.max(0, opts.hashtags));
  const base = { link: opts.link, title: story.title, description };
  switch (network) {
    case 'X': {
      for (let k = tags.length; k >= 0; k--) {
        const used = tags.slice(0, k);
        const tail =
          (used.length ? `\n\n${tagLine(used)}` : '') + `\n\n${opts.link}`;
        const budget = X_MAX - xLength(tail);
        const wanted = Math.min(xLength(description), X_MIN_DESCRIPTION);
        if (k > 0 && budget < wanted) continue;
        const body = shorten(description, budget, xLength);
        return {
          ...base,
          body,
          text: `${body}${tail}`.trim(),
          hashtags: used,
        };
      }
      // Unreachable: k = 0 always returns.
      return { ...base, body: '', text: opts.link, hashtags: [] };
    }
    case 'FACEBOOK':
      return {
        ...base,
        body: description,
        text: join(description, tagLine(tags)),
        hashtags: tags,
      };
    case 'LINKEDIN': {
      const tail = tagLine(tags);
      const body = shorten(description, LINKEDIN_MAX - charLength(tail) - 4);
      return { ...base, body, text: join(body, tail), hashtags: tags };
    }
    case 'INSTAGRAM': {
      const after = join(
        `Read the full story: ${opts.plainLink}`,
        tagLine(tags),
      );
      const room =
        INSTAGRAM_MAX - charLength(story.title) - charLength(after) - 8;
      const body = shorten(description, Math.max(0, room));
      return {
        ...base,
        body,
        text: join(story.title, body, after),
        hashtags: tags,
      };
    }
    case 'THREADS': {
      const body = shorten(description, THREADS_MAX);
      return { ...base, body, text: body, hashtags: tags.slice(0, 1) };
    }
    case 'TELEGRAM': {
      const after = join(tagLine(tags), opts.link);
      // Telegram counts UTF-16 units.
      const body = shorten(
        description,
        TELEGRAM_MAX - after.length - 4,
        (s) => s.length,
      );
      return { ...base, body, text: join(body, after), hashtags: tags };
    }
  }
}

/** Non-empty parts, a blank line apart. */
function join(...parts: string[]): string {
  return parts.filter((p) => p.trim()).join('\n\n');
}

// ── LinkedIn's "little text" ─────────────────────────────────────────────

/// Characters LinkedIn's commentary format reserves (its "little text").
const LITTLE_RESERVED = /[|{}@[\]()<>#\\*_~]/g;

/** Plain text for LinkedIn's commentary: its reserved characters escaped. */
export function littleText(text: string): string {
  return text.replace(LITTLE_RESERVED, (c) => `\\${c}`);
}

/**
 * The LinkedIn commentary for a post: the description as plain text and
 * the hashtags as LinkedIn hashtags.
 */
export function linkedInCommentary(body: string, hashtags: string[]): string {
  const tags = hashtags.map((t) => `{hashtag|\\#|${t}}`).join(' ');
  return join(littleText(body), tags);
}
