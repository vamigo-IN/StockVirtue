'use client';

/* eslint-disable @next/next/no-img-element -- previews of ad pictures from anywhere */
import { Code2, Film, Image as ImageIcon, ImagePlus, Link2, Lock, Megaphone } from 'lucide-react';
import { useEffect, useState } from 'react';
import {
  placeInfo,
  type AdCreative,
  type AdDevice,
  type AdPlacement,
  type AdsenseFormat,
  type AdType,
} from '@/ads/placements';
import { MediaPicker } from '@/components/portal/MediaPicker';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { placeNumber } from './AdMap';

const TYPES: { type: AdType; label: string; icon: typeof Megaphone; hint: string }[] = [
  { type: 'adsense', label: 'Google AdSense', icon: Megaphone, hint: 'An AdSense ad unit (its ID, from your AdSense account).' },
  { type: 'image', label: 'Picture', icon: ImageIcon, hint: 'A banner picture that links where you choose.' },
  { type: 'video', label: 'Video', icon: Film, hint: 'A short MP4 or WebM video, muted and looping, with an optional link.' },
  { type: 'embed', label: 'Ad page (URL)', icon: Link2, hint: 'Another site’s ad page, shown in a frame.' },
  { type: 'html', label: 'Ad code', icon: Code2, hint: 'An ad network’s code (HTML or script), run in a sealed frame.' },
];

const FORMATS: { value: AdsenseFormat; label: string }[] = [
  { value: 'auto', label: 'Responsive (recommended)' },
  { value: 'horizontal', label: 'Horizontal banner' },
  { value: 'rectangle', label: 'Rectangle' },
  { value: 'vertical', label: 'Vertical' },
  { value: 'in-article', label: 'In-article (for “In the story”)' },
];

const DEVICES: { value: AdDevice; label: string }[] = [
  { value: 'all', label: 'Phones and computers' },
  { value: 'desktop', label: 'Computers and tablets only' },
  { value: 'mobile', label: 'Phones only' },
];

/** A fresh ad of each type (what switching type starts from). */
function blank(type: AdType): AdCreative {
  switch (type) {
    case 'adsense':
      return { type, slot: '', format: 'auto' };
    case 'image':
      return { type, imageUrl: '', alt: '', link: '', width: null, height: null };
    case 'video':
      return { type, videoUrl: '', posterUrl: '', link: '', width: null, height: null };
    case 'embed':
      return { type, url: '', height: 250 };
    case 'html':
      return { type, code: '', height: 250 };
  }
}

const num = (v: string): number | null => {
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) && n > 0 ? n : null;
};

function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </div>
  );
}

/** What the ad looks like (pictures and videos; code and pages run in a sealed frame). */
function Preview({ c }: { c: AdCreative }) {
  if (c.type === 'image' && c.imageUrl) {
    return <img src={c.imageUrl} alt={c.alt} className="mx-auto max-h-60 max-w-full rounded" />;
  }
  if (c.type === 'video' && c.videoUrl) {
    return (
      <video src={c.videoUrl} poster={c.posterUrl || undefined} muted loop autoPlay playsInline className="mx-auto max-h-60 max-w-full rounded" />
    );
  }
  if (c.type === 'html' && c.code.trim()) {
    return (
      <iframe
        title="Ad code preview"
        sandbox="allow-scripts"
        srcDoc={`<!doctype html><html><head><meta charset="utf-8"><style>html,body{margin:0;background:transparent}body{display:flex;justify-content:center}</style></head><body>${c.code}</body></html>`}
        className="w-full rounded border bg-white"
        style={{ height: Math.min(c.height, 400) }}
      />
    );
  }
  if (c.type === 'embed' && /^https:\/\//.test(c.url)) {
    return (
      <iframe
        title="Ad page preview"
        sandbox="allow-scripts"
        src={c.url}
        className="w-full rounded border bg-white"
        style={{ height: Math.min(c.height, 400) }}
      />
    );
  }
  if (c.type === 'adsense') {
    return <p className="text-center text-sm text-muted-foreground">AdSense fills this place on the live site; it can’t be previewed here.</p>;
  }
  return <p className="text-center text-sm text-muted-foreground">The preview appears once the ad is filled in.</p>;
}

/**
 * One ad place's editor: on or off, which kind of ad and its details, on
 * which devices, and a note for staff. Saving sends this place only; the
 * API checks everything again (ad-placements.ts) and refuses code without
 * settings.code_injection.
 */
export function AdEditor({
  open,
  onOpenChange,
  placement,
  canEditCode,
  advertising,
  busy,
  error,
  onSave,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  placement: AdPlacement;
  canEditCode: boolean;
  /**
   * Settings › Advertising as these ads need it (null when it couldn't be
   * read): the AdSense publisher ID and its switch, and the other ad
   * networks named there (ad code and ad pages need one named).
   */
  advertising: { adsenseClient: string; adsenseOn: boolean; networks: string[] } | null;
  busy: boolean;
  /** The API's answer to the last save, if it refused. */
  error: string | null;
  onSave: (next: AdPlacement) => void;
}) {
  const [draft, setDraft] = useState<AdPlacement>(placement);
  const [picking, setPicking] = useState<'image' | 'poster' | null>(null);
  useEffect(() => {
    if (open) setDraft(placement);
  }, [open, placement]);
  const info = placeInfo(placement.id);
  const c = draft.creative;
  const setC = (next: AdCreative) => setDraft({ ...draft, creative: next });
  // Someone without the code permission can't change an existing code ad,
  // nor make a new one (the API refuses either).
  const codeLocked = !canEditCode && (c?.type === 'html' || placement.creative?.type === 'html');

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>
            {placeNumber(placement.id)}. {info.label}
          </DialogTitle>
          <DialogDescription>
            {info.where} Good sizes: {info.sizes}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5">
          <div className="flex items-center justify-between gap-4 rounded-md border p-3">
            <div>
              <Label htmlFor="ad-on" className="text-sm font-medium">
                Show this ad on the site
              </Label>
              <p className="text-xs text-muted-foreground">Off keeps the ad saved but hidden.</p>
            </div>
            <Switch id="ad-on" checked={draft.enabled} onCheckedChange={(v) => setDraft({ ...draft, enabled: v })} />
          </div>

          <div className="space-y-2">
            <Label>Kind of ad</Label>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {TYPES.map((t) => {
                const Icon = t.icon;
                const locked = t.type === 'html' && !canEditCode;
                const active = c?.type === t.type;
                return (
                  <button
                    key={t.type}
                    type="button"
                    disabled={locked || codeLocked}
                    onClick={() => setC(placement.creative?.type === t.type ? placement.creative : blank(t.type))}
                    className={cn(
                      'flex items-start gap-2 rounded-md border p-2.5 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-50',
                      active ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'hover:bg-muted',
                    )}
                    aria-pressed={active}
                  >
                    {locked ? <Lock className="mt-0.5 size-4 shrink-0" /> : <Icon className="mt-0.5 size-4 shrink-0" />}
                    <span>
                      <span className="block font-medium">{t.label}</span>
                      <span className="block text-xs text-muted-foreground">{t.hint}</span>
                    </span>
                  </button>
                );
              })}
            </div>
            {!canEditCode ? (
              <p className="text-xs text-muted-foreground">
                Ad code needs the “settings.code_injection” permission, because that code runs on the news pages.
              </p>
            ) : null}
          </div>

          {c?.type === 'adsense' ? (
            <div className="space-y-4">
              {advertising && (!advertising.adsenseClient || !advertising.adsenseOn) ? (
                <Alert>
                  <AlertDescription>
                    {advertising.adsenseClient ? 'Switch on “Show AdSense ads”' : 'Add your AdSense publisher ID and switch on “Show AdSense ads”'}{' '}
                    under{' '}
                    <a href="/admin/settings#ads" className="underline">
                      Site settings › Advertising
                    </a>
                    : AdSense units show only then.
                  </AlertDescription>
                </Alert>
              ) : null}
              <Field id="ad-slot" label="Ad unit ID" hint="In AdSense: Ads › By ad unit › Get code. It’s the number in data-ad-slot, e.g. 1234567890.">
                <Input id="ad-slot" inputMode="numeric" value={c.slot} onChange={(e) => setC({ ...c, slot: e.target.value.replace(/\D/g, '') })} placeholder="1234567890" className="max-w-xs" />
              </Field>
              <Field id="ad-format" label="Shape">
                <Select value={c.format} onValueChange={(v) => setC({ ...c, format: v as AdsenseFormat })}>
                  <SelectTrigger id="ad-format" className="max-w-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FORMATS.map((f) => (
                      <SelectItem key={f.value} value={f.value}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
          ) : null}

          {c?.type === 'image' ? (
            <div className="space-y-4">
              <Field id="ad-img" label="Picture" hint="An https:// address, or choose one from the media library.">
                <div className="flex gap-2">
                  <Input id="ad-img" value={c.imageUrl} onChange={(e) => setC({ ...c, imageUrl: e.target.value.trim() })} placeholder="https://…" />
                  <Button type="button" variant="outline" onClick={() => setPicking('image')}>
                    <ImagePlus /> Library
                  </Button>
                </div>
              </Field>
              <Field id="ad-alt" label="Alt text" hint="What the picture says, for people who can’t see it.">
                <Input id="ad-alt" value={c.alt} maxLength={150} onChange={(e) => setC({ ...c, alt: e.target.value })} />
              </Field>
              <Field id="ad-link" label="Link" hint="Where a click goes: an https:// address, or a page of this site such as /news/ipo.">
                <Input id="ad-link" value={c.link} onChange={(e) => setC({ ...c, link: e.target.value.trim() })} placeholder="https://…" />
              </Field>
              <div className="grid max-w-xs grid-cols-2 gap-3">
                <Field id="ad-w" label="Width (px)">
                  <Input id="ad-w" inputMode="numeric" value={c.width ?? ''} onChange={(e) => setC({ ...c, width: num(e.target.value) })} placeholder="728" />
                </Field>
                <Field id="ad-h" label="Height (px)">
                  <Input id="ad-h" inputMode="numeric" value={c.height ?? ''} onChange={(e) => setC({ ...c, height: num(e.target.value) })} placeholder="90" />
                </Field>
              </div>
            </div>
          ) : null}

          {c?.type === 'video' ? (
            <div className="space-y-4">
              <Field id="ad-video" label="Video" hint="An https:// address of an MP4 or WebM file. It plays muted, on a loop.">
                <Input id="ad-video" value={c.videoUrl} onChange={(e) => setC({ ...c, videoUrl: e.target.value.trim() })} placeholder="https://…/ad.mp4" />
              </Field>
              <Field id="ad-poster" label="Cover picture (optional)" hint="Shown before the video plays, and to readers who turned motion off.">
                <div className="flex gap-2">
                  <Input id="ad-poster" value={c.posterUrl} onChange={(e) => setC({ ...c, posterUrl: e.target.value.trim() })} placeholder="https://…" />
                  <Button type="button" variant="outline" onClick={() => setPicking('poster')}>
                    <ImagePlus /> Library
                  </Button>
                </div>
              </Field>
              <Field id="ad-vlink" label="Link (optional)">
                <Input id="ad-vlink" value={c.link} onChange={(e) => setC({ ...c, link: e.target.value.trim() })} placeholder="https://…" />
              </Field>
              <div className="grid max-w-xs grid-cols-2 gap-3">
                <Field id="ad-vw" label="Width (px)">
                  <Input id="ad-vw" inputMode="numeric" value={c.width ?? ''} onChange={(e) => setC({ ...c, width: num(e.target.value) })} placeholder="640" />
                </Field>
                <Field id="ad-vh" label="Height (px)">
                  <Input id="ad-vh" inputMode="numeric" value={c.height ?? ''} onChange={(e) => setC({ ...c, height: num(e.target.value) })} placeholder="360" />
                </Field>
              </div>
            </div>
          ) : null}

          {(c?.type === 'embed' || c?.type === 'html') && advertising && advertising.networks.length === 0 ? (
            <Alert>
              <AlertDescription>
                Name the ad network under{' '}
                <a href="/admin/settings#ads" className="underline">
                  Site settings › Advertising › Other ad networks
                </a>{' '}
                first. Visitors are asked about it in the cookie banner, and these ads load only for those who allow
                advertising cookies; with no network named, nobody is asked and the ad never shows.
              </AlertDescription>
            </Alert>
          ) : null}

          {c?.type === 'embed' ? (
            <div className="space-y-4">
              <Field id="ad-url" label="Ad page address" hint="An https:// page made to be shown in a frame (your ad network gives it). Shown only to readers who allow advertising cookies.">
                <Input id="ad-url" value={c.url} onChange={(e) => setC({ ...c, url: e.target.value.trim() })} placeholder="https://…" />
              </Field>
              <Field id="ad-eh" label="Height (px)" hint="50 to 1,200.">
                <Input id="ad-eh" inputMode="numeric" value={c.height} onChange={(e) => setC({ ...c, height: num(e.target.value) ?? 0 })} className="max-w-[8rem]" />
              </Field>
            </div>
          ) : null}

          {c?.type === 'html' ? (
            <div className="space-y-4">
              <Field
                id="ad-code"
                label="Ad code"
                hint="Paste the code your ad network gives you. It runs in a sealed frame (it can’t read this site or its visitors’ sign-ins) and only for readers who allow advertising cookies."
              >
                <Textarea
                  id="ad-code"
                  value={c.code}
                  onChange={(e) => setC({ ...c, code: e.target.value })}
                  disabled={codeLocked}
                  rows={8}
                  spellCheck={false}
                  className="font-mono text-xs"
                  placeholder={'<script async src="https://…"></script>'}
                />
              </Field>
              <Field id="ad-ch" label="Height (px)" hint="50 to 1,200: the frame’s height on the page.">
                <Input id="ad-ch" inputMode="numeric" value={c.height} disabled={codeLocked} onChange={(e) => setC({ ...c, height: num(e.target.value) ?? 0 })} className="max-w-[8rem]" />
              </Field>
            </div>
          ) : null}

          {c ? (
            <div className="space-y-2">
              <Label>Preview</Label>
              <div className="rounded-md border bg-muted/30 p-3">
                <p className="mb-2 text-center font-mono text-[10px] font-semibold tracking-widest text-muted-foreground uppercase">Advertisement</p>
                <Preview c={c} />
              </div>
            </div>
          ) : null}

          <div className="space-y-2">
            <Label>Show on</Label>
            <RadioGroup value={draft.device} onValueChange={(v) => setDraft({ ...draft, device: v as AdDevice })} className="flex flex-wrap gap-4">
              {DEVICES.map((d) => (
                <label key={d.value} className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value={d.value} /> {d.label}
                </label>
              ))}
            </RadioGroup>
          </div>

          <Field id="ad-note" label="Note for staff (optional)" hint="Never shown on the site, e.g. “Diwali campaign, ends 15 Nov”.">
            <Input id="ad-note" value={draft.note} maxLength={120} onChange={(e) => setDraft({ ...draft, note: e.target.value })} />
          </Field>

          {error ? (
            <Alert variant="destructive">
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          ) : null}
        </div>

        <DialogFooter className="gap-2">
          {placement.creative ? (
            <Button
              type="button"
              variant="ghost"
              className="mr-auto text-destructive"
              disabled={busy || codeLocked}
              onClick={() => onSave({ ...draft, enabled: false, creative: null })}
            >
              Remove this ad
            </Button>
          ) : null}
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" onClick={() => onSave(draft)} disabled={busy || (draft.enabled && !c)}>
            {busy ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>

        <MediaPicker
          open={picking !== null}
          onOpenChange={(o) => !o && setPicking(null)}
          title={picking === 'poster' ? 'Choose a cover picture' : 'Choose the ad picture'}
          onPick={(asset) => {
            const url = asset.url ?? '';
            if (picking === 'image' && c?.type === 'image') {
              setC({
                ...c,
                imageUrl: url,
                alt: c.alt || asset.alt,
                width: c.width ?? asset.width,
                height: c.height ?? asset.height,
              });
            } else if (picking === 'poster' && c?.type === 'video') {
              setC({ ...c, posterUrl: url });
            }
            setPicking(null);
          }}
        />
      </DialogContent>
    </Dialog>
  );
}
