'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Loader2, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { NetworkMark } from '@/components/portal/social';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import { qk, useStorySocial } from '@/portal/queries';
import type { ArticleDetail, StorySocialView } from '@/portal/types';

type Row = StorySocialView['accounts'][number];

/// Automatic posts go out a minute or so after a story goes live.
const JUST_LIVE_MS = 10 * 60_000;

const onItsWay = (r: Row) =>
  r.posts[0]?.status === 'QUEUED' || r.posts[0]?.status === 'POSTING';

function justLive(v: StorySocialView): boolean {
  return (
    v.live &&
    !!v.firstPublishedAt &&
    Date.now() - new Date(v.firstPublishedAt).getTime() < JUST_LIVE_MS
  );
}

/** Posts on their way, or about to be made: worth looking again. */
function waiting(v: StorySocialView): boolean {
  return v.accounts.some(
    (r) => onItsWay(r) || (r.autoPosts && justLive(v) && !r.posts.length),
  );
}

/** What happened to the story on this account, in a line. */
function line(v: StorySocialView, r: Row): { text: string; tone?: string } {
  const p = r.posts[0];
  if (p) {
    switch (p.status) {
      case 'POSTED':
        return {
          text: `Posted ${timeAgo(p.postedAt)}${p.manual ? ', shared by hand' : ''}.`,
        };
      case 'QUEUED':
        return {
          text: p.note ?? 'Going out within a minute.',
          tone: 'text-warning',
        };
      case 'POSTING':
        return { text: 'Posting now…', tone: 'text-warning' };
      case 'SKIPPED':
        return { text: `Not posted. ${p.note ?? ''}`.trim() };
      case 'FAILED':
        return {
          text: `Failed. ${p.note ?? ''}`.trim(),
          tone: 'text-destructive',
        };
    }
  }
  if (r.account.status !== 'ACTIVE') {
    return {
      text: 'Needs connecting again (Social media page).',
      tone: 'text-destructive',
    };
  }
  if (r.autoPosts) {
    if (!v.live) return { text: 'Posts it by itself when it goes live.' };
    if (justLive(v)) return { text: 'Posting within a minute or two.' };
    return { text: 'Not posted.' };
  }
  if (!v.shareOnPublish) return { text: 'Sharing is off for this story.' };
  if (!r.account.autoPost) {
    return { text: 'Doesn’t post new stories by itself.' };
  }
  if (r.account.stories === 'NEWSROOM') {
    return { text: 'Takes newsroom stories only, not the News Desk’s.' };
  }
  return { text: 'Not posted.' };
}

/**
 * The editor's Social media card: whether the story is posted to the
 * newsroom's accounts by itself when it goes live, what was posted where,
 * and "Share now" for a live story. Hidden while no account is connected.
 */
export function SocialCard({ article }: { article: ArticleDetail }) {
  const qc = useQueryClient();
  const query = useStorySocial(article.id, waiting);
  const v = query.data;
  const [busy, setBusy] = useState(false);
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  // Published, scheduled, retracted or taken down in this editor: look again.
  const { refetch } = query;
  const shown = `${article.status}|${article.publishedAt}|${article.retractedAt}`;
  const seen = useRef(shown);
  useEffect(() => {
    if (seen.current === shown) return;
    seen.current = shown;
    void refetch();
  }, [shown, refetch]);

  if (!v || v.accounts.length === 0) return null;

  async function setShare(on: boolean) {
    setBusy(true);
    try {
      const next = await api<StorySocialView>(
        `staff/articles/${article.id}/social`,
        { method: 'PUT', body: { shareOnPublish: on } },
      );
      qc.setQueryData(qk.storySocial(article.id), next);
      toast.success(
        on
          ? 'It’s posted to social media a minute after it goes live.'
          : 'It won’t be posted to social media by itself.',
      );
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const choosable = v.accounts.filter(
    (r) => r.account.status === 'ACTIVE' && !onItsWay(r),
  );

  function openPicker() {
    // Ticked: the accounts it hasn't gone out to yet.
    setPicked(
      new Set(
        choosable
          .filter((r) => !r.posts.some((p) => p.status === 'POSTED'))
          .map((r) => r.account.id),
      ),
    );
    setPicking(true);
  }

  async function shareNow() {
    setBusy(true);
    try {
      const next = await api<StorySocialView>(
        `staff/articles/${article.id}/social`,
        { method: 'POST', body: { accountIds: [...picked] } },
      );
      qc.setQueryData(qk.storySocial(article.id), next);
      toast.success(
        `On its way to ${picked.size} account${picked.size === 1 ? '' : 's'}.`,
      );
      setPicking(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="gap-4">
      <CardHeader>
        <CardTitle className="text-sm">Social media</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="flex items-center justify-between gap-3">
          <Label
            htmlFor="flag-share"
            className="flex-col items-start gap-0.5 font-normal"
          >
            Share on social media when published
            <span className="text-xs text-muted-foreground">
              A minute after it goes live: its meta description, its tags as
              hashtags and its link, on the accounts below that post new
              stories.
            </span>
          </Label>
          <Switch
            id="flag-share"
            checked={v.shareOnPublish}
            disabled={busy || !v.can.share}
            onCheckedChange={(on) => void setShare(on)}
          />
        </div>

        <ul className="space-y-2.5" aria-live="polite">
          {v.accounts.map((r) => {
            const l = line(v, r);
            const posted = r.posts[0]?.status === 'POSTED' ? r.posts[0] : null;
            return (
              <li key={r.account.id} className="flex items-start gap-2.5">
                <NetworkMark
                  network={r.account.network}
                  className="mt-0.5 size-6 rounded-md text-[10px]"
                />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm">
                    {r.account.name}{' '}
                    <span className="text-xs text-muted-foreground">
                      {r.account.networkLabel}
                    </span>
                  </p>
                  <p
                    className={cn(
                      'text-xs break-words text-muted-foreground',
                      l.tone,
                    )}
                    title={
                      posted?.postedAt
                        ? formatDateTime(posted.postedAt)
                        : undefined
                    }
                  >
                    {l.text}{' '}
                    {posted?.url && (
                      <a
                        href={posted.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-0.5 font-medium text-foreground hover:underline"
                      >
                        View <ExternalLink className="size-3" aria-hidden />
                      </a>
                    )}
                  </p>
                </div>
              </li>
            );
          })}
        </ul>

        {v.live && v.can.share && (
          <Button
            variant="outline"
            size="sm"
            onClick={openPicker}
            disabled={busy || choosable.length === 0}
          >
            <Send /> Share now
          </Button>
        )}
      </CardContent>

      <Dialog open={picking} onOpenChange={(o) => !busy && setPicking(o)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Share this story now?</DialogTitle>
            <DialogDescription>
              It goes out within a minute to the accounts you tick, with its
              meta description, its tags as hashtags and its link.
            </DialogDescription>
          </DialogHeader>
          <p className="text-sm font-medium">{article.title}</p>
          <ul className="divide-y rounded-lg border">
            {choosable.map((r) => {
              const before = r.posts.find((p) => p.status === 'POSTED');
              return (
                <li key={r.account.id}>
                  <label className="flex cursor-pointer items-center gap-3 p-2.5">
                    <Checkbox
                      checked={picked.has(r.account.id)}
                      disabled={busy}
                      onCheckedChange={(on) =>
                        setPicked((s) => {
                          const next = new Set(s);
                          if (on === true) next.add(r.account.id);
                          else next.delete(r.account.id);
                          return next;
                        })
                      }
                    />
                    <NetworkMark
                      network={r.account.network}
                      className="size-6 rounded-md text-[10px]"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm">
                        {r.account.name}
                      </span>
                      <span className="block text-xs text-muted-foreground">
                        {r.account.networkLabel}
                        {before?.postedAt &&
                          ` · posted ${timeAgo(before.postedAt)}`}
                      </span>
                    </span>
                  </label>
                </li>
              );
            })}
          </ul>
          <DialogFooter>
            <Button
              variant="outline"
              onClick={() => setPicking(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button
              onClick={() => void shareNow()}
              disabled={busy || picked.size === 0}
            >
              {busy && <Loader2 className="animate-spin" />}
              Share
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
