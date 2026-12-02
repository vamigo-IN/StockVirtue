import 'server-only';
import { placeInfo, type AdPlacementId } from '@/ads/placements';
import { getLiveAds } from '@/ads/server';
import { getSettings } from '@/lib/settings';
import { clsx } from 'clsx';
import { AdUnit } from './AdUnit';
import s from './ads.module.css';

/**
 * An ad place on a news page (src/ads/placements.ts). Shows the ad staff
 * set for it in the portal (Ads), through AdUnit's device and consent
 * rules; with none, an empty hidden marker (`data-ad-place`) that only
 * the #ad-places view outlines. Server component; the ads and settings
 * come from the same cached fetches every news page already makes.
 */
export async function AdSlot({
  id,
  className,
  variant,
}: {
  id: AdPlacementId;
  className?: string;
  variant?: 'story' | 'rail';
}) {
  const [ads, settings] = await Promise.all([getLiveAds(), getSettings()]);
  const ad = ads.get(id);
  const label = `${placeInfo(id).label} (${id})`;
  if (!ad) return <div data-ad-place={id} data-ad-label={label} hidden className={clsx(s.place, className)} />;
  return (
    <AdUnit
      ad={ad}
      label={label}
      adsenseClient={settings.config.ads.adsenseClient}
      withoutConsent={settings.config.ads.withoutConsent}
      consentVersion={settings.cookieConsent.version}
      className={className}
      variant={variant}
    />
  );
}
