'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  BellRing,
  Clock,
  ExternalLink,
  FileText,
  MoreHorizontal,
  Pencil,
  Pin,
  PinOff,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  ConfirmDialog,
  EmptyState,
  QueryError,
  RowsSkeleton,
} from '@/components/portal/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import {
  liveKeys,
  useLiveUpdates,
  type LiveDeskUpdate,
  type LiveDetail,
} from '@/portal/live';
import { EditUpdateDialog, notifyWait } from './Composer';

/**
 * The desk's timeline: every update, newest first, pinned ones marked,
 * stories waiting to be published at the top. Edit, pin, send as a
 * notification, delete; a story opens in its own editor.
 */
export function Timeline({
  blog,
  onBlog,
}: {
  blog: LiveDetail;
  onBlog: (b: LiveDetail) => void;
}) {
  const qc = useQueryClient();
  const updates = useLiveUpdates(blog.id);
  const items = updates.data?.pages.flatMap((p) => p.items) ?? [];
  const [editing, setEditing] = useState<LiveDeskUpdate | null>(null);
  const [removing, setRemoving] = useState<LiveDeskUpdate | null>(null);
  const [notifying, setNotifying] = useState<LiveDeskUpdate | null>(null);
  const wait = notifyWait(blog);
  const canNotify = blog.can.feature && blog.isRunning && !wait;

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: liveKeys.updates(blog.id) });
    void qc.invalidateQueries({ queryKey: liveKeys.blog(blog.id) });
  };

  async function pin(u: LiveDeskUpdate, isPinned: boolean) {
    try {
      await api(`staff/live-blogs/${blog.id}/updates/${u.id}`, {
        method: 'PATCH',
        body: { isPinned },
      });
      toast.success(isPinned ? 'Pinned to the top.' : 'Unpinned.');
      refresh();
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <Card className="gap-3">
      <CardHeader className="flex flex-row items-baseline justify-between gap-3">
        <CardTitle className="text-sm">Updates</CardTitle>
        <span className="text-xs text-muted-foreground tabular-nums">
          {blog.counts.posts.toLocaleString('en-IN')}{' '}
          {blog.counts.posts === 1 ? 'post' : 'posts'} ·{' '}
          {blog.counts.stories.toLocaleString('en-IN')}{' '}
          {blog.counts.stories === 1 ? 'story' : 'stories'}
          {blog.counts.pinned ? ` · ${blog.counts.pinned} pinned` : ''}
        </span>
      </CardHeader>
      <CardContent>
        {updates.error ? (
          <QueryError
            error={updates.error}
            onRetry={() => void updates.refetch()}
          />
        ) : updates.isPending ? (
          <RowsSkeleton rows={4} />
        ) : items.length === 0 ? (
          <EmptyState icon={FileText} title="No updates yet">
            Post the first one above. Stories on this subject can be added
            from their own editor while the live blog runs.
          </EmptyState>
        ) : (
          <ol className="divide-y">
            {items.map((u) => (
              <li key={u.id} className="flex gap-3 py-3">
                <div className="w-20 shrink-0 text-xs text-muted-foreground">
                  {u.publishedAt ? (
                    <time
                      dateTime={u.publishedAt}
                      title={formatDateTime(u.publishedAt)}
                      className="font-medium text-foreground tabular-nums"
                    >
                      {timeAgo(u.publishedAt)}
                    </time>
                  ) : (
                    <span className="flex items-center gap-1">
                      <Clock className="size-3" /> Waiting
                    </span>
                  )}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {u.isPinned && (
                      <Badge
                        variant="outline"
                        className="h-5 gap-1 border-destructive/30 px-1.5 text-[11px] text-destructive"
                      >
                        <Pin className="size-3" /> Pinned
                      </Badge>
                    )}
                    {u.kind === 'STORY' && (
                      <Badge variant="secondary" className="h-5 px-1.5 text-[11px]">
                        Story
                      </Badge>
                    )}
                    {u.kind === 'STORY' && u.story && !u.story.listed && (
                      <Badge
                        variant="outline"
                        className="h-5 px-1.5 text-[11px] text-muted-foreground"
                        title="It joins the live blog when the story is published"
                      >
                        Not published yet
                      </Badge>
                    )}
                  </div>
                  <p className={cn('mt-1 text-sm', (u.title || u.story) && 'font-medium')}>
                    {u.kind === 'STORY'
                      ? (u.story?.title ?? 'A story that was deleted')
                      : (u.title ?? u.excerpt)}
                  </p>
                  {u.kind === 'POST' && u.title && u.excerpt !== u.title && (
                    <p className="mt-0.5 line-clamp-2 text-sm text-muted-foreground">
                      {u.excerpt}
                    </p>
                  )}
                  <p className="mt-1 text-xs text-muted-foreground">
                    {u.createdBy ? `By ${u.createdBy}` : 'By the newsroom'}
                    {u.edited && u.updatedBy
                      ? ` · edited by ${u.updatedBy} ${timeAgo(u.updatedAt)}`
                      : ''}
                  </p>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      aria-label="Update actions"
                    >
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    {u.kind === 'POST' && blog.can.update && (
                      <DropdownMenuItem onSelect={() => setEditing(u)}>
                        <Pencil /> Edit
                      </DropdownMenuItem>
                    )}
                    {u.kind === 'STORY' && u.story && (
                      <DropdownMenuItem asChild>
                        <Link href={`/admin/articles/${u.story.id}`}>
                          <FileText /> Open the story
                        </Link>
                      </DropdownMenuItem>
                    )}
                    {blog.status !== 'DRAFT' && u.publishedAt && (
                      <DropdownMenuItem asChild>
                        <a
                          href={`${blog.path}#update-${u.id}`}
                          target="_blank"
                          rel="noopener"
                        >
                          <ExternalLink /> See it on the website
                        </a>
                      </DropdownMenuItem>
                    )}
                    {blog.can.update && (
                      <DropdownMenuItem
                        onSelect={() => void pin(u, !u.isPinned)}
                        disabled={!u.isPinned && blog.counts.pinned >= 3}
                      >
                        {u.isPinned ? <PinOff /> : <Pin />}
                        {u.isPinned
                          ? 'Unpin'
                          : blog.counts.pinned >= 3
                            ? 'Pin (3 pinned already)'
                            : 'Pin to the top'}
                      </DropdownMenuItem>
                    )}
                    {blog.can.feature && blog.isRunning && u.publishedAt && (
                      <DropdownMenuItem
                        onSelect={() => setNotifying(u)}
                        disabled={!canNotify}
                      >
                        <BellRing />
                        {wait ? `Notify (from ${wait})` : 'Send as a notification'}
                      </DropdownMenuItem>
                    )}
                    {blog.can.update && (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => setRemoving(u)}
                        >
                          <Trash2 />
                          {u.kind === 'STORY' ? 'Remove from live blog' : 'Delete'}
                        </DropdownMenuItem>
                      </>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
              </li>
            ))}
          </ol>
        )}
        {updates.hasNextPage && (
          <Button
            variant="outline"
            size="sm"
            className="mt-3 w-full"
            onClick={() => void updates.fetchNextPage()}
            disabled={updates.isFetchingNextPage}
          >
            {updates.isFetchingNextPage ? 'Loading…' : 'Show older updates'}
          </Button>
        )}
      </CardContent>

      <EditUpdateDialog
        blogId={blog.id}
        update={editing}
        onOpenChange={(o) => !o && setEditing(null)}
      />
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={
          removing?.kind === 'STORY'
            ? 'Remove the story from the live blog?'
            : 'Delete this update?'
        }
        description={
          <p>
            {removing?.kind === 'STORY'
              ? 'The story stays published; it just leaves this live blog.'
              : 'It disappears from the live blog on the website and in the app.'}
          </p>
        }
        confirmLabel={removing?.kind === 'STORY' ? 'Remove' : 'Delete'}
        destructive
        onConfirm={async () => {
          if (!removing) return;
          await api(`staff/live-blogs/${blog.id}/updates/${removing.id}`, {
            method: 'DELETE',
          });
          toast.success(removing.kind === 'STORY' ? 'Removed.' : 'Deleted.');
          refresh();
        }}
      />
      <ConfirmDialog
        open={!!notifying}
        onOpenChange={(o) => !o && setNotifying(null)}
        title="Send this update as a notification?"
        description={
          <>
            <p>
              App readers with breaking alerts on get it within a minute:{' '}
              <span className="font-medium text-foreground">
                “{notifying?.title ?? notifying?.story?.title ?? notifying?.excerpt}”
              </span>
            </p>
            <p>A live blog sends one notification an hour at most.</p>
          </>
        }
        confirmLabel="Send notification"
        onConfirm={async () => {
          if (!notifying) return;
          const next = await api<LiveDetail>(
            `staff/live-blogs/${blog.id}/notify`,
            { method: 'POST', body: { updateId: notifying.id } },
          );
          onBlog(next);
          toast.success('The notification goes out within a minute.');
        }}
      />
    </Card>
  );
}
