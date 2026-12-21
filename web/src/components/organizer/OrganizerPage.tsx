'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, ExternalLink, ImageUp, Loader2, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { errorMessage, orgApi } from '@/organizer/api';
import { shrinkLogo } from '@/organizer/shrink-logo';
import type { OrganizerProfile } from '@/organizer/types';

const PROFILE_KEY = ['organizer', 'profile'] as const;

/**
 * "Your page" (owner, 18 Dec 2026): the organizer's logo, which is on every
 * certificate, and what their public page says about them.
 */
export function OrganizerPage() {
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: PROFILE_KEY,
    queryFn: () => orgApi<OrganizerProfile>('organizer/profile'),
  });
  const update = (p: OrganizerProfile) => queryClient.setQueryData(PROFILE_KEY, p);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Your page</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
          What people see about you on the StockVirtue website, in the app and
          on certificates.
        </p>
      </div>
      {q.isPending ? (
        <>
          <Skeleton className="h-40 rounded-xl" />
          <Skeleton className="h-56 rounded-xl" />
        </>
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(q.error)}</AlertDescription>
        </Alert>
      ) : (
        <>
          <PublicPage profile={q.data} />
          <LogoCard profile={q.data} onChange={update} />
          <AboutCard profile={q.data} onChange={update} />
        </>
      )}
    </div>
  );
}

function PublicPage({ profile }: { profile: OrganizerProfile }) {
  const [copied, setCopied] = useState(false);
  async function copy() {
    try {
      await navigator.clipboard.writeText(profile.pageUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Couldn't copy. Select the address and copy it yourself.");
    }
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle>On the website</CardTitle>
        <CardDescription>
          Anyone with this address sees your name, your city and website, and
          all your tournaments, public and private. It never shows a join code.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3">
        <span className="min-w-0 rounded-lg border bg-muted px-3 py-2 text-sm break-all">
          {profile.pageUrl}
        </span>
        <Button variant="outline" size="sm" onClick={() => void copy()}>
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
        <Button variant="outline" size="sm" asChild>
          <a href={profile.pageUrl} target="_blank" rel="noopener">
            <ExternalLink /> Open
          </a>
        </Button>
      </CardContent>
    </Card>
  );
}

function LogoCard({
  profile,
  onChange,
}: {
  profile: OrganizerProfile;
  onChange: (p: OrganizerProfile) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'upload' | 'remove' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(what: 'upload' | 'remove', work: () => Promise<OrganizerProfile>) {
    setBusy(what);
    setError(null);
    try {
      onChange(await work());
      toast.success(what === 'upload' ? 'Your logo is up.' : 'Logo removed.');
    } catch (err) {
      setError(
        err instanceof Error && err.message ? err.message : errorMessage(err),
      );
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Logo</CardTitle>
        <CardDescription>
          It goes beside StockVirtue&apos;s on every certificate, past ones
          too, and on your page. Without one, certificates carry your name.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* As on a certificate: white paper, so a white logo shows its problem. */}
        <div className="flex min-h-28 items-center justify-center gap-5 rounded-lg border bg-white px-6 py-5">
          {profile.logo ? (
            // eslint-disable-next-line @next/next/no-img-element -- a small WebP from our own media host
            <img
              src={profile.logo.url}
              width={profile.logo.width}
              height={profile.logo.height}
              alt={`${profile.orgName} logo`}
              className="h-auto max-h-20 w-auto max-w-[45%] object-contain"
            />
          ) : (
            <span className="max-w-[45%] text-right text-lg font-bold text-balance text-zinc-900">
              {profile.orgName}
            </span>
          )}
          <span className="text-xl text-zinc-500">×</span>
          {/* eslint-disable-next-line @next/next/no-img-element -- the site's own logo file */}
          <img
            src="/logo.png"
            width={567}
            height={144}
            alt="StockVirtue"
            className="h-auto max-h-12 w-auto max-w-[45%] object-contain"
          />
        </div>
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-3">
          <input
            ref={input}
            id="logo-file"
            type="file"
            accept="image/png,image/jpeg,image/webp,image/svg+xml"
            className="sr-only"
            tabIndex={-1}
            aria-label="Logo file"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (!file) return;
              void run('upload', async () =>
                orgApi<OrganizerProfile>('organizer/profile/logo', {
                  method: 'PUT',
                  upload: await shrinkLogo(file),
                }),
              );
            }}
          />
          <Button
            type="button"
            variant="outline"
            disabled={busy !== null}
            onClick={() => input.current?.click()}
          >
            {busy === 'upload' ? <Loader2 className="animate-spin" /> : <ImageUp />}
            {profile.logo ? 'Replace it' : 'Upload a logo'}
          </Button>
          {profile.logo && (
            <Button
              type="button"
              variant="ghost"
              disabled={busy !== null}
              onClick={() =>
                void run('remove', () =>
                  orgApi<OrganizerProfile>('organizer/profile/logo', {
                    method: 'DELETE',
                  }),
                )
              }
            >
              {busy === 'remove' ? <Loader2 className="animate-spin" /> : <Trash2 />}
              Remove it
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          PNG, JPEG, WebP or SVG. One with a transparent or white background
          looks best. Use only a logo your organization may use.
        </p>
      </CardContent>
    </Card>
  );
}

function AboutCard({
  profile,
  onChange,
}: {
  profile: OrganizerProfile;
  onChange: (p: OrganizerProfile) => void;
}) {
  const [about, setAbout] = useState(profile.about ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = about.trim() !== (profile.about ?? '');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const saved = await orgApi<OrganizerProfile>('organizer/profile', {
        method: 'PATCH',
        body: { about },
      });
      onChange(saved);
      setAbout(saved.about ?? '');
      toast.success('Saved.');
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>About you (optional)</CardTitle>
        <CardDescription>
          A few words at the top of your page: who you are and who your
          tournaments are for.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={save} className="space-y-3">
          <Label htmlFor="about" className="sr-only">
            About you
          </Label>
          <Textarea
            id="about"
            value={about}
            onChange={(e) => setAbout(e.target.value)}
            maxLength={profile.aboutMax}
            rows={4}
            placeholder="e.g. The finance club of City College, Nagpur. We run a trading league every term, open to all students."
          />
          <p className="text-xs text-muted-foreground">
            {about.length} of {profile.aboutMax} characters. Everyone can read
            it, so leave out phone numbers and email addresses.
          </p>
          {error && (
            <p className="text-sm text-destructive" role="alert">
              {error}
            </p>
          )}
          <Button type="submit" disabled={busy || !changed}>
            {busy && <Loader2 className="animate-spin" />}
            Save
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
