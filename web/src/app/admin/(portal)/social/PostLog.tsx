'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, RotateCcw, Send } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  EmptyState,
  QueryError,
  RowsSkeleton,
} from '@/components/portal/common';
import { usePortalMe } from '@/components/portal/PortalShell';
import {
  NetworkMark,
  POST_STATUS,
  PostStatusBadge,
} from '@/components/portal/social';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { can } from '@/portal/access';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import { invalidateSocial, useSocialPosts } from '@/portal/queries';
import type {
  SocialLogItem,
  SocialNetwork,
  SocialPostStatus,
} from '@/portal/types';

const ALL = 'all';

const NETWORKS: { value: SocialNetwork; label: string }[] = [
  { value: 'FACEBOOK', label: 'Facebook' },
  { value: 'INSTAGRAM', label: 'Instagram' },
  { value: 'X', label: 'X' },
  { value: 'LINKEDIN', label: 'LinkedIn' },
  { value: 'THREADS', label: 'Threads' },
  { value: 'TELEGRAM', label: 'Telegram' },
];

/** Everything posted, waiting or not posted, newest first. */
export function PostLog() {
  const me = usePortalMe();
  const qc = useQueryClient();
  const share = can(me, 'social.share');
  const [status, setStatus] = useState<string>(ALL);
  const [network, setNetwork] = useState<string>(ALL);
  const log = useSocialPosts({
    status: status === ALL ? undefined : (status as SocialPostStatus),
    network: network === ALL ? undefined : (network as SocialNetwork),
  });
  const [retrying, setRetrying] = useState<string | null>(null);
  const items = log.data?.pages.flatMap((p) => p.items) ?? [];
  const counts = log.data?.pages[0]?.counts;

  async function retry(p: SocialLogItem) {
    setRetrying(p.id);
    try {
      await api(`staff/social/posts/${p.id}/retry`, { method: 'POST' });
      invalidateSocial(qc);
      toast.success(`It goes out to ${p.account.name} within a minute.`);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setRetrying(null);
    }
  }

  return (
    <section className="space-y-3" aria-labelledby="post-log">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h2 id="post-log" className="text-lg font-semibold">
            Posts
          </h2>
          {counts && (
            <p className="text-sm text-muted-foreground">
              {counts.queued > 0
                ? `${counts.queued} waiting to go out. `
                : 'Nothing waiting. '}
              {counts.failedThisWeek > 0
                ? `${counts.failedThisWeek} failed in the last 7 days.`
                : 'None failed in the last 7 days.'}
            </p>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2 sm:w-96">
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger aria-label="Filter by status" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Any status</SelectItem>
                {(Object.keys(POST_STATUS) as SocialPostStatus[]).map((k) => (
                  <SelectItem key={k} value={k}>
                    {POST_STATUS[k].label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label className="text-xs text-muted-foreground">Network</Label>
            <Select value={network} onValueChange={setNetwork}>
              <SelectTrigger aria-label="Filter by network" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL}>Every network</SelectItem>
                {NETWORKS.map((n) => (
                  <SelectItem key={n.value} value={n.value}>
                    {n.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {log.error ? (
        <QueryError error={log.error} onRetry={() => void log.refetch()} />
      ) : !log.data ? (
        <RowsSkeleton />
      ) : items.length === 0 ? (
        <EmptyState icon={Send} title="No posts match">
          Posts appear here as stories go out, starting a minute after a story
          is published.
        </EmptyState>
      ) : (
        <>
          <Card className="overflow-hidden py-0">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/40 hover:bg-muted/40">
                  <TableHead className="pl-4">Story</TableHead>
                  <TableHead className="hidden sm:table-cell">
                    Account
                  </TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="pr-4 text-right">
                    <span className="sr-only">Actions</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((p) => (
                  <PostRow
                    key={p.id}
                    post={p}
                    canRetry={share}
                    retrying={retrying === p.id}
                    onRetry={() => void retry(p)}
                  />
                ))}
              </TableBody>
            </Table>
          </Card>
          {log.hasNextPage && (
            <div className="flex justify-center">
              <Button
                variant="outline"
                onClick={() => void log.fetchNextPage()}
                disabled={log.isFetchingNextPage}
              >
                {log.isFetchingNextPage ? 'Loading…' : 'Load older posts'}
              </Button>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function when(p: SocialLogItem): string {
  if (p.status === 'POSTED' && p.postedAt) return timeAgo(p.postedAt);
  if (p.status === 'QUEUED') {
    return new Date(p.dueAt).getTime() > Date.now() + 30_000
      ? `due ${timeAgo(p.dueAt)}`
      : 'due now';
  }
  return timeAgo(p.createdAt);
}

function PostRow({
  post: p,
  canRetry,
  retrying,
  onRetry,
}: {
  post: SocialLogItem;
  canRetry: boolean;
  retrying: boolean;
  onRetry: () => void;
}) {
  const retryable = p.status === 'FAILED' || p.status === 'SKIPPED';
  return (
    <TableRow className="align-top" data-post-status={p.status}>
      <TableCell className="max-w-xs pl-4 whitespace-normal">
        <Link
          href={`/admin/articles/${p.article.id}`}
          className="line-clamp-2 font-medium hover:underline"
        >
          {p.article.title}
        </Link>
        <p
          className="text-xs text-muted-foreground"
          title={formatDateTime(p.postedAt ?? p.createdAt)}
        >
          {when(p)} · {p.manual ? 'shared by hand' : 'automatic'}
        </p>
        <p className="text-xs text-muted-foreground sm:hidden">
          {p.account.name} · {p.account.networkLabel}
        </p>
      </TableCell>
      <TableCell className="hidden whitespace-normal sm:table-cell">
        <div className="flex items-center gap-2">
          <NetworkMark
            network={p.account.network}
            className="size-6 rounded-md text-[10px]"
          />
          <div className="min-w-0">
            <p className="max-w-40 truncate text-sm">{p.account.name}</p>
            <p className="text-xs text-muted-foreground">
              {p.account.networkLabel}
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className="max-w-sm whitespace-normal">
        <PostStatusBadge status={p.status} />
        {p.note && (
          <p className="mt-1 text-xs break-words text-muted-foreground">
            {p.note}
          </p>
        )}
        {p.attempts > 1 && p.status !== 'POSTED' && (
          <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
            {p.attempts} tries
          </p>
        )}
      </TableCell>
      <TableCell className="pr-4 text-right">
        <div className="flex flex-wrap justify-end gap-1.5">
          {p.text && (
            <Popover>
              <PopoverTrigger asChild>
                <Button size="sm" variant="ghost">
                  Text
                </Button>
              </PopoverTrigger>
              <PopoverContent align="end" className="w-80">
                <p className="text-xs font-medium text-muted-foreground">
                  {p.status === 'POSTED' ? 'What was posted' : 'What was sent'}
                </p>
                <p className="mt-2 text-sm break-words whitespace-pre-wrap">
                  {p.text}
                </p>
              </PopoverContent>
            </Popover>
          )}
          {p.url && (
            <Button size="sm" variant="outline" asChild>
              <a href={p.url} target="_blank" rel="noopener noreferrer">
                View <ExternalLink />
              </a>
            </Button>
          )}
          {canRetry && retryable && (
            <Button
              size="sm"
              variant="outline"
              onClick={onRetry}
              disabled={retrying}
            >
              {retrying ? <Loader2 className="animate-spin" /> : <RotateCcw />}
              Retry
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}
