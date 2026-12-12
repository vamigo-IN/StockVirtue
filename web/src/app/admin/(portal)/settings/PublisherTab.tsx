'use client';

import Link from 'next/link';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { SITE } from '@/lib/site';
import { useSiteContentList } from '@/portal/queries';
import type {
  SiteConfigData,
  SiteConfigView,
  SiteContentItem,
} from '@/portal/types';
import { SaveRow, useGroupForm } from './config-form';

type PageKey = Exclude<
  keyof SiteConfigData['publisher'],
  'foundingDate' | 'otherProfiles'
>;

/**
 * The policy pages, as schema.org names them for a NewsMediaOrganization.
 * `example` is also the address of the draft the API makes for each one
 * (backend site-content/seed/publisher-pages.ts), which the tab suggests.
 */
const PAGES: { key: PageKey; label: string; hint: string; example: string }[] =
  [
    {
      key: 'editorialPolicy',
      label: 'Editorial policy',
      hint: 'How stories are chosen, sourced and written.',
      example: '/editorial-policy',
    },
    {
      key: 'correctionsPolicy',
      label: 'Corrections policy',
      hint: 'How mistakes are fixed and shown to readers.',
      example: '/corrections-policy',
    },
    {
      key: 'ownershipPage',
      label: 'Ownership and funding',
      hint: 'Who owns the newsroom and how it earns money.',
      example: '/ownership-and-funding',
    },
    {
      key: 'teamPage',
      label: 'Team',
      hint: 'The editors and writers (the masthead).',
      example: '/team',
    },
    {
      key: 'ethicsPolicy',
      label: 'Ethics policy',
      hint: 'The code of conduct, e.g. how conflicts of interest are handled.',
      example: '/ethics-policy',
    },
    {
      key: 'factCheckingPolicy',
      label: 'Fact-checking policy',
      hint: 'How facts and figures are checked before publishing.',
      example: '/fact-checking-policy',
    },
    {
      key: 'feedbackPage',
      label: 'Reader feedback',
      hint: 'How readers send feedback or report a mistake.',
      example: '/reader-feedback',
    },
  ];

const PAGE_LINK =
  /^(\/(?!\/)[^\s<>"'`\\]*|https:\/\/[a-z0-9-]+(\.[a-z0-9-]+)+(:\d{2,5})?([/?#][^\s<>"'`\\]*)?)$/i;

const SITE_URL = `${SITE.url}/`;

/**
 * The custom page at a field's suggested address, when it isn't the value
 * already: a link to finish the draft, or "Use" once it is published.
 */
function Suggestion({
  page,
  onUse,
  disabled,
}: {
  page: SiteContentItem | undefined;
  onUse: (path: string) => void;
  disabled: boolean;
}) {
  if (!page?.path) return null;
  if (page.status === 'LIVE') {
    return (
      <p className="text-xs text-muted-foreground">
        Published:{' '}
        <button
          type="button"
          onClick={() => onUse(page.path ?? '')}
          disabled={disabled}
          className="font-mono text-primary underline-offset-4 hover:underline disabled:pointer-events-none disabled:opacity-50"
        >
          use {page.path}
        </button>
      </p>
    );
  }
  return (
    <p className="text-xs text-muted-foreground">
      {page.status === 'HIDDEN' ? 'Unpublished page:' : 'A draft is waiting:'}{' '}
      <Link
        href={`/admin/pages/${encodeURIComponent(page.key)}`}
        className="font-mono text-primary underline-offset-4 hover:underline"
      >
        {page.path}
      </Link>
      . Review it, publish it under Pages, then use it here.
    </p>
  );
}

/**
 * The newsroom as search engines see it: the home page's structured data
 * names the publisher a NewsMediaOrganization with these policy pages, which
 * Google reads as trust signals for news sites, and lists its official
 * profiles.
 */
export function PublisherTab({
  view,
  canEdit,
  canListPages,
}: {
  view: SiteConfigView;
  canEdit: boolean;
  /** Can read the Pages list (settings.read, site.manage or legal.manage): offers its pages. */
  canListPages: boolean;
}) {
  const g = useGroupForm(view, 'publisher');
  const f = g.form;
  const off = !canEdit || g.busy;
  const pages = useSiteContentList(canListPages);
  const items = pages.data?.items ?? [];
  const livePages = items.filter(
    (p) => p.path && (p.status === 'LIVE' || p.status === 'BUILT_IN'),
  );
  const customAt = (path: string) =>
    items.find((p) => p.kind === 'CUSTOM' && p.path === path);

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Policy pages</CardTitle>
          <CardDescription>
            Publish each page under Pages first, then pick it here. Enter a page
            of this site such as{' '}
            <code className="font-mono text-xs">/team</code>, or a full https://
            address. Blank = not listed. Shown in the home page&apos;s
            structured data.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 md:grid-cols-2">
          {PAGES.map((p) => {
            const value = f[p.key];
            const bad = !!value.trim() && !PAGE_LINK.test(value.trim());
            return (
              <div key={p.key} className="space-y-2">
                <Label htmlFor={`publisher-${p.key}`}>{p.label}</Label>
                <Input
                  id={`publisher-${p.key}`}
                  value={value}
                  onChange={(e) => g.set(p.key, e.target.value)}
                  placeholder={`e.g. ${p.example}`}
                  list="publisher-pages"
                  maxLength={300}
                  spellCheck={false}
                  aria-invalid={bad}
                  disabled={off}
                  className="font-mono text-xs"
                />
                <p
                  className={
                    bad
                      ? 'text-xs text-destructive'
                      : 'text-xs text-muted-foreground'
                  }
                >
                  {bad
                    ? 'Enter a page of this site starting with /, or a full https:// address.'
                    : p.hint}
                </p>
                {value.trim() !== p.example ? (
                  <Suggestion
                    page={customAt(p.example)}
                    onUse={(path) => g.set(p.key, path)}
                    disabled={off}
                  />
                ) : null}
              </div>
            );
          })}
          <datalist id="publisher-pages">
            {livePages.map((p) => (
              <option key={p.key} value={p.path ?? ''}>
                {p.title}
              </option>
            ))}
          </datalist>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>About the publication</CardTitle>
          <CardDescription>
            The social links under General are listed automatically, with the
            app&apos;s Play Store page.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid gap-5 md:grid-cols-2">
          <div className="space-y-2">
            <Label htmlFor="publisher-foundingDate">Founded</Label>
            <Input
              id="publisher-foundingDate"
              value={f.foundingDate}
              onChange={(e) => g.set('foundingDate', e.target.value)}
              placeholder="e.g. 2024"
              maxLength={10}
              spellCheck={false}
              disabled={off}
              className="w-48 font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              The year, or the date, the publication started. Blank = not shown.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="publisher-otherProfiles">
              Other official profiles
            </Label>
            <Textarea
              id="publisher-otherProfiles"
              value={f.otherProfiles}
              onChange={(e) => g.set('otherProfiles', e.target.value)}
              rows={4}
              maxLength={4000}
              spellCheck={false}
              disabled={off}
              placeholder={
                'e.g.\nhttps://www.threads.net/@stockvirtue\nhttps://t.me/stockvirtue'
              }
              className="font-mono text-xs"
            />
            <p className="text-xs text-muted-foreground">
              One https:// address per line, at most 10: Threads, Telegram,
              Wikipedia and the like.
            </p>
          </div>
        </CardContent>
      </Card>

      <p className="text-sm text-muted-foreground">
        After saving, check the result with Google&apos;s{' '}
        <a
          href={`https://search.google.com/test/rich-results?url=${encodeURIComponent(SITE_URL)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline-offset-4 hover:underline"
        >
          Rich Results Test
        </a>{' '}
        or the{' '}
        <a
          href={`https://validator.schema.org/#url=${encodeURIComponent(SITE_URL)}`}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline-offset-4 hover:underline"
        >
          Schema Markup Validator
        </a>
        .
      </p>

      <SaveRow
        canEdit={canEdit}
        permission="seo.update"
        dirty={g.dirty}
        busy={g.busy}
        onSave={() =>
          void g.save('Saved. The home page’s structured data now lists these.')
        }
        onDiscard={g.reset}
      />
    </div>
  );
}
