'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Radio } from 'lucide-react';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime } from '@/portal/format';
import {
  liveKeys,
  useStoryLiveBlogs,
  type StoryLiveBlogs,
} from '@/portal/live';
import type { ArticleDetail } from '@/portal/types';

/**
 * "Live blog" in the story's Details: shown only while a live blog on the
 * story's subject (its category, or a topic the live blog lists) is running,
 * or when the story is already in one. Ticking adds the story to that live
 * blog as an update (at once if it is out, else when it is published);
 * nothing is added by itself, because not every story suits a live blog.
 */
export function LiveBlogCard({ article }: { article: ArticleDetail }) {
  const qc = useQueryClient();
  // Asked again when the saved category or tags change.
  const subject = `${article.category?.id ?? ''}|${article.tags
    .map((t) => t.id)
    .sort()
    .join(',')}`;
  const query = useStoryLiveBlogs(article.id, subject);
  const [busy, setBusy] = useState<string | null>(null);
  const data = query.data;
  if (!data || data.blogs.length === 0) return null;
  if (!data.canAdd && !data.blogs.some((b) => b.added)) return null;
  const published = article.status === 'PUBLISHED';

  async function toggle(blogId: string, add: boolean) {
    setBusy(blogId);
    try {
      const next = await api<StoryLiveBlogs>(
        `staff/articles/${article.id}/live-blogs/${blogId}`,
        { method: add ? 'PUT' : 'DELETE' },
      );
      qc.setQueryData([...liveKeys.story(article.id), subject], next);
      void qc.invalidateQueries({ queryKey: ['live', 'updates', blogId] });
      void qc.invalidateQueries({ queryKey: ['live', 'blog', blogId] });
      toast.success(
        add
          ? published
            ? 'Added to the live blog.'
            : 'Added. It joins the live blog when this story is published.'
          : 'Removed from the live blog.',
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-sm">
          <Radio className="size-4 text-destructive" aria-hidden />
          Live blog
        </CardTitle>
        <CardDescription>
          A live blog on this story’s subject is running. Tick it to add the
          story as an update there; leave it unticked if the story doesn’t
          suit the live blog.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {data.blogs.map((b) => {
          const id = `story-live-${b.id}`;
          return (
            <div key={b.id} className="flex items-start gap-3 rounded-lg border px-3 py-2.5">
              <Checkbox
                id={id}
                checked={b.added}
                onCheckedChange={(v) => void toggle(b.id, v === true)}
                disabled={
                  !data.canAdd || busy !== null || (!b.isRunning && !b.added)
                }
                className="mt-0.5"
              />
              <div className="min-w-0 flex-1">
                <Label htmlFor={id} className="leading-snug font-medium">
                  Add to “{b.title}”
                </Label>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  {b.isRunning ? 'Live now' : 'Ended'}
                  {b.category ? ` · ${b.category}` : ''}
                  {b.isRunning || b.status === 'ENDED' ? (
                    <>
                      {' · '}
                      <a
                        href={b.path}
                        target="_blank"
                        rel="noopener"
                        className="inline-flex items-center gap-0.5 hover:underline"
                      >
                        Open <ExternalLink className="size-3" aria-hidden />
                      </a>
                    </>
                  ) : null}
                </p>
                {b.added && b.waiting && (
                  <p className="mt-1 text-xs text-warning">
                    Joins the live blog when this story is published.
                  </p>
                )}
                {b.added && !b.waiting && b.addedAt && (
                  <p className="mt-1 text-xs text-muted-foreground">
                    In the live blog since {formatDateTime(b.addedAt)}.
                  </p>
                )}
              </div>
            </div>
          );
        })}
        {!data.canAdd && (
          <p className="text-xs text-muted-foreground">
            Adding stories to live blogs needs the live.update permission, and
            a story that isn’t rejected, spiked or archived.
          </p>
        )}
      </CardContent>
    </Card>
  );
}
