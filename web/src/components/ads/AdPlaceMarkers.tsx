'use client';

import { usePathname } from 'next/navigation';
import { useEffect } from 'react';
import { AD_PLACES_HASH } from '@/ads/placements';

const KEY = 'sv-ad-places';
const OFF_HASH = '#ad-places-off';

/**
 * The live site's ad place markers, for staff choosing where ads go: open
 * any news page with #ad-places and every ad place on it (empty ones too)
 * is outlined with its name (ads.module.css), on every news page opened in
 * that tab after it; #ad-places-off ends it. Readers never see markers:
 * the places are hidden until this turns them on. Lives in the news layout.
 */
export function AdPlaceMarkers() {
  const pathname = usePathname();
  useEffect(() => {
    const sync = () => {
      let on = location.hash === AD_PLACES_HASH;
      try {
        if (location.hash === AD_PLACES_HASH) sessionStorage.setItem(KEY, '1');
        if (location.hash === OFF_HASH) sessionStorage.removeItem(KEY);
        on = sessionStorage.getItem(KEY) === '1';
      } catch {
        // No session storage (a private window): this page only.
      }
      const root = document.documentElement;
      if (!on) {
        if ('adPlaces' in root.dataset) {
          delete root.dataset.adPlaces;
          document.querySelectorAll<HTMLElement>('[data-ad-place]:not([data-ad-live])').forEach((el) => {
            el.hidden = true;
          });
        }
        return;
      }
      root.dataset.adPlaces = '';
      document.querySelectorAll<HTMLElement>('[data-ad-place]').forEach((el) => {
        el.hidden = false;
      });
    };
    // After the new page's places are in the document.
    const t = window.setTimeout(sync, 0);
    window.addEventListener('hashchange', sync);
    return () => {
      window.clearTimeout(t);
      window.removeEventListener('hashchange', sync);
    };
  }, [pathname]);
  return null;
}
