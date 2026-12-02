'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, ExternalLink, Plus, RotateCcw, Save, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { QueryError, RowsSkeleton } from '@/components/portal/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { api, ApiError, errorMessage } from '@/portal/api';
import { formatDateTime } from '@/portal/format';
import { qk, useNewsHubs } from '@/portal/queries';
import type { NewsHubsView } from '@/portal/types';

type HubSlug = NewsHubsView['hubs'][number]['slug'];
type Picks = Record<HubSlug, string[]>;

const picksOf = (v: NewsHubsView): Picks =>
  Object.fromEntries(v.hubs.map((h) => [h.slug, [...h.categoryIds]])) as Picks;

/**
 * News homepage › Section pages (owner, 2 Dec 2026): which categories the
 * Markets, IPOs, Commodities and Learn pages show, one or more each, in
 * order. A page shows its categories' stories (with their sub-categories),
 * newest first. Saved on its own (PUT /api/v1/staff/site/hubs, site.manage);
 * the website refreshes within seconds.
 */
export function HubsCard() {
  const qc = useQueryClient();
  const query = useNewsHubs();
  const [picks, setPicks] = useState<Picks | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (query.data && !picks) setPicks(picksOf(query.data));
  }, [query.data, picks]);

  const dirty = useMemo(
    () => !!picks && !!query.data && JSON.stringify(picks) !== JSON.stringify(picksOf(query.data)),
    [picks, query.data],
  );

  if (query.error) {
    return <QueryError error={errorMessage(query.error)} onRetry={() => void query.refetch()} />;
  }
  if (!query.data || !picks) return <RowsSkeleton rows={4} />;
  const view = query.data;
  const byId = new Map(view.categories.map((c) => [c.id, c]));
  const nameOf = (id: string) => {
    const c = byId.get(id);
    if (!c) return 'A deleted category';
    return c.parent ? `${c.parent.name} › ${c.name}` : c.name;
  };

  const set = (slug: HubSlug, ids: string[]) => setPicks({ ...picks, [slug]: ids });
  const move = (slug: HubSlug, i: number, d: -1 | 1) => {
    const next = picks[slug].slice();
    const [x] = next.splice(i, 1);
    next.splice(i + d, 0, x);
    set(slug, next);
  };

  async function save() {
    if (!picks) return;
    setBusy(true);
    try {
      const next = await api<NewsHubsView>('staff/site/hubs', {
        method: 'PUT',
        body: { version: view.version, hubs: picks },
      });
      qc.setQueryData(qk.newsHubs, next);
      setPicks(picksOf(next));
      toast.success('Saved. The section pages show these categories within a few seconds.');
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        toast.error(err.message);
        setPicks(null);
        await query.refetch();
      } else {
        toast.error(errorMessage(err));
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="mt-6">
      <CardHeader>
        <CardTitle>Section pages</CardTitle>
        <CardDescription>
          Choose the categories each section page shows: one or more, in the order you want. A page lists the stories of its
          categories and their sub-categories, newest first, and links to each category under its heading.
          {view.updatedAt ? (
            <span className="mt-1 block text-xs">
              Last saved {formatDateTime(view.updatedAt)}
              {view.updatedBy ? ` by ${view.updatedBy.displayName}` : ''}.
            </span>
          ) : null}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {view.hubs.map((hub) => {
          const ids = picks[hub.slug];
          const free = view.categories.filter((c) => !ids.includes(c.id));
          const own = view.categories.find((c) => c.slug === hub.slug && c.isActive);
          return (
            <div key={hub.slug} className="rounded-lg border p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-medium">{hub.title}</h3>
                  <a
                    href={hub.path}
                    target="_blank"
                    rel="noopener"
                    className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:underline"
                  >
                    stockvirtue.com{hub.path} <ExternalLink className="size-3" />
                  </a>
                </div>
                <Badge variant={ids.length ? 'default' : 'secondary'}>
                  {ids.length ? `${ids.length} ${ids.length === 1 ? 'category' : 'categories'}` : 'Not chosen'}
                </Badge>
              </div>

              {ids.length === 0 ? (
                <p className="mt-3 text-sm text-muted-foreground">
                  {own
                    ? `Until you choose, this page shows the “${own.name}” category (its address is “${hub.slug}”).`
                    : 'No category chosen and none is called “' + hub.slug + '”, so this page shows no stories. Add at least one.'}
                </p>
              ) : (
                <ol className="mt-3 space-y-1.5">
                  {ids.map((id, i) => {
                    const c = byId.get(id);
                    return (
                      <li key={id} className="flex items-center gap-2 rounded-md bg-muted/50 px-2 py-1.5 text-sm">
                        <span className="w-5 text-right text-xs tabular-nums text-muted-foreground">{i + 1}</span>
                        <span className="min-w-0 flex-1 truncate">
                          {nameOf(id)}
                          {c && !c.isActive ? <span className="ml-2 text-xs text-warning">(hidden category: shows nothing)</span> : null}
                          {c ? <span className="ml-2 text-xs text-muted-foreground">{c.stories} published</span> : null}
                        </span>
                        <Button type="button" variant="ghost" size="icon" className="size-7" disabled={i === 0} onClick={() => move(hub.slug, i, -1)} aria-label={`Move ${nameOf(id)} up`}>
                          <ArrowUp />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="size-7" disabled={i === ids.length - 1} onClick={() => move(hub.slug, i, 1)} aria-label={`Move ${nameOf(id)} down`}>
                          <ArrowDown />
                        </Button>
                        <Button type="button" variant="ghost" size="icon" className="size-7" onClick={() => set(hub.slug, ids.filter((x) => x !== id))} aria-label={`Remove ${nameOf(id)}`}>
                          <X />
                        </Button>
                      </li>
                    );
                  })}
                </ol>
              )}

              {ids.length < view.maxPerHub && free.length > 0 ? (
                <div className="mt-3 flex items-center gap-2">
                  <Plus className="size-4 text-muted-foreground" aria-hidden="true" />
                  <Select value="" onValueChange={(id) => set(hub.slug, [...ids, id])}>
                    <SelectTrigger className="h-8 w-72 max-w-full" aria-label={`Add a category to ${hub.title}`}>
                      <SelectValue placeholder="Add a category…" />
                    </SelectTrigger>
                    <SelectContent>
                      {free.map((c) => (
                        <SelectItem key={c.id} value={c.id}>
                          {nameOf(c.id)}
                          {c.isActive ? '' : ' (hidden)'}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              ) : null}
            </div>
          );
        })}

        <div className="flex flex-wrap gap-2 border-t pt-4">
          <Button type="button" onClick={() => void save()} disabled={!dirty || busy}>
            <Save /> {busy ? 'Saving…' : 'Save section pages'}
          </Button>
          <Button type="button" variant="outline" onClick={() => setPicks(picksOf(view))} disabled={!dirty || busy}>
            <RotateCcw /> Undo changes
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
