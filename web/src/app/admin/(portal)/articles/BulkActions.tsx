'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  FilePen,
  type LucideIcon,
  Star,
  StarOff,
  X,
} from 'lucide-react';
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
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { can } from '@/portal/access';
import { api, errorMessage } from '@/portal/api';
import { invalidateArticles } from '@/portal/queries';
import type {
  BulkArticleAction,
  BulkArticleOutcome,
  BulkArticlesResult,
} from '@/portal/types';

/** The most stories one request may carry (the API's BULK_MAX). */
const CHUNK = 100;

/** "1 story", "37 stories", "1,000 stories". */
export const stories = (n: number) =>
  `${n.toLocaleString('en-IN')} ${n === 1 ? 'story' : 'stories'}`;

interface ActionSpec {
  /** The bar's button. */
  label: string;
  icon: LucideIcon;
  /** What the API asks for (article-bulk.ts BULK_PERMISSION). */
  permission: string;
  title: (n: string) => string;
  /** What happens, and which stories are skipped (the API's bulkSkip). */
  description: string;
  confirm: (n: string) => string;
  /** Offers a note for the audit log. */
  note?: boolean;
  destructive?: boolean;
  /** The toast when every story was done. */
  done: (n: string) => string;
}

/** The bulk actions, in the bar's order. Add new ones here and in the API. */
const ACTIONS: Record<BulkArticleAction, ActionSpec> = {
  unpublish: {
    label: 'Move to draft',
    icon: FilePen,
    permission: 'news.unpublish',
    title: (n) => `Move ${n} to draft?`,
    description:
      "Published stories come off the website and go back to Drafts, where they can be rewritten and published again. Stories that aren't published are skipped.",
    confirm: (n) => `Move ${n} to draft`,
    note: true,
    done: (n) => `Moved ${n} to draft.`,
  },
  feature: {
    label: 'Feature',
    icon: Star,
    permission: 'news.feature',
    title: (n) => `Feature ${n}?`,
    description:
      "They're marked Featured, which puts them first in the Featured section of the news home page. Stories already featured are skipped.",
    confirm: (n) => `Feature ${n}`,
    done: (n) => `Featured ${n}.`,
  },
  unfeature: {
    label: 'Remove from featured',
    icon: StarOff,
    permission: 'news.feature',
    title: (n) => `Remove ${n} from featured?`,
    description:
      "They lose the Featured mark. Stories that aren't featured are skipped.",
    confirm: (n) => `Remove ${n} from featured`,
    done: (n) => `Removed ${n} from featured.`,
  },
  archive: {
    label: 'Archive',
    icon: Archive,
    permission: 'news.archive',
    title: (n) => `Archive ${n}?`,
    description:
      'They move to Archived, and published ones come off the website; an archived story can be reopened later. Stories in review, scheduled or already archived are skipped.',
    confirm: (n) => `Archive ${n}`,
    note: true,
    destructive: true,
    done: (n) => `Archived ${n}.`,
  },
};

/** The bulk actions this person may take (the API checks again). */
export function bulkActionsFor(
  me: Parameters<typeof can>[0],
): BulkArticleAction[] {
  return (Object.keys(ACTIONS) as BulkArticleAction[]).filter((a) =>
    can(me, ACTIONS[a].permission),
  );
}

/**
 * The bar of bulk actions: it stays at the foot of the screen while stories
 * are selected, with how many, Clear, and the actions this person may take.
 */
export function BulkBar({
  count,
  actions,
  onAction,
  onClear,
}: {
  count: number;
  actions: BulkArticleAction[];
  onAction: (a: BulkArticleAction) => void;
  onClear: () => void;
}) {
  return (
    <div
      role="region"
      aria-label="Bulk actions"
      className="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center gap-2 rounded-lg border bg-background/95 p-2 shadow-lg backdrop-blur"
    >
      <span className="px-2 text-sm font-medium" aria-live="polite">
        {stories(count)} selected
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

/** The outcome of a whole run: every request's results together. */
interface Run {
  results: BulkArticleOutcome[];
  /** A request that failed outright; the stories after it weren't sent. */
  error: string | null;
}

/**
 * Confirm a bulk action, run it and report. The selection goes to
 * POST staff/articles/bulk in turns of CHUNK, one after another, with the
 * progress shown. When every story was done it closes with a toast;
 * otherwise it lists what was skipped (by reason) and what failed.
 * `onFinished` gets the stories to keep selected: the failed ones and any
 * that weren't sent, so trying again is one click. Mount it per run.
 */
export function BulkDialog({
  action,
  ids,
  onClose,
  onFinished,
}: {
  action: BulkArticleAction;
  ids: string[];
  onClose: () => void;
  onFinished: (keep: string[]) => void;
}) {
  const qc = useQueryClient();
  const spec = ACTIONS[action];
  const n = stories(ids.length);
  const [note, setNote] = useState('');
  /** Stories sent so far while running; null when not running. */
  const [sent, setSent] = useState<number | null>(null);
  const [run, setRun] = useState<Run | null>(null);
  const busy = sent !== null;

  async function start() {
    setSent(0);
    const results: BulkArticleOutcome[] = [];
    let error: string | null = null;
    const reason = spec.note && note.trim() ? note.trim() : undefined;
    for (let i = 0; i < ids.length; i += CHUNK) {
      try {
        const res = await api<BulkArticlesResult>('staff/articles/bulk', {
          method: 'POST',
          body: {
            action,
            ids: ids.slice(i, i + CHUNK),
            ...(reason ? { reason } : {}),
          },
        });
        results.push(...res.results);
      } catch (err) {
        error = errorMessage(err);
        break;
      }
      setSent(Math.min(i + CHUNK, ids.length));
    }
    invalidateArticles(qc);
    const answered = new Set(results.map((r) => r.id));
    onFinished([
      ...results.filter((r) => r.outcome === 'failed').map((r) => r.id),
      ...ids.filter((id) => !answered.has(id)),
    ]);
    setSent(null);
    if (!error && results.every((r) => r.outcome === 'done')) {
      toast.success(spec.done(stories(results.length)));
      onClose();
      return;
    }
    setRun({ results, error });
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
            {run ? `${spec.label}: what happened.` : spec.description}
          </DialogDescription>
        </DialogHeader>
        {run ? (
          <RunReport run={run} />
        ) : spec.note ? (
          <div className="space-y-2">
            <Label htmlFor="bulk-note">Note (optional)</Label>
            <Textarea
              id="bulk-note"
              value={note}
              onChange={(e) => setNote(e.target.value)}
              maxLength={500}
              rows={2}
              placeholder="Why, for the record"
              disabled={busy}
            />
            <p className="text-xs text-muted-foreground">
              Kept in the audit log with this change.
            </p>
          </div>
        ) : null}
        {sent !== null && ids.length > CHUNK ? (
          <p className="text-sm text-muted-foreground" aria-live="polite">
            {sent.toLocaleString('en-IN')} of {n} sent…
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
                onClick={() => void start()}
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

/** Done, skipped by reason, and each failure with its title and why. */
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
        <span className="font-medium">{stories(done)} done.</span>
        {failed.length ? ` ${failed.length.toLocaleString('en-IN')} failed.` : ''}
      </p>
      {run.error ? (
        <p className="text-destructive">
          {run.error} The stories after that weren&apos;t sent; they stay
          selected.
        </p>
      ) : null}
      {skipped.size ? (
        <div>
          <p className="font-medium">Skipped</p>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {[...skipped].map(([why, count]) => (
              <li key={why}>
                {why} <span className="tabular-nums">({stories(count)})</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {failed.length ? (
        <div>
          <p className="font-medium">Failed, still selected</p>
          <ul className="mt-1 max-h-48 divide-y overflow-y-auto rounded-md border">
            {failed.map((r) => (
              <li key={r.id} className="px-3 py-2">
                <p className="line-clamp-1">{r.title ?? 'A story you can’t open'}</p>
                <p className="text-xs text-muted-foreground">{r.message}</p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
