'use client';

import { AD_PLACES, type AdPageGroup, type AdPlacement, type AdPlacementId } from '@/ads/placements';
import { cn } from '@/lib/utils';

/** The place's number on the map and in the list (1-based, catalogue order). */
export const placeNumber = (id: AdPlacementId) => AD_PLACES.findIndex((p) => p.id === id) + 1;

function Slot({
  id,
  placements,
  onPick,
  className,
}: {
  id: AdPlacementId;
  placements: Map<AdPlacementId, AdPlacement>;
  onPick: (id: AdPlacementId) => void;
  className?: string;
}) {
  const p = placements.get(id);
  const live = !!p?.enabled && !!p.creative;
  const info = AD_PLACES.find((x) => x.id === id);
  return (
    <button
      type="button"
      onClick={() => onPick(id)}
      title={`${placeNumber(id)}. ${info?.label}${live ? ' (showing an ad)' : ' (off)'}`}
      className={cn(
        'flex items-center justify-center gap-1 rounded border-2 border-dashed text-[10px] font-semibold leading-none transition-colors',
        live
          ? 'border-emerald-600 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
          : 'border-amber-400 bg-amber-50/60 text-amber-800 hover:bg-amber-100',
        className,
      )}
    >
      <span className="flex size-4 items-center justify-center rounded-full bg-current/10">{placeNumber(id)}</span>
      <span className="hidden sm:inline">{live ? 'Ad' : 'Off'}</span>
    </button>
  );
}

const Block = ({ className }: { className?: string }) => <div className={cn('rounded-sm bg-muted', className)} />;

/** One page's wireframe: where its ad places sit (click one to edit it). */
function Frame({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <figure className="min-w-0">
      <div className="space-y-1.5 rounded-lg border bg-background p-2 shadow-xs">
        <Block className="h-3" />
        <Block className="h-1.5 w-2/3 bg-muted/70" />
        {children}
      </div>
      <figcaption className="mt-1.5 text-center text-xs text-muted-foreground">{title}</figcaption>
    </figure>
  );
}

/**
 * The news pages (and the news home page) as small wireframes with every
 * ad place drawn where it sits, numbered as in the list: green shows an ad,
 * amber is off. Each place is a button that opens its editor.
 */
export function AdMap({
  placements,
  onPick,
  only,
}: {
  placements: Map<AdPlacementId, AdPlacement>;
  onPick: (id: AdPlacementId) => void;
  only?: AdPageGroup[];
}) {
  const s = (id: AdPlacementId, className?: string) => (
    <Slot id={id} placements={placements} onPick={onPick} className={className} />
  );
  const want = (g: AdPageGroup) => !only || only.includes(g);
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {want('home') ? (
        <Frame title="Home page (news)">
          {s('home-top', 'h-5 w-full')}
          <div className="grid grid-cols-3 gap-1">
            <div className="col-span-2 space-y-1">
              <Block className="h-10" />
              {s('home-middle', 'h-5 w-full')}
              <Block className="h-6" />
              {s('home-bottom', 'h-5 w-full')}
              <Block className="h-4" />
            </div>
            <div className="space-y-1">
              <Block className="h-8" />
              {s('home-sidebar', 'h-10 w-full')}
              <Block className="h-6" />
            </div>
          </div>
        </Frame>
      ) : null}
      {want('front') || want('all') ? (
        <Frame title="News home">
          {s('news-top', 'h-5 w-full')}
          <div className="grid grid-cols-3 gap-1">
            <Block className="col-span-2 h-10" />
            <Block className="h-10" />
          </div>
          {s('front-top', 'h-5 w-full')}
          <div className="grid grid-cols-3 gap-1">
            <Block className="h-7" />
            <Block className="h-7" />
            <Block className="h-7" />
          </div>
          <Block className="h-5" />
          {s('front-middle', 'h-5 w-full')}
          <Block className="h-6" />
        </Frame>
      ) : null}
      {want('listing') || want('all') ? (
        <Frame title="Section or category page">
          {s('news-top', 'h-5 w-full')}
          <Block className="h-3 w-1/2" />
          <div className="grid grid-cols-3 gap-1">
            <div className="col-span-2 space-y-1">
              <Block className="h-10" />
              {s('listing-top', 'h-5 w-full')}
              <Block className="h-2.5" />
              <Block className="h-2.5" />
              {s('listing-inline', 'h-5 w-full')}
              <Block className="h-2.5" />
            </div>
            <div className="space-y-1">
              {s('listing-sidebar', 'h-10 w-full')}
              <Block className="h-12" />
            </div>
          </div>
        </Frame>
      ) : null}
      {want('story') || want('all') ? (
        <Frame title="Story page">
          {s('news-top', 'h-5 w-full')}
          <div className="grid grid-cols-3 gap-1">
            <div className="col-span-2 space-y-1">
              <Block className="h-3" />
              <Block className="h-9" />
              {s('story-top', 'h-5 w-full')}
              <Block className="h-2" />
              <Block className="h-2" />
              {s('story-inline', 'h-5 w-full')}
              <Block className="h-2" />
              {s('story-end', 'h-5 w-full')}
            </div>
            <div className="space-y-1">
              <Block className="h-9" />
              {s('story-sidebar', 'h-10 w-full')}
              <Block className="h-8" />
            </div>
          </div>
        </Frame>
      ) : null}
    </div>
  );
}
