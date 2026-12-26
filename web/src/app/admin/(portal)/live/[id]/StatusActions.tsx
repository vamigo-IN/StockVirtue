'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  CalendarClock,
  MoreHorizontal,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Undo2,
} from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/portal/common';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { api, errorMessage } from '@/portal/api';
import {
  COVERAGE_PRESETS,
  coverageEndFor,
  coverageLabel,
  invalidateLive,
  toLocalInput,
  type CoveragePreset,
  type LiveDetail,
} from '@/portal/live';

/** How long a live blog runs: a preset, a chosen time, or until ended. */
export interface CoverageChoice {
  mode: CoveragePreset | 'custom' | 'none';
  /** datetime-local, for `custom`. */
  custom: string;
}

/** The choice as the API wants it: an ISO time, null (no end), or a problem. */
export function coverageValue(
  c: CoverageChoice,
  from: Date,
): { endsAt: string | null } | { error: string } {
  if (c.mode === 'none') return { endsAt: null };
  if (c.mode === 'custom') {
    const at = new Date(c.custom);
    if (!c.custom || Number.isNaN(at.getTime())) {
      return { error: 'Pick the date and time it ends.' };
    }
    if (at.getTime() <= from.getTime()) {
      return { error: 'The end has to come after the start.' };
    }
    return { endsAt: at.toISOString() };
  }
  return { endsAt: coverageEndFor(c.mode, from).toISOString() };
}

/** The choice that matches a blog's current end (or today, when none). */
export function initialCoverage(
  endsAt: string | null,
  now = new Date(),
): CoverageChoice {
  if (endsAt && new Date(endsAt).getTime() > now.getTime()) {
    return { mode: 'custom', custom: toLocalInput(endsAt) };
  }
  return { mode: 'day', custom: '' };
}

/**
 * Daily, weekly, monthly, yearly (each ends at the end of that day, week,
 * month or year in India time, counted from `from`), a chosen time, or no
 * end at all (a blog that runs for years until someone ends it).
 */
export function CoverageChooser({
  value,
  onChange,
  from,
  idPrefix,
}: {
  value: CoverageChoice;
  onChange: (c: CoverageChoice) => void;
  from: Date;
  idPrefix: string;
}) {
  return (
    <RadioGroup
      value={value.mode}
      onValueChange={(mode) =>
        onChange({ ...value, mode: mode as CoverageChoice['mode'] })
      }
      className="gap-2"
      aria-label="How long it runs"
    >
      {COVERAGE_PRESETS.map((p) => (
        <div key={p.value} className="flex items-start gap-2">
          <RadioGroupItem
            value={p.value}
            id={`${idPrefix}-${p.value}`}
            className="mt-0.5"
          />
          <Label
            htmlFor={`${idPrefix}-${p.value}`}
            className="flex-col items-start gap-0 font-normal"
          >
            {p.label}
            <span className="text-xs text-muted-foreground">
              Ends {coverageLabel(coverageEndFor(p.value, from).toISOString())}
            </span>
          </Label>
        </div>
      ))}
      <div className="flex items-start gap-2">
        <RadioGroupItem
          value="custom"
          id={`${idPrefix}-custom`}
          className="mt-0.5"
        />
        <div className="min-w-0 flex-1 space-y-1.5">
          <Label htmlFor={`${idPrefix}-custom`} className="font-normal">
            Until a date and time
          </Label>
          {value.mode === 'custom' && (
            <Input
              type="datetime-local"
              value={value.custom}
              onChange={(e) => onChange({ ...value, custom: e.target.value })}
              aria-label="Ends at (your local time)"
            />
          )}
        </div>
      </div>
      <div className="flex items-start gap-2">
        <RadioGroupItem
          value="none"
          id={`${idPrefix}-none`}
          className="mt-0.5"
        />
        <Label
          htmlFor={`${idPrefix}-none`}
          className="flex-col items-start gap-0 font-normal"
        >
          No end
          <span className="text-xs text-muted-foreground">
            Runs until you end it, for months or years.
          </span>
        </Label>
      </div>
    </RadioGroup>
  );
}

type Ask =
  | 'go-live'
  | 'schedule'
  | 'resume'
  | 'end'
  | 'unpublish'
  | 'unschedule'
  | 'delete';

/** datetime-local for an hour from now, on the minute. */
function inAnHour() {
  const d = new Date(Date.now() + 3600_000);
  d.setSeconds(0, 0);
  return toLocalInput(d);
}

/**
 * The desk's status buttons (live.manage): Go live, Schedule, End, Resume,
 * Unschedule, Unpublish and Delete, as the status allows. Going live and
 * resuming ask how long it runs.
 */
export function StatusActions({
  blog,
  onBlog,
}: {
  blog: LiveDetail;
  onBlog: (b: LiveDetail) => void;
}) {
  const router = useRouter();
  const qc = useQueryClient();
  const [ask, setAsk] = useState<Ask | null>(null);
  const [coverage, setCoverage] = useState<CoverageChoice>(() =>
    initialCoverage(blog.endsAt),
  );
  const [startAt, setStartAt] = useState(inAnHour);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!blog.can.manage) return null;

  const open = (a: Ask) => {
    setError(null);
    if (a === 'go-live' || a === 'schedule') {
      setCoverage(initialCoverage(blog.endsAt));
    }
    if (a === 'resume') setCoverage({ mode: 'day', custom: '' });
    if (a === 'schedule') {
      setStartAt(
        blog.startsAt && new Date(blog.startsAt).getTime() > Date.now()
          ? toLocalInput(blog.startsAt)
          : inAnHour(),
      );
    }
    setAsk(a);
  };

  async function call(path: string, body?: unknown, done?: string) {
    const next = await api<LiveDetail>(`staff/live-blogs/${blog.id}/${path}`, {
      method: 'POST',
      body: body ?? {},
    });
    onBlog(next);
    void invalidateLive(qc);
    if (done) toast.success(done);
  }

  async function submit() {
    setError(null);
    const start = ask === 'schedule' ? new Date(startAt) : new Date();
    if (ask === 'schedule' && (!startAt || Number.isNaN(start.getTime()))) {
      return setError('Pick when it starts.');
    }
    const end = coverageValue(coverage, start);
    if ('error' in end) return setError(end.error);
    setBusy(true);
    try {
      if (ask === 'go-live') {
        await call('go-live', { endsAt: end.endsAt }, 'The live blog is live.');
      } else if (ask === 'schedule') {
        await call(
          'schedule',
          { startsAt: start.toISOString(), endsAt: end.endsAt },
          'Scheduled. It goes live by itself at that time.',
        );
      } else if (ask === 'resume') {
        await call('resume', { endsAt: end.endsAt }, 'The live blog runs again.');
      }
      setAsk(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const s = blog.status;
  const menu: { key: Ask; label: string; icon: typeof Trash2; danger?: boolean }[] =
    [];
  if (s === 'LIVE' || s === 'ENDED') {
    menu.push({ key: 'unpublish', label: 'Unpublish', icon: Undo2 });
  }
  if (s === 'DRAFT' || s === 'ENDED') {
    menu.push({ key: 'delete', label: 'Delete', icon: Trash2, danger: true });
  }
  const asking = ask === 'go-live' || ask === 'schedule' || ask === 'resume';

  return (
    <>
      {(s === 'DRAFT' || s === 'SCHEDULED') && (
        <Button size="sm" onClick={() => open('go-live')}>
          <Play /> {s === 'SCHEDULED' ? 'Go live now' : 'Go live'}
        </Button>
      )}
      {s === 'DRAFT' && (
        <Button size="sm" variant="outline" onClick={() => open('schedule')}>
          <CalendarClock /> Schedule
        </Button>
      )}
      {s === 'SCHEDULED' && (
        <Button size="sm" variant="outline" onClick={() => open('unschedule')}>
          <Undo2 /> Unschedule
        </Button>
      )}
      {s === 'LIVE' && (
        <Button size="sm" variant="outline" onClick={() => open('end')}>
          <Square /> End live blog
        </Button>
      )}
      {s === 'ENDED' && (
        <Button size="sm" onClick={() => open('resume')}>
          <RotateCcw /> Resume
        </Button>
      )}
      {menu.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" variant="outline" className="size-8" aria-label="More actions">
              <MoreHorizontal />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {menu.map((m) => (
              <DropdownMenuItem
                key={m.key}
                variant={m.danger ? 'destructive' : 'default'}
                onSelect={() => open(m.key)}
              >
                <m.icon /> {m.label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}

      <Dialog open={asking} onOpenChange={(o) => !o && !busy && setAsk(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>
              {ask === 'schedule'
                ? 'Schedule the live blog'
                : ask === 'resume'
                  ? 'Resume the live blog'
                  : 'Go live'}
            </DialogTitle>
            <DialogDescription>
              {ask === 'schedule'
                ? 'It goes live by itself at the start time (your local time), and ends by itself at the end.'
                : ask === 'resume'
                  ? 'It runs again with the same address and updates, and takes new updates.'
                  : 'Readers see it on the website and in the app at once. It ends by itself at the end you pick.'}
              {blog.notifyOnLive && ask !== 'resume'
                ? ' App readers with breaking alerts on get a notification when it starts.'
                : ''}
            </DialogDescription>
          </DialogHeader>
          {ask !== 'resume' && blog.missing ? (
            <p className="rounded-md border border-warning/40 bg-warning/5 px-3 py-2 text-sm">
              {blog.missing}
            </p>
          ) : null}
          {ask === 'schedule' && (
            <div className="space-y-2">
              <Label htmlFor="live-start">Starts at</Label>
              <Input
                id="live-start"
                type="datetime-local"
                value={startAt}
                onChange={(e) => setStartAt(e.target.value)}
              />
            </div>
          )}
          <div className="space-y-2">
            <p className="text-sm font-medium">How long it runs</p>
            <CoverageChooser
              value={coverage}
              onChange={setCoverage}
              from={
                ask === 'schedule' && startAt && !Number.isNaN(new Date(startAt).getTime())
                  ? new Date(startAt)
                  : new Date()
              }
              idPrefix={`cov-${ask ?? 'x'}`}
            />
          </div>
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setAsk(null)} disabled={busy}>
              Cancel
            </Button>
            <Button
              onClick={() => void submit()}
              disabled={busy || (ask !== 'resume' && !!blog.missing)}
            >
              {busy
                ? 'Working…'
                : ask === 'schedule'
                  ? 'Schedule'
                  : ask === 'resume'
                    ? 'Resume'
                    : 'Go live now'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={ask === 'end'}
        onOpenChange={(o) => !o && setAsk(null)}
        title="End the live blog?"
        description={
          <p>
            It stays on the website and in the app as a record of the coverage,
            and takes no more updates. You can resume it later.
          </p>
        }
        confirmLabel="End live blog"
        onConfirm={() => call('end', undefined, 'The live blog has ended.')}
      />
      <ConfirmDialog
        open={ask === 'unschedule'}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Unschedule the live blog?"
        description={<p>It goes back to a draft and won’t start by itself.</p>}
        confirmLabel="Unschedule"
        onConfirm={() => call('unschedule', undefined, 'Back to a draft.')}
      />
      <ConfirmDialog
        open={ask === 'unpublish'}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Unpublish the live blog?"
        description={
          <p>
            It comes off the website and the app and goes back to a draft. Its
            address stops working until it goes live again.
          </p>
        }
        confirmLabel="Unpublish"
        destructive
        onConfirm={() => call('unpublish', undefined, 'Unpublished.')}
      />
      <ConfirmDialog
        open={ask === 'delete'}
        onOpenChange={(o) => !o && setAsk(null)}
        title="Delete the live blog?"
        description={
          <p>
            The live blog and all {blog.counts.posts + blog.counts.stories}{' '}
            of its updates are deleted for good. Stories added to it stay as
            they are.
          </p>
        }
        confirmLabel="Delete for good"
        destructive
        onConfirm={async () => {
          await api(`staff/live-blogs/${blog.id}`, { method: 'DELETE' });
          void invalidateLive(qc);
          toast.success('Live blog deleted.');
          router.push('/admin/live');
        }}
      />
    </>
  );
}
