'use client';

import { useQueryClient } from '@tanstack/react-query';
import { AlertCircle, ArrowLeft, ExternalLink } from 'lucide-react';
import Link from 'next/link';
import { useCallback } from 'react';
import { QueryError, RowsSkeleton } from '@/components/portal/common';
import { LiveStatusBadge } from '@/components/portal/LiveStatusBadge';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { coverageLabel, liveKeys, useLiveBlog, type LiveDetail } from '@/portal/live';
import { Composer } from './Composer';
import { HeadEditor } from './HeadEditor';
import { LiveSettings } from './LiveSettings';
import { StatusActions } from './StatusActions';
import { Timeline } from './Timeline';

/**
 * The live blog desk (/admin/live/<id>): the head (headline, summary, key
 * points) and the composer over the timeline, with the settings beside
 * them from xl. Posting needs live.update; setting it up, live.manage.
 */
export function LiveDesk({ id }: { id: string }) {
  const qc = useQueryClient();
  const query = useLiveBlog(id);
  const onBlog = useCallback(
    (next: LiveDetail) => {
      qc.setQueryData(liveKeys.blog(id), next);
      void qc.invalidateQueries({ queryKey: ['live', 'list'] });
    },
    [qc, id],
  );

  if (query.error) {
    return (
      <div className="space-y-4">
        <BackLink />
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      </div>
    );
  }
  if (!query.data) return <RowsSkeleton rows={6} />;
  const blog = query.data;
  const isPublic = blog.status === 'LIVE' || blog.status === 'ENDED';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <BackLink />
        <LiveStatusBadge status={blog.status} isRunning={blog.isRunning} />
        <span className="text-xs text-muted-foreground">
          {blog.status === 'LIVE'
            ? blog.endsAt
              ? `Ends ${coverageLabel(blog.endsAt)}`
              : 'No end set'
            : blog.status === 'SCHEDULED'
              ? `Starts ${coverageLabel(blog.startsAt)}`
              : null}
        </span>
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {isPublic && (
            <Button variant="outline" size="sm" asChild>
              <a href={blog.path} target="_blank" rel="noopener">
                <ExternalLink />{' '}
                <span className="hidden sm:inline">View on the website</span>
              </a>
            </Button>
          )}
          <StatusActions blog={blog} onBlog={onBlog} />
        </div>
      </div>

      {(blog.status === 'DRAFT' || blog.status === 'SCHEDULED') &&
        blog.missing && (
          <Alert className="border-warning/40 bg-warning/5">
            <AlertCircle className="text-warning" />
            <AlertDescription>{blog.missing}</AlertDescription>
          </Alert>
        )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_360px] xl:gap-4">
        <div className="min-w-0 space-y-4">
          <HeadEditor
            blog={blog}
            onBlog={onBlog}
            editable={blog.can.update || blog.can.manage}
          />
          <Composer blog={blog} />
          <Timeline blog={blog} onBlog={onBlog} />
        </div>
        <aside className="min-w-0">
          <LiveSettings blog={blog} onBlog={onBlog} />
        </aside>
      </div>
    </div>
  );
}

function BackLink() {
  return (
    <Button variant="ghost" size="sm" asChild className="-ml-2">
      <Link href="/admin/live">
        <ArrowLeft /> Live blogs
      </Link>
    </Button>
  );
}
