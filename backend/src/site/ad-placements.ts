import { Prisma } from '@prisma/client';

/**
 * Ad placements on the website's news pages (owner, 2 Dec 2026: "mark the
 * place of Ads placement in the website and admin have a option to add a
 * code of ads in that place or image or video or url link or adsense").
 *
 * The places are fixed in the page templates; staff fill each one in the
 * portal (Ads). Only the news pages take ads (the owner's rule since 6 Nov
 * 2026: never About, Contact, FAQ, Features, Download, the policies or the
 * CMS pages), so every place is on /news or under it, except the home-*
 * places: the home page takes ads while it is the news home page (owner,
 * 14 Dec 2026, for the AdSense review; Settings › Advertising › Home page).
 *
 * One `site_config` row holds them, versioned and audited. A place shows
 * only when it is switched on and has an ad; everything starts switched off.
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

export const AD_TYPES = ['adsense', 'image', 'video', 'embed', 'html'] as const;
export type AdType = (typeof AD_TYPES)[number];

export const AD_DEVICES = ['all', 'desktop', 'mobile'] as const;
export type AdDevice = (typeof AD_DEVICES)[number];

export const ADSENSE_FORMATS = [
  'auto',
  'horizontal',
  'rectangle',
  'vertical',
  'in-article',
] as const;
export type AdsenseFormat = (typeof ADSENSE_FORMATS)[number];

export type AdCreative =
  /** A Google AdSense ad unit (the publisher ID is Advertising's). */
  | { type: 'adsense'; slot: string; format: AdsenseFormat }
  /** A picture, linked. */
  | {
      type: 'image';
      imageUrl: string;
      alt: string;
      link: string;
      width: number | null;
      height: number | null;
    }
  /** A short video (muted, looping), optionally linked. */
  | {
      type: 'video';
      videoUrl: string;
      posterUrl: string;
      link: string;
      width: number | null;
      height: number | null;
    }
  /** Another site's ad page in a sandboxed frame. */
  | { type: 'embed'; url: string; height: number }
  /** An ad network's code, run in a sandboxed frame. */
  | { type: 'html'; code: string; height: number };

export interface AdPlacement {
  id: AdPlacementId;
  enabled: boolean;
  device: AdDevice;
  /** Staff's own note ("Diwali campaign"); never shown on the site. */
  note: string;
  creative: AdCreative | null;
}

export type AdPlacements = Record<AdPlacementId, AdPlacement>;

/** The site_config row that holds them. */
export const AD_PLACEMENTS_KEY = 'site.ads.placements';

export const MAX_CODE_LENGTH = 20_000;
export const FRAME_HEIGHT: readonly [number, number] = [50, 1200];
const MAX_URL = 2_000;
const MAX_SIDE = 4_000;

export function emptyPlacement(id: AdPlacementId): AdPlacement {
  return { id, enabled: false, device: 'all', note: '', creative: null };
}

export function emptyPlacements(): AdPlacements {
  return Object.fromEntries(
    AD_PLACEMENT_IDS.map((id) => [id, emptyPlacement(id)]),
  ) as AdPlacements;
}

export const isPlacementId = (v: unknown): v is AdPlacementId =>
  typeof v === 'string' && (AD_PLACEMENT_IDS as readonly string[]).includes(v);

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** An absolute https address (no credentials), or null. */
export function httpsUrl(v: unknown): string | null {
  const s = str(v);
  if (!s || s.length > MAX_URL) return null;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.toString();
  } catch {
    return null;
  }
}

/** A click-through: an https address or a path on this site ("/news/…"). */
export function linkUrl(v: unknown): string | null {
  const s = str(v);
  if (/^\/(?!\/)[^\s\\]*$/.test(s) && s.length <= MAX_URL) return s;
  return httpsUrl(s);
}

function side(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= MAX_SIDE
    ? v
    : null;
}

function frameHeight(v: unknown): number | null {
  return typeof v === 'number' &&
    Number.isInteger(v) &&
    v >= FRAME_HEIGHT[0] &&
    v <= FRAME_HEIGHT[1]
    ? v
    : null;
}

export interface AdProblem {
  /** "story-top.creative.imageUrl" */
  path: string;
  message: string;
}

/**
 * An ad as sent → the ad to store, or null with its problems added to
 * `problems` (a save refuses them; a read of stored data switches the
 * place off instead).
 */
export function cleanCreative(
  raw: unknown,
  path: string,
  problems: AdProblem[],
): AdCreative | null {
  if (raw === null || raw === undefined) return null;
  if (
    !isRec(raw) ||
    !(AD_TYPES as readonly string[]).includes(raw.type as string)
  ) {
    problems.push({ path, message: 'Choose what kind of ad this is.' });
    return null;
  }
  const bad = (field: string, message: string) => {
    problems.push({ path: `${path}.${field}`, message });
    return null;
  };
  switch (raw.type as AdType) {
    case 'adsense': {
      const slot = str(raw.slot);
      if (!/^\d{6,20}$/.test(slot)) {
        return bad(
          'slot',
          'The AdSense ad unit ID is the number in data-ad-slot (6 to 20 digits).',
        );
      }
      const format = (ADSENSE_FORMATS as readonly string[]).includes(
        raw.format as string,
      )
        ? (raw.format as AdsenseFormat)
        : 'auto';
      return { type: 'adsense', slot, format };
    }
    case 'image': {
      const imageUrl = httpsUrl(raw.imageUrl);
      if (!imageUrl)
        return bad('imageUrl', 'The picture needs an https:// address.');
      const link = linkUrl(raw.link);
      if (!link)
        return bad(
          'link',
          'Where the picture goes: an https:// address or a page of this site.',
        );
      const alt = str(raw.alt).slice(0, 150);
      if (!alt)
        return bad(
          'alt',
          'Describe the picture for people who can’t see it (alt text).',
        );
      return {
        type: 'image',
        imageUrl,
        alt,
        link,
        width: side(raw.width),
        height: side(raw.height),
      };
    }
    case 'video': {
      const videoUrl = httpsUrl(raw.videoUrl);
      if (!videoUrl)
        return bad(
          'videoUrl',
          'The video needs an https:// address (an MP4 or WebM file).',
        );
      const posterRaw = str(raw.posterUrl);
      const posterUrl = posterRaw ? httpsUrl(posterRaw) : '';
      if (posterUrl === null)
        return bad('posterUrl', 'The cover picture needs an https:// address.');
      const linkRaw = str(raw.link);
      const link = linkRaw ? linkUrl(linkRaw) : '';
      if (link === null)
        return bad(
          'link',
          'Where the video goes: an https:// address or a page of this site.',
        );
      return {
        type: 'video',
        videoUrl,
        posterUrl,
        link,
        width: side(raw.width),
        height: side(raw.height),
      };
    }
    case 'embed': {
      const url = httpsUrl(raw.url);
      if (!url) return bad('url', 'The ad page needs an https:// address.');
      const height = frameHeight(raw.height);
      if (!height)
        return bad(
          'height',
          `The height is ${FRAME_HEIGHT[0]} to ${FRAME_HEIGHT[1]} px.`,
        );
      return { type: 'embed', url, height };
    }
    case 'html': {
      const code = typeof raw.code === 'string' ? raw.code.trim() : '';
      if (!code) return bad('code', 'Paste the ad code.');
      if (code.length > MAX_CODE_LENGTH) {
        return bad(
          'code',
          `The code is at most ${MAX_CODE_LENGTH.toLocaleString('en-IN')} characters.`,
        );
      }
      const height = frameHeight(raw.height);
      if (!height)
        return bad(
          'height',
          `The height is ${FRAME_HEIGHT[0]} to ${FRAME_HEIGHT[1]} px.`,
        );
      return { type: 'html', code, height };
    }
  }
}

/** One placement as sent → as stored. */
export function cleanPlacement(
  id: AdPlacementId,
  raw: unknown,
  problems: AdProblem[],
): AdPlacement {
  const r = isRec(raw) ? raw : {};
  const device = (AD_DEVICES as readonly string[]).includes(r.device as string)
    ? (r.device as AdDevice)
    : 'all';
  const creative = cleanCreative(r.creative, `${id}.creative`, problems);
  const enabled = r.enabled === true;
  if (
    enabled &&
    !creative &&
    !problems.some((p) => p.path.startsWith(`${id}.`))
  ) {
    problems.push({
      path: `${id}.creative`,
      message: 'Add an ad before switching this place on.',
    });
  }
  return { id, enabled, device, note: str(r.note).slice(0, 120), creative };
}

/**
 * Stored JSON → placements the site can trust: every place present, and
 * anything that no longer validates switched off (never shown half-made).
 */
export function parsePlacements(
  raw: Prisma.JsonValue | null | undefined,
): AdPlacements {
  const out = emptyPlacements();
  const src =
    isRec(raw) && isRec((raw as Rec).placements)
      ? ((raw as Rec).placements as Rec)
      : null;
  if (!src) return out;
  for (const id of AD_PLACEMENT_IDS) {
    if (!(id in src)) continue;
    const problems: AdProblem[] = [];
    const p = cleanPlacement(id, src[id], problems);
    out[id] = problems.length ? { ...p, enabled: false } : p;
  }
  return out;
}

/** The ads that show: switched on, with an ad. */
export function livePlacements(all: AdPlacements) {
  return AD_PLACEMENT_IDS.map((id) => all[id])
    .filter((p) => p.enabled && p.creative)
    .map((p) => ({
      id: p.id,
      device: p.device,
      creative: p.creative as AdCreative,
    }));
}

/** Whether any custom-code ad differs between two sets (needs code injection). */
export function codeChanged(
  before: AdPlacements,
  after: AdPlacements,
): AdPlacementId[] {
  const code = (p: AdPlacement) =>
    p.creative?.type === 'html' ? p.creative.code : null;
  return AD_PLACEMENT_IDS.filter((id) => {
    const a = code(after[id]);
    return a !== null && a !== code(before[id]);
  });
}
