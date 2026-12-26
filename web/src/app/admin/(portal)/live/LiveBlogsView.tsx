'use client';

import { useQueryClient } from '@tanstack/react-query';
import { Plus, Radio, Search, Star } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import {
  EmptyState,
  PageHeader,
  QueryError,
  RowsSkeleton,
} from '@/components/portal/common';
import { LiveStatusBadge } from '@/components/portal/LiveStatusBadge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import {
  coverageLabel,
  invalidateLive,
  useLiveBlogs,
  type LiveDetail,
} from '@/portal/live';
import { useCategories } from '@/portal/queries';

const TABS: { value: string; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'LIVE', label: 'Live' },
  { value: 'SCHEDULED', label: 'Scheduled' },
  { value: 'DRAFT', label: 'Drafts' },
  { value: 'ENDED', label: 'Ended' },
];

/** "New live blog": a headline and the subject, then the desk opens. */
function NewLiveBlogDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const categories = useCategories();
  const [title, setTitle] = useState('');
  const [categoryId, setCategoryId] = useState('none');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (title.trim().length < 3) {
      return setError('Give the live blog a headline (3+ characters).');
    }
    setBusy(true);
    try {
      const blog = await api<LiveDetail>('staff/live-blogs', {
        method: 'POST',
        body: {
          title: title.trim(),
          ...(categoryId !== 'none' ? { categoryId } : {}),
        },
      });
      void invalidateLive(qc);
      router.push(`/admin/live/${blog.id}`);
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="sm:max-w-md">
        <form onSubmit={create} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>New live blog</DialogTitle>
            <DialogDescription>
              Start with a headline and its subject. You set the summary, key
              points and how long it runs (a day, a week, a month, a year or
              until you end it) on the next page.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="live-title">Headline</Label>
            <Input
              id="live-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              maxLength={200}
              placeholder="e.g. Gold and silver prices today: live updates"
              autoFocus
            />
          </div>
          <div className="space-y-2">
            <Label>Subject (category)</Label>
            <Select value={categoryId} onValueChange={setCategoryId}>
              <SelectTrigger className="w-full" aria-label="Category">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">Decide later</SelectItem>
                {(categories.data ?? [])
                  .filter((c) => c.isActive)
                  .map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Stories in this category (and its subcategories) can be added to
              the live blog while it runs.
            </p>
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Creating…' : 'Create and open'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** /admin/live: every live blog, running ones first. */
export function LiveBlogsView() {
  const [tab, setTab] = useState('all');
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => {
      setQ(text.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [text]);
  const list = useLiveBlogs({ status: tab, q: q || undefined, page });
  const data = list.data;
  const rows = data?.items ?? [];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const canManage = data?.can.manage ?? false;

  return (
    <>
      <PageHeader
        title="Live blogs"
        description="Running coverage of a market as it moves: gold and silver, MCX, the Indian market. Readers follow the updates on the website and in the app, newest first."
        actions={
          canManage && (
            <Button onClick={() => setCreating(true)}>
              <Plus /> New live blog
            </Button>
          )
        }
      />
      <div className="-mx-1 mb-4 flex gap-1 overflow-x-auto px-1 pb-1">
        {TABS.map((t) => {
          const n = data?.counts[t.value];
          return (
            <button
              key={t.value}
              type="button"
              onClick={() => {
                setTab(t.value);
                setPage(1);
              }}
              className={cn(
                'flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1 text-sm transition-colors',
                tab === t.value
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'bg-card hover:bg-accent',
              )}
            >
              {t.label}
              {n !== undefined && (
                <span
                  className={cn(
                    'text-xs tabular-nums',
                    tab === t.value ? 'opacity-80' : 'text-muted-foreground',
                  )}
                >
                  {n}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div className="relative mb-4 sm:max-w-sm">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <Input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="Search headlines"
          className="pl-9"
          aria-label="Search headlines"
        />
      </div>

      {list.error ? (
        <QueryError error={list.error} onRetry={() => void list.refetch()} />
      ) : list.isPending ? (
        <RowsSkeleton rows={6} />
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Radio}
          title={q ? 'No live blogs match that search' : 'No live blogs here yet'}
        >
          {canManage && !q
            ? 'Start one for a market that moves all day: gold and silver is a good first.'
            : null}
        </EmptyState>
      ) : (
        <>
          <Card className="gap-0 overflow-hidden py-0">
            <ul className="divide-y">
              {rows.map((b) => (
                <li
                  key={b.id}
                  className="relative flex items-center gap-4 px-4 py-3 hover:bg-accent/30"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <LiveStatusBadge status={b.status} isRunning={b.isRunning} />
                      {b.isFeatured && (
                        <Star
                          className="size-3.5 fill-amber-400 text-amber-500"
                          aria-label="Featured"
                        />
                      )}
                      <Link
                        href={`/admin/live/${b.id}`}
                        className="min-w-0 font-medium after:absolute after:inset-0 focus-visible:outline-none"
                      >
                        <span className="line-clamp-1">{b.title}</span>
                      </Link>
                    </div>
                    <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                      <span>{b.category?.name ?? 'No category'}</span>
                      <span>·</span>
                      <span>
                        {b.updates.toLocaleString('en-IN')}{' '}
                        {b.updates === 1 ? 'update' : 'updates'}
                      </span>
                      {b.lastUpdateAt && (
                        <>
                          <span>·</span>
                          <span title={formatDateTime(b.lastUpdateAt)}>
                            Last update {timeAgo(b.lastUpdateAt)}
                          </span>
                        </>
                      )}
                      {b.status === 'SCHEDULED' && b.startsAt && (
                        <>
                          <span>·</span>
                          <span>Starts {coverageLabel(b.startsAt)}</span>
                        </>
                      )}
                      {b.status === 'LIVE' && (
                        <>
                          <span>·</span>
                          <span>
                            {b.endsAt
                              ? `Ends ${coverageLabel(b.endsAt)}`
                              : 'No end set'}
                          </span>
                        </>
                      )}
                      {b.status === 'ENDED' && b.endedAt && (
                        <>
                          <span>·</span>
                          <span>Ended {formatDateTime(b.endedAt)}</span>
                        </>
                      )}
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Card>
          {pages > 1 && (
            <div className="mt-4 flex items-center justify-between gap-3 text-sm">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={page <= 1 || list.isFetching}
              >
                Newer
              </Button>
              <span className="text-muted-foreground tabular-nums">
                Page {page} of {pages}
              </span>
              <Button
                variant="outline"
                size="sm"
                onClick={() => setPage((p) => Math.min(pages, p + 1))}
                disabled={page >= pages || list.isFetching}
              >
                Older
              </Button>
            </div>
          )}
        </>
      )}
      <NewLiveBlogDialog open={creating} onOpenChange={setCreating} />
    </>
  );
}
