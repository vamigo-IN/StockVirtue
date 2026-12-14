'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, MapPin, Pencil } from 'lucide-react';
import { useMemo, useState } from 'react';
import { toast } from 'sonner';
import {
  AD_GROUPS,
  AD_PLACES,
  AD_PLACES_HASH,
  type AdCreative,
  type AdPlacement,
  type AdPlacementId,
} from '@/ads/placements';
import { PageHeader, QueryError, RowsSkeleton } from '@/components/portal/common';
import { adNetworks } from '@/lib/consent-services';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { api, ApiError, errorMessage } from '@/portal/api';
import { formatDateTime } from '@/portal/format';
import { qk, useAdPlacements, useSiteConfig } from '@/portal/queries';
import type { AdPlacementsView } from '@/portal/types';
import { AdEditor } from './AdEditor';
import { AdMap, placeNumber } from './AdMap';

const KIND: Record<AdCreative['type'], string> = {
  adsense: 'AdSense',
  image: 'Picture',
  video: 'Video',
  embed: 'Ad page',
  html: 'Ad code',
};
const DEVICE = { all: 'Phones and computers', desktop: 'Computers only', mobile: 'Phones only' } as const;

/** Pages to open with the place markers on. */
const MARKER_LINKS = [
  { href: `/${AD_PLACES_HASH}`, label: 'Home page (news)' },
  { href: `/news${AD_PLACES_HASH}`, label: 'News home' },
  { href: `/news/markets${AD_PLACES_HASH}`, label: 'Markets page' },
  { href: `/news/latest${AD_PLACES_HASH}`, label: 'Latest (then open a story)' },
];

/**
 * Ads (owner, 2 Dec 2026): the news pages' ad places, drawn where they sit
 * on small wireframes and listed by page, each with its own editor (on or
 * off, AdSense, a picture, a video, an ad page or ad code, which devices).
 * The live site can show every place too: open a news page with
 * #ad-places. Ads stay on the news pages only (the owner's rule).
 */
export function AdsView() {
  const qc = useQueryClient();
  const query = useAdPlacements();
  const config = useSiteConfig();
  const [editing, setEditing] = useState<AdPlacementId | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const byId = useMemo(
    () => new Map((query.data?.placements ?? []).map((p) => [p.id, p] as const)),
    [query.data],
  );

  if (query.error) {
    return (
      <>
        <PageHeader title="Ads" />
        <QueryError error={errorMessage(query.error)} onRetry={() => void query.refetch()} />
      </>
    );
  }
  if (!query.data) return <RowsSkeleton rows={8} />;
  const view = query.data;
  const ads = config.data?.config.ads;
  const advertising = ads
    ? { adsenseClient: ads.adsenseClient, adsenseOn: ads.autoAds, networks: adNetworks(ads.otherNetworks) }
    : null;
  const adsenseClient = ads ? ads.adsenseClient : null;
  const live = view.placements.filter((p) => p.enabled && p.creative).length;
  const current = editing ? byId.get(editing) : undefined;

  async function save(next: AdPlacement) {
    setBusy(true);
    setError(null);
    try {
      const res = await api<AdPlacementsView>('staff/site/config/ad-placements', {
        method: 'PUT',
        body: { version: view.version, placements: { [next.id]: next } },
      });
      qc.setQueryData(qk.adPlacements, res);
      setEditing(null);
      toast.success(
        next.enabled && next.creative
          ? 'Saved. The ad shows on the news pages within a minute.'
          : 'Saved. This place shows no ad.',
      );
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast.error(err.message);
        setEditing(null);
        await query.refetch();
      } else {
        setError(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <PageHeader
        title="Ads"
        description="The places on the news pages that can show an ad. Choose what each one shows: an AdSense unit, a picture, a video, another site’s ad page or an ad network’s code. Ads appear on the news pages, and on the home page while it is the news home page (Site settings › Advertising › Home page); never on About, Contact, the Academy or the policies."
      />

      {adsenseClient === '' ? (
        <Alert className="mb-4">
          <AlertDescription>
            To use AdSense units, add your publisher ID under{' '}
            <a href="/admin/settings#ads" className="underline">
              Site settings › Advertising
            </a>
            . Pictures and videos work without it; ad code and ad pages need their network named there.
          </AlertDescription>
        </Alert>
      ) : null}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(0,22rem)]">
        <div className="min-w-0 space-y-6">
          {AD_GROUPS.map((g) => {
            const places = AD_PLACES.filter((p) => p.group === g.id);
            return (
              <Card key={g.id}>
                <CardHeader>
                  <CardTitle className="text-base">{g.title}</CardTitle>
                </CardHeader>
                <CardContent className="divide-y p-0">
                  {places.map((info) => {
                    const p = byId.get(info.id);
                    const on = !!p?.enabled && !!p.creative;
                    return (
                      <div key={info.id} className="flex flex-wrap items-center gap-3 px-6 py-3">
                        <span
                          className={
                            on
                              ? 'flex size-7 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-xs font-semibold text-white'
                              : 'flex size-7 shrink-0 items-center justify-center rounded-full border-2 border-dashed border-amber-400 text-xs font-semibold text-amber-700'
                          }
                          aria-hidden="true"
                        >
                          {placeNumber(info.id)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="font-medium">{info.label}</p>
                          <p className="text-xs text-muted-foreground">{info.where}</p>
                          {p?.note ? <p className="mt-0.5 text-xs italic text-muted-foreground">{p.note}</p> : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          {p?.creative ? <Badge variant="outline">{KIND[p.creative.type]}</Badge> : null}
                          {p?.creative && p.device !== 'all' ? <Badge variant="outline">{DEVICE[p.device]}</Badge> : null}
                          <Badge variant={on ? 'default' : 'secondary'}>{on ? 'Showing' : p?.creative ? 'Off' : 'No ad'}</Badge>
                        </div>
                        <Button type="button" variant="outline" size="sm" onClick={() => { setError(null); setEditing(info.id); }}>
                          <Pencil /> Edit
                        </Button>
                      </div>
                    );
                  })}
                </CardContent>
              </Card>
            );
          })}
        </div>

        <aside className="min-w-0 space-y-6 xl:sticky xl:top-20 xl:self-start">
          <Card>
            <CardHeader>
              <CardTitle className="text-base">Where they are</CardTitle>
              <CardDescription>
                {live} of {view.placements.length} places show an ad. Green shows an ad, amber is off. Click a place to edit it.
              </CardDescription>
            </CardHeader>
            <CardContent>
              <AdMap placements={byId} onPick={(id) => { setError(null); setEditing(id); }} />
            </CardContent>
          </Card>
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <MapPin className="size-4" /> See them on the site
              </CardTitle>
              <CardDescription>
                These open the live site with every ad place outlined and named, empty ones too. It stays on as you move between
                news pages in that tab; add {'#ad-places-off'} to an address to end it. Readers never see the outlines.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-1.5">
              {MARKER_LINKS.map((l) => (
                <a key={l.href} href={l.href} target="_blank" rel="noopener" className="flex items-center gap-1.5 text-sm hover:underline">
                  <ExternalLink className="size-3.5" /> {l.label}
                </a>
              ))}
              {view.updatedAt ? (
                <p className="pt-2 text-xs text-muted-foreground">
                  Last changed {formatDateTime(view.updatedAt)}
                  {view.updatedBy ? ` by ${view.updatedBy.displayName}` : ''}.
                </p>
              ) : null}
            </CardContent>
          </Card>
        </aside>
      </div>

      {current ? (
        <AdEditor
          open={editing !== null}
          onOpenChange={(o) => !o && !busy && setEditing(null)}
          placement={current}
          canEditCode={view.canEditCode}
          advertising={advertising}
          busy={busy}
          error={error}
          onSave={(next) => void save(next)}
        />
      ) : null}
    </>
  );
}
