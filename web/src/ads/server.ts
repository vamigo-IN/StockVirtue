import 'server-only';
import { cache } from 'react';
import { SETTINGS_TAG } from '@/lib/settings';
import { isPlacementId, type AdCreative, type LiveAd } from './placements';

const API_BASE = (() => {
  const raw = (process.env.API_BASE || 'https://api.stockvirtue.com').replace(/\/+$/, '');
  return /\/api$/.test(raw) ? raw : `${raw}/api`;
})();

const TYPES = new Set<AdCreative['type']>(['adsense', 'image', 'video', 'embed', 'html']);

/**
 * The news pages' live ads (GET /api/site/ads), by place: only the places
 * staff switched on with an ad. Cached with the site settings (refreshed
 * the moment staff save in the portal, else every 60 s); never throws: an
 * API that can't answer (or predates ads) means no ads, never a broken page.
 */
export const getLiveAds = cache(async (): Promise<Map<string, LiveAd>> => {
  const out = new Map<string, LiveAd>();
  try {
    const res = await fetch(`${API_BASE}/site/ads`, {
      next: { revalidate: 60, tags: [SETTINGS_TAG] },
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return out;
    const body = (await res.json()) as { placements?: unknown };
    if (!Array.isArray(body.placements)) return out;
    for (const raw of body.placements as Record<string, unknown>[]) {
      const creative = raw?.creative as AdCreative | undefined;
      if (!raw || !isPlacementId(raw.id) || !creative || !TYPES.has(creative.type)) continue;
      const device = raw.device === 'desktop' || raw.device === 'mobile' ? raw.device : 'all';
      out.set(raw.id, { id: raw.id, device, creative });
    }
  } catch {
    // No ads this time; the page itself is unaffected.
  }
  return out;
});
