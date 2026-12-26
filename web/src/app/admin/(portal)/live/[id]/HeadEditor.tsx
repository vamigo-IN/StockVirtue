'use client';

import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  Check,
  Loader2,
  Plus,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import { api, errorMessage } from '@/portal/api';
import type { LiveDetail } from '@/portal/live';

/// Pause after typing before the head is saved.
const AUTOSAVE_MS = 1_500;
/// The API's limits (live-rules.ts).
const MAX_POINTS = 8;
const MAX_POINT = 240;

type Field = 'title' | 'summary' | 'keyPoints';
type SaveState = 'saved' | 'dirty' | 'saving' | 'error';

const cleanPoints = (points: string[]) =>
  points.map((p) => p.trim()).filter(Boolean);
const sameList = (a: string[], b: string[]) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

/**
 * The live blog's head: the headline (it can change as the story moves),
 * the summary under it and the key points readers see first. Anyone on the
 * desk may change them; each change saves itself after a short pause.
 */
export function HeadEditor({
  blog,
  onBlog,
  editable,
}: {
  blog: LiveDetail;
  onBlog: (b: LiveDetail) => void;
  editable: boolean;
}) {
  const [title, setTitle] = useState(blog.title);
  const [summary, setSummary] = useState(blog.summary);
  const [points, setPoints] = useState<string[]>(blog.keyPoints);
  const [state, setState] = useState<SaveState>('saved');
  const [error, setError] = useState('');
  const values = useRef({ title, summary, points });
  values.current = { title, summary, points };
  const dirty = useRef(new Set<Field>());
  const saving = useRef(false);
  const timer = useRef<number | undefined>(undefined);

  // The server's copy, when nothing here waits to be saved (a colleague's
  // change, or the answer to our own save, trimmed).
  useEffect(() => {
    if (dirty.current.size || saving.current) return;
    setTitle((t) => (t.trim() === blog.title ? t : blog.title));
    setSummary((s) => (s.trim() === blog.summary ? s : blog.summary));
    setPoints((p) => (sameList(cleanPoints(p), blog.keyPoints) ? p : blog.keyPoints));
  }, [blog.title, blog.summary, blog.keyPoints]);

  const persist = useCallback(async () => {
    window.clearTimeout(timer.current);
    if (saving.current || !dirty.current.size) return;
    const fields = [...dirty.current];
    dirty.current.clear();
    const v = values.current;
    const body: Record<string, unknown> = {};
    if (fields.includes('title')) {
      if (v.title.trim().length < 3) {
        dirty.current.add('title');
        setState('error');
        setError('The headline needs at least 3 characters.');
        return;
      }
      body.title = v.title.trim();
    }
    if (fields.includes('summary')) body.summary = v.summary.trim();
    if (fields.includes('keyPoints')) body.keyPoints = cleanPoints(v.points);
    saving.current = true;
    setState('saving');
    try {
      const next = await api<LiveDetail>(`staff/live-blogs/${blog.id}`, {
        method: 'PATCH',
        body,
      });
      saving.current = false;
      onBlog(next);
      if (dirty.current.size) {
        setState('dirty');
        timer.current = window.setTimeout(() => void persist(), AUTOSAVE_MS);
      } else {
        setState('saved');
      }
    } catch (err) {
      saving.current = false;
      for (const f of fields) dirty.current.add(f);
      setState('error');
      setError(errorMessage(err));
    }
  }, [blog.id, onBlog]);

  // Unsaved words are not lost on leaving: one last save, and a warning.
  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty.current.size || saving.current) e.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      window.clearTimeout(timer.current);
    };
  }, []);

  function change(field: Field) {
    dirty.current.add(field);
    setState('dirty');
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void persist(), AUTOSAVE_MS);
  }

  function setPoint(i: number, text: string) {
    setPoints((p) => p.map((x, j) => (j === i ? text : x)));
    change('keyPoints');
  }
  function movePoint(i: number, by: -1 | 1) {
    setPoints((p) => {
      const next = [...p];
      const [item] = next.splice(i, 1);
      next.splice(i + by, 0, item);
      return next;
    });
    change('keyPoints');
  }
  function removePoint(i: number) {
    setPoints((p) => p.filter((_, j) => j !== i));
    change('keyPoints');
  }

  return (
    <div className="space-y-3">
      <div className="flex min-h-5 items-center justify-end">
        {state === 'saved' ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Check className="size-3.5 text-success" /> Saved
          </span>
        ) : state === 'saving' ? (
          <span className="flex items-center gap-1 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Saving…
          </span>
        ) : state === 'dirty' ? (
          <span className="text-xs text-muted-foreground">Unsaved changes</span>
        ) : (
          <button
            type="button"
            onClick={() => void persist()}
            title={error}
            className="flex items-center gap-1 text-xs text-destructive hover:underline"
          >
            <AlertCircle className="size-3.5" /> {error || 'Couldn’t save'}. Retry
          </button>
        )}
      </div>
      <textarea
        value={title}
        onChange={(e) => {
          setTitle(e.target.value.replace(/\n/g, ' '));
          change('title');
        }}
        onBlur={() => void persist()}
        placeholder="Headline"
        aria-label="Headline"
        maxLength={200}
        rows={1}
        disabled={!editable}
        className="field-sizing-content w-full resize-none bg-transparent font-display text-3xl leading-tight font-semibold outline-none placeholder:text-muted-foreground/60 disabled:opacity-100"
      />
      <Textarea
        value={summary}
        onChange={(e) => {
          setSummary(e.target.value);
          change('summary');
        }}
        onBlur={() => void persist()}
        placeholder="Summary: what this live blog follows, in a sentence or two. Shown under the headline, in search results and when it’s shared. Needed to go live."
        aria-label="Summary"
        maxLength={600}
        rows={2}
        disabled={!editable}
        className={cn(
          'resize-none bg-card',
          !summary.trim() && editable && 'border-dashed',
        )}
      />
      <Card className="gap-0 border-l-4 border-l-primary py-0">
        <CardContent className="space-y-2 px-4 py-3">
          <div className="flex items-baseline justify-between gap-3">
            <p className="text-sm font-semibold">Key points</p>
            <p className="text-xs text-muted-foreground">
              At the very top for readers. Keep them current: up to {MAX_POINTS}.
            </p>
          </div>
          {points.length === 0 && (
            <p className="text-sm text-muted-foreground">
              The few things a reader needs to know right now, e.g. “Gold
              rises ₹600 to ₹78,400 per 10 g on MCX”.
            </p>
          )}
          <ol className="space-y-1.5">
            {points.map((p, i) => (
              <li key={i} className="flex items-center gap-1.5">
                <span className="w-4 shrink-0 text-right text-xs text-muted-foreground tabular-nums">
                  {i + 1}
                </span>
                <Input
                  value={p}
                  onChange={(e) => setPoint(i, e.target.value)}
                  onBlur={() => void persist()}
                  maxLength={MAX_POINT}
                  disabled={!editable}
                  aria-label={`Key point ${i + 1}`}
                  placeholder="A key point"
                />
                {editable && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      onClick={() => movePoint(i, -1)}
                      disabled={i === 0}
                      aria-label={`Move key point ${i + 1} up`}
                    >
                      <ArrowUp />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      onClick={() => movePoint(i, 1)}
                      disabled={i === points.length - 1}
                      aria-label={`Move key point ${i + 1} down`}
                    >
                      <ArrowDown />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-8 shrink-0"
                      onClick={() => removePoint(i)}
                      aria-label={`Remove key point ${i + 1}`}
                    >
                      <X />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ol>
          {editable && points.length < MAX_POINTS && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => setPoints((p) => [...p, ''])}
            >
              <Plus /> Add key point
            </Button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
