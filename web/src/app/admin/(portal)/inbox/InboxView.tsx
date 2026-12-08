'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Inbox, Plus, Radio, Search } from 'lucide-react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChoiceSelect } from '@/components/editor/widget-form/pickers';
import {
  EmptyState,
  PageHeader,
  QueryError,
  RowsSkeleton,
} from '@/components/portal/common';
import { usePortalMe } from '@/components/portal/PortalShell';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { can } from '@/portal/access';
import { api, errorMessage } from '@/portal/api';
import {
  invalidateArticles,
  invalidateIncoming,
  useAiStatus,
  useSourceItems,
  useSources,
} from '@/portal/queries';
import type { ItemBulkAction, ItemStatus, SourceItem } from '@/portal/types';
import { DraftPreviewDialog } from './DraftPreviewDialog';
import {
  actionsFor,
  items as itemsWord,
  ItemsBulkBar,
  ItemsBulkDialog,
  type ItemsTarget,
} from './InboxBulk';
import { ItemCard } from './ItemCard';
import { ManualItemDialog } from './ManualItemDialog';

/** What's selected for bulk actions, and the filters it was chosen under. */
interface Selection {
  key: string;
  ids: ReadonlySet<string>;
  /** "Select everything that matches": the action goes by the filters. */
  all: { total: number; asOf: string } | null;
}

const TABS: { value: ItemStatus | 'ALL'; label: string }[] = [
  { value: 'NEW', label: 'New' },
  { value: 'DRAFTED', label: 'Started' },
  { value: 'DUPLICATE', label: 'Duplicates' },
  { value: 'DISMISSED', label: 'Dismissed' },
  { value: 'ALL', label: 'All' },
];

/**
 * Incoming news (spec §8, steps 8–11): items from the sources waiting for a
 * person. Starting a story makes an ordinary draft, which goes through
 * review and approval like any other; nothing here is ever published.
 */
export function InboxView() {
  const me = usePortalMe();
  const qc = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const [status, setStatus] = useState(params.get('status') ?? 'NEW');
  const [sourceId, setSourceId] = useState(params.get('source') ?? 'all');
  const [text, setText] = useState(params.get('q') ?? '');
  const [q, setQ] = useState(text);
  const [page, setPage] = useState(1);
  const [busy, setBusy] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);

  const canTriage = can(me, 'news.create');
  const canDelete = canTriage && can(me, 'sources.update');
  const canSubmit = can(me, 'sources.create');
  const ai = useAiStatus(can(me, 'ai.use'));
  const canAiDraft =
    can(me, 'ai.use') &&
    !!ai.data?.ready &&
    !!ai.data.tasks.find((t) => t.task === 'DRAFT_FROM_SOURCE')?.enabled;

  useEffect(() => {
    const t = setTimeout(() => setQ(text.trim()), 300);
    return () => clearTimeout(t);
  }, [text]);
  useEffect(() => setPage(1), [status, sourceId, q]);
  // Keep the address in step, so links (and the editors' email) open this view.
  useEffect(() => {
    const sp = new URLSearchParams();
    if (status !== 'NEW') sp.set('status', status);
    if (sourceId !== 'all') sp.set('source', sourceId);
    if (q) sp.set('q', q);
    router.replace(`/admin/inbox${sp.size ? `?${sp.toString()}` : ''}`, {
      scroll: false,
    });
  }, [status, sourceId, q, router]);

  const items = useSourceItems({
    status,
    sourceId: sourceId === 'all' ? undefined : sourceId,
    q: q || undefined,
    page,
  });
  const sources = useSources();
  const manualSources = (sources.data ?? []).filter((s) => s.format === 'NONE');

  // Bulk actions. A selection belongs to the filters it was made under:
  // changing them clears it (state adjusted while rendering, as React
  // advises for derived resets); turning pages keeps it.
  const filters = {
    status,
    sourceId: sourceId === 'all' ? undefined : sourceId,
    q: q || undefined,
  };
  const filtersKey = JSON.stringify(filters);
  const [sel, setSel] = useState<Selection>(() => ({
    key: filtersKey,
    ids: new Set(),
    all: null,
  }));
  if (sel.key !== filtersKey) {
    setSel({ key: filtersKey, ids: new Set(), all: null });
  }
  const [running, setRunning] = useState<{
    action: ItemBulkAction;
    target: ItemsTarget;
    /** A card's own Delete, not the bulk bar. */
    card?: string;
  } | null>(null);
  const bulkActions =
    canTriage && status !== 'DRAFTED' ? actionsFor(status, canDelete) : [];
  // Items a story was started from take no bulk action.
  const shown = (items.data?.items ?? []).filter(
    (i) => i.status !== 'DRAFTED',
  );
  const shownIds = shown.map((i) => i.id);
  const shownSelected = shownIds.filter((id) => sel.ids.has(id)).length;
  const allShown = shown.length > 0 && shownSelected === shown.length;
  const total = items.data?.total ?? 0;

  function toggle(id: string, on: boolean) {
    setSel((cur) => {
      // Unticking one of "everything that matches" keeps the rest shown.
      const ids = new Set(cur.all ? shownIds : cur.ids);
      if (on) ids.add(id);
      else ids.delete(id);
      return { ...cur, ids, all: null };
    });
  }
  function selectShown(on: boolean) {
    setSel((cur) => ({
      ...cur,
      ids: on
        ? new Set([...cur.ids, ...shownIds])
        : new Set([...cur.ids].filter((id) => !shownIds.includes(id))),
      all: null,
    }));
  }
  function keepSelected(ids: Iterable<string>) {
    setSel((cur) => ({ ...cur, ids: new Set(ids), all: null }));
  }
  function bulk(action: ItemBulkAction) {
    if (sel.all) {
      setRunning({
        action,
        target: {
          kind: 'all',
          total: sel.all.total,
          filters,
          before: sel.all.asOf,
        },
      });
    } else {
      setRunning({ action, target: { kind: 'ids', ids: [...sel.ids] } });
    }
  }

  // While an AI draft is being written, check back every few seconds.
  const drafting = items.data?.items.some(
    (i) =>
      i.aiDraft &&
      (i.aiDraft.status === 'QUEUED' || i.aiDraft.status === 'RUNNING'),
  );
  const { refetch } = items;
  useEffect(() => {
    if (!drafting) return;
    const t = setInterval(() => void refetch(), 3_000);
    return () => clearInterval(t);
  }, [drafting, refetch]);

  async function run(item: SourceItem, fn: () => Promise<void>) {
    setBusy(item.id);
    try {
      await fn();
    } catch (err) {
      toast.error(errorMessage(err));
      invalidateIncoming(qc);
    } finally {
      setBusy(null);
    }
  }

  const start = (item: SourceItem, aiJobId?: string) =>
    run(item, async () => {
      const res = await api<{ articleId: string }>(
        `staff/source-items/${item.id}/story`,
        {
          method: 'POST',
          body: aiJobId ? { aiJobId } : {},
        },
      );
      invalidateIncoming(qc);
      invalidateArticles(qc);
      toast.success(
        aiJobId
          ? 'Story started from the AI draft. Check every fact before sending it for review.'
          : 'Story started. Write it in your own words, then send it for review.',
      );
      router.push(`/admin/articles/${res.articleId}`);
    });

  const aiDraft = (item: SourceItem) =>
    run(item, async () => {
      await api('staff/ai/jobs', {
        method: 'POST',
        body: { task: 'DRAFT_FROM_SOURCE', sourceItemId: item.id },
      });
      toast.success('The AI is drafting it. It appears here when ready.');
      invalidateIncoming(qc);
    });

  const dismiss = (item: SourceItem) =>
    run(item, async () => {
      await api(`staff/source-items/${item.id}/dismiss`, { method: 'POST' });
      invalidateIncoming(qc);
      toast.success('Dismissed.', {
        action: { label: 'Undo', onClick: () => void restore(item) },
      });
    });

  const restore = (item: SourceItem) =>
    run(item, async () => {
      await api(`staff/source-items/${item.id}/restore`, { method: 'POST' });
      invalidateIncoming(qc);
      toast.success('Restored to New.');
    });

  /** The toast's Undo after a bulk dismissal: those items back to New. */
  async function undoDismiss(ids: string[]) {
    try {
      for (let i = 0; i < ids.length; i += 100) {
        await api('staff/source-items/bulk', {
          method: 'POST',
          body: { action: 'restore', ids: ids.slice(i, i + 100) },
        });
      }
      toast.success(`Restored ${itemsWord(ids.length)} to New.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      invalidateIncoming(qc);
    }
  }

  const counts = items.data?.counts;
  const countAll = counts
    ? Object.values(counts).reduce((a, b) => a + b, 0)
    : 0;
  const pages = items.data
    ? Math.ceil(items.data.total / items.data.pageSize)
    : 1;
  const previewItem = items.data?.items.find((i) => i.id === preview);

  return (
    <div>
      <PageHeader
        title="Incoming news"
        description="Items from your news sources, checked for duplicates and matched to listed companies. Start a story to write one up: it is your draft, and goes through review like any story. Nothing here is published."
        actions={
          <>
            <Button variant="outline" asChild>
              <Link href="/admin/sources">
                <Radio /> News sources
              </Link>
            </Button>
            {canSubmit && (
              <Button onClick={() => setAdding(true)}>
                <Plus /> Add a tip
              </Button>
            )}
          </>
        }
      />

      <div className="mb-4 flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
        <Tabs value={status} onValueChange={setStatus}>
          <TabsList className="h-auto flex-wrap">
            {TABS.map((t) => (
              <TabsTrigger key={t.value} value={t.value}>
                {t.label}
                {counts && (
                  <span className="ml-1 text-xs text-muted-foreground tabular-nums">
                    {t.value === 'ALL' ? countAll : counts[t.value]}
                  </span>
                )}
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        <div className="grid gap-3 sm:grid-cols-[220px_260px]">
          <ChoiceSelect
            id="inbox-source"
            label="Source"
            value={sourceId}
            onChange={setSourceId}
            choices={[
              { value: 'all', label: 'All sources' },
              ...(sources.data ?? []).map((s) => ({
                value: s.id,
                label: s.name,
              })),
            ]}
          />
          <div className="space-y-1.5">
            <label htmlFor="inbox-q" className="text-sm font-medium">
              Search headlines
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                id="inbox-q"
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="e.g. repo rate"
                className="pl-8"
              />
            </div>
          </div>
        </div>
      </div>

      {items.error ? (
        <QueryError error={items.error} onRetry={() => void items.refetch()} />
      ) : !items.data ? (
        <RowsSkeleton rows={5} />
      ) : items.data.items.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={status === 'NEW' && !q ? 'Nothing new' : 'No items here'}
        >
          {sources.data && sources.data.length === 0 ? (
            <>
              No sources yet.{' '}
              <Link href="/admin/sources" className="underline">
                Add a news source
              </Link>{' '}
              and its items will appear here.
            </>
          ) : status === 'NEW' && !q ? (
            'New items appear here as the newsroom worker fetches your sources.'
          ) : (
            'Try another tab, source or search.'
          )}
        </EmptyState>
      ) : (
        <div className="space-y-3">
          {bulkActions.length > 0 && shown.length > 0 && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border bg-muted/40 px-4 py-2 text-sm">
              <Checkbox
                checked={
                  sel.all || allShown
                    ? true
                    : shownSelected > 0
                      ? 'indeterminate'
                      : false
                }
                onCheckedChange={(v) => selectShown(v === true)}
                aria-label="Select every item on this page"
              />
              <span className="text-muted-foreground">
                {sel.all
                  ? `All ${itemsWord(sel.all.total)} that match are selected.`
                  : sel.ids.size
                    ? `${itemsWord(sel.ids.size)} selected`
                    : `Select the ${itemsWord(shown.length)} on this page`}
              </span>
              {allShown && !sel.all && total > shown.length && (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto p-0"
                  onClick={() =>
                    setSel((cur) => ({
                      ...cur,
                      all: items.data
                        ? { total, asOf: items.data.asOf }
                        : null,
                    }))
                  }
                >
                  Select all {itemsWord(total)} that match
                </Button>
              )}
            </div>
          )}
          {items.data.items.map((item) => (
            <ItemCard
              key={item.id}
              item={item}
              canTriage={canTriage}
              canAiDraft={canAiDraft}
              busy={busy === item.id}
              onStart={() => void start(item)}
              onAiDraft={() => void aiDraft(item)}
              onPreview={() => setPreview(item.id)}
              onDismiss={() => void dismiss(item)}
              onRestore={() => void restore(item)}
              canDelete={canDelete}
              onDelete={() =>
                setRunning({
                  action: 'delete',
                  target: { kind: 'ids', ids: [item.id] },
                  card: item.id,
                })
              }
              {...(bulkActions.length > 0 && item.status !== 'DRAFTED'
                ? {
                    selected: !!sel.all || sel.ids.has(item.id),
                    onSelect: (on: boolean) => toggle(item.id, on),
                  }
                : {})}
            />
          ))}
          {pages > 1 && (
            <div className="flex items-center justify-end gap-2 pt-2 text-sm">
              <Button
                variant="outline"
                size="sm"
                disabled={page <= 1}
                onClick={() => setPage(page - 1)}
              >
                Newer
              </Button>
              <span className="text-muted-foreground tabular-nums">
                Page {page} of {pages}
              </span>
              <Button
                variant="outline"
                size="sm"
                disabled={page >= pages}
                onClick={() => setPage(page + 1)}
              >
                Older
              </Button>
            </div>
          )}
        </div>
      )}

      {bulkActions.length > 0 && (sel.all || sel.ids.size > 0) && (
        <ItemsBulkBar
          label={
            sel.all
              ? `All ${itemsWord(sel.all.total)} that match`
              : `${itemsWord(sel.ids.size)} selected`
          }
          actions={bulkActions}
          onAction={bulk}
          onClear={() => keepSelected([])}
        />
      )}
      {running && (
        <ItemsBulkDialog
          action={running.action}
          target={running.target}
          onClose={() => setRunning(null)}
          onFinished={(keep) => {
            const card = running.card;
            if (card) {
              // A card's own Delete: only that item leaves the selection.
              if (!keep.includes(card)) toggle(card, false);
            } else {
              keepSelected(keep);
            }
          }}
          onUndo={(ids) => void undoDismiss(ids)}
        />
      )}
      <DraftPreviewDialog
        itemId={preview}
        onOpenChange={(o) => !o && setPreview(null)}
        busy={!!busy}
        onUse={(aiJobId) => {
          if (previewItem) void start(previewItem, aiJobId);
        }}
      />
      <ManualItemDialog
        open={adding}
        onOpenChange={setAdding}
        manualSources={manualSources}
        onAdded={() => invalidateIncoming(qc)}
      />
    </div>
  );
}
