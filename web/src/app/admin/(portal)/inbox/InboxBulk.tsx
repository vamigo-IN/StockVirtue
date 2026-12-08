'use client';

import { useQueryClient } from '@tanstack/react-query';
import { type LucideIcon, RotateCcw, Trash2, X } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api, errorMessage } from '@/portal/api';
import { invalidateIncoming } from '@/portal/queries';
import type {
  ItemBulkAction,
  ItemBulkOutcome,
  ItemsBulkAllResult,
  ItemsBulkResult,
} from '@/portal/types';

/** The most items one request may name (the API's ITEM_BULK_MAX). */
const CHUNK = 100;

/** "1 item", "37 items", "1,204 items". */
export const items = (n: number) =>
  `${n.toLocaleString('en-IN')} ${n === 1 ? 'item' : 'items'}`;

interface ActionSpec {
  label: string;
  icon: LucideIcon;
  title: (n: string) => string;
  /** What happens, and which items are left as they are. */
  description: string;
  confirm: (n: string) => string;
  destructive?: boolean;
  done: (n: string) => string;
}

const ACTIONS: Record<ItemBulkAction, ActionSpec> = {
  dismiss: {
    label: 'Dismiss',
    icon: X,
    title: (n) => `Dismiss ${n}?`,
    description:
      'They move to Dismissed, where they can be restored. Items a story was started from, and ones already dismissed, are left as they are.',
    confirm: (n) => `Dismiss ${n}`,
    done: (n) => `Dismissed ${n}.`,
  },
  restore: {
    label: 'Restore',
    icon: RotateCcw,
    title: (n) => `Restore ${n}?`,
    description:
      'They go back to New. Items that aren’t dismissed are left as they are.',
    confirm: (n) => `Restore ${n}`,
    done: (n) => `Restored ${n} to New.`,
  },
  delete: {
    label: 'Delete',
    icon: Trash2,
    title: (n) => `Delete ${n} for good?`,
    description:
      'They leave Incoming news and can’t be brought back. Their sources can’t send them again either: only the headline and link are kept, to recognise them, and those go after 120 days. Items a story was started from stay, as the story’s source.',
    confirm: (n) => `Delete ${n}`,
    destructive: true,
    done: (n) => `Deleted ${n}.`,
  },
};

/** The actions that fit a tab: dismissed items restore, others dismiss. */
export function actionsFor(
  status: string,
  canDelete: boolean,
): ItemBulkAction[] {
  const list: ItemBulkAction[] =
    status === 'DISMISSED'
      ? ['restore']
      : status === 'ALL'
        ? ['dismiss', 'restore']
        : ['dismiss'];
  return canDelete ? [...list, 'delete'] : list;
}

/**
 * The bar of bulk actions: it stays at the foot of the screen while items
 * are selected, with how many, Clear, and the actions that fit the tab.
 */
export function ItemsBulkBar({
  label,
  actions,
  onAction,
  onClear,
}: {
  /** "12 items selected", "All 4,312 that match are selected". */
  label: string;
  actions: ItemBulkAction[];
  onAction: (a: ItemBulkAction) => void;
  onClear: () => void;
}) {
  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-lg border bg-background/95 p-2 shadow-lg backdrop-blur"
    >
      <span className="px-2 text-sm font-medium" aria-live="polite">
        {label}
      </span>
      <Button variant="ghost" size="sm" onClick={onClear}>
        <X /> Clear
      </Button>
      <div className="flex-1" />
      {actions.map((a) => {
        const spec = ACTIONS[a];
        return (
          <Button
            key={a}
            size="sm"
            variant={spec.destructive ? 'destructive' : 'outline'}
            onClick={() => onAction(a)}
          >
            <spec.icon /> {spec.label}
          </Button>
        );
      })}
    </div>
  );
}

/** Ticked items by id, or everything the list's filters match. */
export type ItemsTarget =
  | { kind: 'ids'; ids: string[] }
  | {
      kind: 'all';
      total: number;
      /** The list's filters, as staff/source-items takes them. */
      filters: Record<string, string | undefined>;
      /** When the list was counted (the API's asOf). */
      before: string;
    };

interface Run {
  results: ItemBulkOutcome[];
  /** A request that failed outright; the items after it weren't sent. */
  error: string | null;
}

/**
 * Confirm a bulk action, run it and report. Ticked items go to POST
 * staff/source-items/bulk in turns of CHUNK; "everything that matches" is
 * one POST staff/source-items/bulk-all with the list's filters. When all
 * went well it closes with a toast (a dismissal offers Undo); otherwise it
 * lists what was left and why. `onFinished` gets the items to keep
 * selected: failed ones and any not sent. Mount it per run.
 */
export function ItemsBulkDialog({
  action,
  target,
  onClose,
  onFinished,
  onUndo,
}: {
  action: ItemBulkAction;
  target: ItemsTarget;
  onClose: () => void;
  onFinished: (keep: string[]) => void;
  /** Restores these after a dismissal (the toast's Undo). */
  onUndo?: (ids: string[]) => void;
}) {
  const qc = useQueryClient();
  const spec = ACTIONS[action];
  const count = target.kind === 'ids' ? target.ids.length : target.total;
  const n =
    target.kind === 'all' ? `all ${items(count)} that match` : items(count);
  const [sent, setSent] = useState<number | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const busy = sent !== null;

  async function startAll(t: Extract<ItemsTarget, { kind: 'all' }>) {
    setSent(0);
    try {
      const res = await api<ItemsBulkAllResult>('staff/source-items/bulk-all', {
        method: 'POST',
        body: { action, ...t.filters, before: t.before },
      });
      invalidateIncoming(qc);
      onFinished([]);
      const left = res.left
        ? ` ${items(res.left)} left as they were (a story was started from them, or nothing to change).`
        : '';
      toast.success(`${spec.done(items(res.changed))}${left}`);
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
      setSent(null);
    }
  }

  async function startIds(ids: string[]) {
    setSent(0);
    const results: ItemBulkOutcome[] = [];
    let error: string | null = null;
    for (let i = 0; i < ids.length; i += CHUNK) {
      try {
        const res = await api<ItemsBulkResult>('staff/source-items/bulk', {
          method: 'POST',
          body: { action, ids: ids.slice(i, i + CHUNK) },
        });
        results.push(...res.results);
      } catch (err) {
        error = errorMessage(err);
        break;
      }
      setSent(Math.min(i + CHUNK, ids.length));
    }
    invalidateIncoming(qc);
    const answered = new Set(results.map((r) => r.id));
    onFinished([
      ...results
        .filter((r) => r.outcome === 'failed' && r.title)
        .map((r) => r.id),
      ...ids.filter((id) => !answered.has(id)),
    ]);
    setSent(null);
    const done = results.filter((r) => r.outcome === 'done').map((r) => r.id);
    if (!error && done.length === results.length) {
      toast.success(
        spec.done(items(done.length)),
        action === 'dismiss' && onUndo
          ? { action: { label: 'Undo', onClick: () => onUndo(done) } }
          : undefined,
      );
      onClose();
      return;
    }
    setRun({ results, error });
  }

  function start() {
    if (target.kind === 'all') void startAll(target);
    else void startIds(target.ids);
  }

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg" showCloseButton={!busy}>
        <DialogHeader>
          <DialogTitle>
            {!run
              ? spec.title(n)
              : run.error
                ? 'Stopped before the end'
                : 'Finished, with exceptions'}
          </DialogTitle>
          <DialogDescription>
            {run
              ? `${spec.label}: what happened.`
              : target.kind === 'all'
                ? `${spec.description} Items that arrive from now on aren’t affected.`
                : spec.description}
          </DialogDescription>
        </DialogHeader>
        {run ? <RunReport run={run} /> : null}
        {sent !== null && target.kind === 'ids' && count > CHUNK ? (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {sent.toLocaleString('en-IN')} of {items(count)} sent…
          </p>
        ) : null}
        <DialogFooter>
          {run ? (
            <Button onClick={onClose}>Close</Button>
          ) : (
            <>
              <Button variant="outline" onClick={onClose} disabled={busy}>
                Cancel
              </Button>
              <Button
                variant={spec.destructive ? 'destructive' : 'default'}
                onClick={start}
                disabled={busy}
              >
                {busy ? 'Working…' : spec.confirm(n)}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Done, left by reason, and each failure with its headline and why. */
function RunReport({ run }: { run: Run }) {
  const done = run.results.filter((r) => r.outcome === 'done').length;
  const failed = run.results.filter((r) => r.outcome === 'failed');
  const skipped = new Map<string, number>();
  for (const r of run.results) {
    if (r.outcome !== 'skipped') continue;
    const why = r.message ?? 'Nothing to change.';
    skipped.set(why, (skipped.get(why) ?? 0) + 1);
  }
  return (
    <div className="space-y-3 text-sm">
      <p>
        <span className="font-medium">{items(done)} done.</span>
        {failed.length
          ? ` ${failed.length.toLocaleString('en-IN')} failed.`
          : ''}
      </p>
      {run.error ? (
        <p className="text-destructive">
          {run.error} The items after that weren&apos;t sent; they stay
          selected.
        </p>
      ) : null}
      {skipped.size ? (
        <div>
          <p className="font-medium">Left as they were</p>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {[...skipped].map(([why, n]) => (
              <li key={why}>
                {why} <span className="tabular-nums">({items(n)})</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {failed.length ? (
        <div>
          <p className="font-medium">Failed</p>
          <ul className="mt-1 max-h-48 divide-y overflow-y-auto rounded-md border">
            {failed.map((r) => (
              <li key={r.id} className="px-3 py-2">
                <p className="line-clamp-1">
                  {r.title ?? 'An item that’s gone'}
                </p>
                <p className="text-xs text-muted-foreground">{r.message}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
