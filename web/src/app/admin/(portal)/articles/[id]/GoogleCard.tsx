'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { GoogleIndexBadge } from '@/components/portal/GoogleIndexBadge';
import { usePortalMe } from '@/components/portal/PortalShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { can } from '@/portal/access';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import { qk, useStoryGoogle } from '@/portal/queries';
import type { ArticleDetail, ArticleGoogleView } from '@/portal/types';

/**
 * Whether Google has indexed the story, as Search Console's URL Inspection
 * says: checked by the worker about an hour after publishing and again on a
 * schedule, or now with "Check now". Shown on published stories to staff
 * who can see SEO settings.
 */
export function GoogleCard({ article }: { article: ArticleDetail }) {
  const me = usePortalMe();
  const qc = useQueryClient();
  const published = article.status === 'PUBLISHED';
  const sees = can(me, 'seo.read');
  const query = useStoryGoogle(article.id, published && sees);
  const [busy, setBusy] = useState(false);

  // Published or taken down in this editor: look again.
  const { refetch } = query;
  const shown = `${article.status}|${article.publishedAt}`;
  const seen = useRef(shown);
  useEffect(() => {
    if (seen.current === shown) return;
    seen.current = shown;
    if (published && sees) void refetch();
  }, [shown, published, sees, refetch]);

  const v = query.data;
  if (!published || !sees || !v || !v.published) return null;

  async function checkNow() {
    setBusy(true);
    try {
      const next = await api<ArticleGoogleView>(
        `staff/search-console/articles/${article.id}/check`,
        { method: 'POST' },
      );
      qc.setQueryData(qk.storyGoogle(article.id), next);
      void qc.invalidateQueries({ queryKey: ['articles', 'list'] });
      const s = next.status;
      toast.success(
        s?.indexed
          ? 'Google has indexed this story.'
          : `Not on Google yet${s?.coverageState ? `: ${s.coverageState}` : ''}.`,
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const s = v.status;
  const setAside = s?.verdict === 'NOT_OFFERED' && s.indexed === null;
  const elsewhere =
    s?.googleCanonical && s.googleCanonical !== s.url
      ? s.googleCanonical
      : null;

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="text-sm">Google</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {!v.ready ? (
          <p className="text-muted-foreground">
            Connect Search Console under{' '}
            <Link
              href="/admin/settings#search-console"
              className="text-primary underline-offset-4 hover:underline"
            >
              Site settings › Search Console
            </Link>{' '}
            to see whether Google has indexed this story.
          </p>
        ) : !s || (s.indexed === null && !setAside && !s.error) ? (
          <p className="text-muted-foreground">
            Not checked yet. Stories are checked about an hour after they go
            live.
          </p>
        ) : setAside ? (
          <p className="text-muted-foreground">
            Not checked automatically: this story asks search engines not to
            index it, or names another page as the original.
          </p>
        ) : (
          <div className="space-y-1.5">
            {s.indexed !== null && (
              <div className="flex flex-wrap items-center gap-2">
                <GoogleIndexBadge
                  google={{
                    indexed: s.indexed,
                    verdict: s.verdict,
                    coverageState: s.coverageState,
                    checkedAt: s.checkedAt,
                    error: s.error,
                  }}
                />
                {s.coverageState && (
                  <span className="text-xs text-muted-foreground">
                    {s.coverageState}
                  </span>
                )}
              </div>
            )}
            {s.lastCrawlAt && (
              <p
                className="text-xs text-muted-foreground"
                title={formatDateTime(s.lastCrawlAt)}
              >
                Google last read it {timeAgo(s.lastCrawlAt)}.
              </p>
            )}
            {elsewhere && (
              <p className="text-xs text-warning">
                Google treats another page as the original:{' '}
                <span className="break-all">{elsewhere}</span>
              </p>
            )}
            {s.error && (
              <p className="text-xs text-destructive">
                The last check failed: {s.error}
              </p>
            )}
            {s.checkedAt && (
              <p
                className="text-xs text-muted-foreground"
                title={formatDateTime(s.checkedAt)}
              >
                Checked {timeAgo(s.checkedAt)}; next check{' '}
                {formatDateTime(s.nextCheckAt)}.
              </p>
            )}
            {s.indexed === false && (
              <p className="text-xs text-muted-foreground">
                To ask Google to read it sooner, open it in Search Console and
                choose Request indexing.
              </p>
            )}
          </div>
        )}
        {v.ready && (
          <div className="flex flex-wrap items-center gap-2">
            {can(me, 'seo.update') && (
              <Button
                size="sm"
                variant="outline"
                onClick={() => void checkNow()}
                disabled={busy}
              >
                {busy ? <Loader2 className="animate-spin" /> : <RefreshCw />}
                {busy ? 'Asking Google…' : 'Check now'}
              </Button>
            )}
            {s?.inspectionLink && (
              <Button size="sm" variant="ghost" asChild>
                <a
                  href={s.inspectionLink}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <ExternalLink />
                  Search Console
                </a>
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  );
}
