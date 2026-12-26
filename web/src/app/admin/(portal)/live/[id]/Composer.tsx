'use client';

import { useQueryClient } from '@tanstack/react-query';
import { BellRing, Pin, Send } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { ArticleEditor } from '@/components/editor/ArticleEditor';
import { Alert, AlertDescription } from '@/components/ui/alert';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime } from '@/portal/format';
import {
  liveKeys,
  type LiveDeskUpdate,
  type LiveDetail,
} from '@/portal/live';

type Doc = Record<string, unknown>;

/** Node types that are words only; anything else (a widget, a picture) is content. */
const TEXT_NODES = new Set([
  'doc',
  'paragraph',
  'heading',
  'text',
  'hardBreak',
  'bulletList',
  'orderedList',
  'listItem',
  'blockquote',
]);

/** Whether a TipTap document holds anything to post. */
export function docHasContent(doc: Doc | null | undefined): boolean {
  if (!doc) return false;
  const walk = (n: unknown): boolean => {
    if (!n || typeof n !== 'object') return false;
    const node = n as { type?: string; text?: string; content?: unknown[] };
    if (node.type && !TEXT_NODES.has(node.type)) return true;
    if (node.type === 'text' && node.text?.trim()) return true;
    return Array.isArray(node.content) && node.content.some(walk);
  };
  return walk(doc);
}

/** When the next notification may go, if it has to wait. */
export function notifyWait(blog: LiveDetail, now = Date.now()): string | null {
  if (!blog.notifyFrom) return null;
  return new Date(blog.notifyFrom).getTime() > now
    ? formatDateTime(blog.notifyFrom)
    : null;
}

/**
 * "Post an update": an optional headline and the text, with everything a
 * story can hold (stocks, charts, indices, pictures, videos, quotes), pin
 * to the top, and send it to app readers as a notification. Newest updates
 * go on top for readers. Ctrl+Enter posts.
 */
export function Composer({ blog }: { blog: LiveDetail }) {
  const qc = useQueryClient();
  const [round, setRound] = useState(0);
  const [title, setTitle] = useState('');
  const [doc, setDoc] = useState<Doc | null>(null);
  const [pin, setPin] = useState(false);
  const [notify, setNotify] = useState(false);
  const [busy, setBusy] = useState(false);
  const hasContent = docHasContent(doc);
  const pending = useRef(false);
  pending.current = hasContent || !!title.trim();

  // A half-written update isn't lost by closing the tab unawares.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (pending.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, []);

  if (!blog.can.update) return null;
  if (blog.status === 'ENDED') {
    return (
      <Alert>
        <AlertDescription>
          This live blog has ended, so it takes no more updates. Resume it to
          post again.
        </AlertDescription>
      </Alert>
    );
  }

  const wait = notifyWait(blog);
  const canNotify = blog.can.feature && blog.isRunning;
  const pinFull = blog.counts.pinned >= 3;

  async function post() {
    if (busy || !hasContent) return;
    setBusy(true);
    try {
      const res = await api<{ update: LiveDeskUpdate; notice: string | null }>(
        `staff/live-blogs/${blog.id}/updates`,
        {
          method: 'POST',
          body: {
            ...(title.trim() ? { title: title.trim() } : {}),
            content: doc,
            isPinned: pin,
            notify: canNotify && notify && !wait,
          },
        },
      );
      toast.success(res.notice ?? 'Posted.');
      setTitle('');
      setDoc(null);
      setPin(false);
      setNotify(false);
      setRound((r) => r + 1);
      void qc.invalidateQueries({ queryKey: liveKeys.updates(blog.id) });
      void qc.invalidateQueries({ queryKey: liveKeys.blog(blog.id) });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card
      className="gap-3"
      onKeyDown={(e) => {
        if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
          e.preventDefault();
          void post();
        }
      }}
    >
      <CardHeader>
        <CardTitle className="text-sm">Post an update</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder="Update headline (optional), e.g. Silver crosses ₹95,000 a kg"
          aria-label="Update headline"
          maxLength={200}
          disabled={busy}
        />
        <ArticleEditor
          key={round}
          articleId={blog.id}
          initialContent={{}}
          editable={!busy}
          onChange={setDoc}
          compact
          label="Update text"
        />
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          <Label className="flex items-center gap-2 font-normal">
            <Checkbox
              checked={pin}
              onCheckedChange={(v) => setPin(v === true)}
              disabled={busy || (pinFull && !pin)}
            />
            <Pin className="size-3.5 text-muted-foreground" aria-hidden />
            Pin to the top
            {pinFull && (
              <span className="text-xs text-muted-foreground">
                (3 pinned already)
              </span>
            )}
          </Label>
          {canNotify && (
            <Label className="flex items-center gap-2 font-normal">
              <Checkbox
                checked={notify && !wait}
                onCheckedChange={(v) => setNotify(v === true)}
                disabled={busy || !!wait}
              />
              <BellRing className="size-3.5 text-muted-foreground" aria-hidden />
              Send as a notification
              {wait && (
                <span className="text-xs text-muted-foreground">
                  (next one from {wait})
                </span>
              )}
            </Label>
          )}
          <Button
            className="ml-auto"
            onClick={() => void post()}
            disabled={busy || !hasContent}
          >
            <Send /> {busy ? 'Posting…' : 'Post update'}
          </Button>
        </div>
        {blog.status !== 'LIVE' ? (
          <p className="text-xs text-muted-foreground">
            Readers see updates once the live blog is live. You can prepare a
            few before it starts.
          </p>
        ) : (
          <p className="text-xs text-muted-foreground">
            Goes to the top of the live blog on the website and in the app at
            once. Ctrl+Enter posts.
          </p>
        )}
      </CardContent>
    </Card>
  );
}

/** Editing a posted update: its headline and text. */
export function EditUpdateDialog({
  blogId,
  update,
  onOpenChange,
}: {
  blogId: string;
  update: LiveDeskUpdate | null;
  onOpenChange: (o: boolean) => void;
}) {
  const qc = useQueryClient();
  const [title, setTitle] = useState('');
  const [doc, setDoc] = useState<Doc | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<string | null>(null);
  // A new update to edit: start from its saved words.
  if (update && opened !== update.id) {
    setOpened(update.id);
    setTitle(update.title ?? '');
    setDoc(update.content);
    setError(null);
  }

  async function save() {
    if (!update || !docHasContent(doc)) {
      return setError('Write the update first.');
    }
    setBusy(true);
    setError(null);
    try {
      await api(`staff/live-blogs/${blogId}/updates/${update.id}`, {
        method: 'PATCH',
        body: { title: title.trim(), content: doc },
      });
      toast.success('Update saved.');
      void qc.invalidateQueries({ queryKey: liveKeys.updates(blogId) });
      void qc.invalidateQueries({ queryKey: liveKeys.blog(blogId) });
      onOpenChange(false);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={!!update}
      onOpenChange={(o) => {
        if (busy) return;
        if (!o) setOpened(null);
        onOpenChange(o);
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>Edit update</DialogTitle>
          <DialogDescription>
            Readers see the change at once. Its time stays the same; a real
            change shows “Edited”.
          </DialogDescription>
        </DialogHeader>
        {update && (
          <div className="space-y-3">
            <Input
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Update headline (optional)"
              aria-label="Update headline"
              maxLength={200}
              disabled={busy}
            />
            <ArticleEditor
              key={update.id}
              articleId={blogId}
              initialContent={update.content ?? {}}
              editable={!busy}
              onChange={setDoc}
              compact
              label="Update text"
            />
          </div>
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button
            variant="outline"
            onClick={() => {
              setOpened(null);
              onOpenChange(false);
            }}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={busy}>
            {busy ? 'Saving…' : 'Save update'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
