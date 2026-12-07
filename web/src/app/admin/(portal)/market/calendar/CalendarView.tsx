'use client';

import { useQueryClient } from '@tanstack/react-query';
import {
  AlertTriangle,
  ExternalLink,
  Pencil,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
} from 'lucide-react';
import { useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  ConfirmDialog,
  PageHeader,
  QueryError,
  RowsSkeleton,
} from '@/components/portal/common';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import {
  dayLabel,
  daysBetween,
  monthLabel,
  SEGMENT_NAME,
  SEGMENT_SHORT,
} from '@/market/calendar';
import type { MarketSegment, SegmentDay } from '@/market/types';
import { api, errorMessage } from '@/portal/api';
import { formatDateTime, timeAgo } from '@/portal/format';
import {
  exchangeRows,
  groupDays,
  KIND_LABEL,
  replacedListings,
  type DayGroup,
} from '@/portal/market-calendar';
import { qk, useMarketCalendar } from '@/portal/queries';
import type {
  CalendarEntryView,
  CalendarSyncResult,
  MarketCalendarOverview,
  RegularHoursRow,
} from '@/portal/types';
import { EntryDialog } from './EntryDialog';

type Synced = MarketCalendarOverview['synced'];

export function CalendarView() {
  const qc = useQueryClient();
  const query = useMarketCalendar();
  const [editing, setEditing] = useState<CalendarEntryView | 'new' | null>(
    null,
  );
  const [removing, setRemoving] = useState<CalendarEntryView | null>(null);
  const data = query.data;

  return (
    <div className="space-y-6 pb-24">
      <PageHeader
        title="Market calendar"
        description="When each market trades: the regular hours, the exchanges’ holidays, and special sessions such as Muhurat trading. The app’s order engine, the app and the website all follow it. Times are IST."
        actions={
          <Button onClick={() => setEditing('new')} disabled={!data}>
            <Plus /> Add entry
          </Button>
        }
      />
      {query.error ? (
        <QueryError error={query.error} onRetry={() => void query.refetch()} />
      ) : !data ? (
        <RowsSkeleton rows={6} />
      ) : (
        <>
          <RegularHoursCard rows={data.regular} />
          <DaysCard data={data} onEdit={setEditing} onRemove={setRemoving} />
          <EntryDialog
            entry={editing}
            onOpenChange={(o) => !o && setEditing(null)}
            today={data.today}
            holidays={data.synced.holidays}
          />
        </>
      )}
      <ConfirmDialog
        open={!!removing}
        onOpenChange={(o) => !o && setRemoving(null)}
        title={
          removing
            ? `Delete “${removing.name}” on ${dayLabel(removing.date, true)}?`
            : 'Delete this entry?'
        }
        description={
          <p>
            That day goes back to what the exchanges’ data says for its
            markets, or to the regular hours. The app and the website follow
            within a few minutes.
          </p>
        }
        confirmLabel="Delete"
        destructive
        onConfirm={async () => {
          if (!removing) return;
          await api(`staff/market/calendar/${removing.id}`, {
            method: 'DELETE',
          });
          await qc.invalidateQueries({ queryKey: qk.marketCalendar });
          toast.success(`“${removing.name}” deleted.`);
        }}
      />
    </div>
  );
}

// ── Regular hours ────────────────────────────────────────────────────────

function RegularHoursCard({ rows }: { rows: RegularHoursRow[] }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>Regular hours</CardTitle>
        <CardDescription>
          Each market’s ordinary week, as the exchanges’ circulars set it. These
          are built in; to change one day, add an entry.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 sm:px-6">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Market</TableHead>
                <TableHead>Days</TableHead>
                <TableHead>Pre-open</TableHead>
                <TableHead>Trading</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="align-top">
                    <div className="font-medium">{r.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {r.exchanges.join(', ')}
                    </div>
                  </TableCell>
                  <TableCell className="align-top">{r.days}</TableCell>
                  <TableCell className="align-top font-mono tabular-nums">
                    {r.preOpen ? `${r.preOpen.start}–${r.preOpen.end}` : '—'}
                  </TableCell>
                  <TableCell className="align-top">
                    {r.sessions.map((s) => (
                      <div
                        key={`${s.start}-${s.end}`}
                        className="font-mono tabular-nums"
                      >
                        {s.label && (
                          <span className="font-sans text-muted-foreground">
                            {s.label}{' '}
                          </span>
                        )}
                        {s.start}–{s.end}
                      </div>
                    ))}
                    {r.note && (
                      <p className="mt-1 max-w-md text-xs whitespace-normal text-muted-foreground">
                        {r.note}
                      </p>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </CardContent>
    </Card>
  );
}

// ── Holidays and special sessions ────────────────────────────────────────

const TONE = {
  holiday: 'border-destructive/30 bg-destructive/10 text-destructive',
  special: 'border-primary/30 bg-primary/10 text-primary',
  partial: 'border-warning/30 bg-warning/10 text-warning',
  trading: 'border-success/30 bg-success/10 text-success',
} as const;

function KindBadge({ tone, label }: { tone: keyof typeof TONE; label: string }) {
  return (
    <Badge variant="outline" className={cn('font-medium', TONE[tone])}>
      {label}
    </Badge>
  );
}

function SegmentChips({ segments }: { segments: MarketSegment[] }) {
  return (
    <>
      {segments.map((s) => (
        <Badge
          key={s}
          variant="outline"
          className="font-normal"
          title={SEGMENT_NAME[s]}
        >
          {SEGMENT_SHORT[s]}
        </Badge>
      ))}
    </>
  );
}

/** A web address's host, or null for anything that isn't an http(s) link. */
function hostOf(url: string | null): string | null {
  if (!url || !/^https?:\/\//i.test(url)) return null;
  try {
    return new URL(url).hostname || null;
  } catch {
    return null;
  }
}

/** A source, linked when it has a web address. */
function Source({ text, url }: { text: string | null; url: string | null }) {
  const host = hostOf(url);
  const href = host ? url : null;
  const label = text || host;
  if (!label) return null;
  return href ? (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex items-center gap-0.5 underline-offset-2 hover:underline"
    >
      {label}
      <ExternalLink className="size-3" aria-hidden="true" />
    </a>
  ) : (
    <span>{label}</span>
  );
}

const windows = (sessions: { start: string; end: string }[]) =>
  sessions.map((s) => `${s.start}–${s.end}`).join(', ');

/** The exchanges' word for a day: closed, part day or a special session. */
function exchangeHours(d: SegmentDay): string {
  if (d.status === 'closed') return 'Closed all day';
  if (d.status === 'partial') return `Trades only ${windows(d.sessions)}`;
  if (d.timingsTba || d.sessions.length === 0) return 'Timings to be announced';
  return windows(d.sessions);
}

function entryHours(e: CalendarEntryView): string {
  if (e.kind === 'HOLIDAY') return 'Closed all day';
  if (e.kind === 'TRADING_DAY') return 'Regular hours';
  return e.opensAt && e.closesAt
    ? `${e.opensAt}–${e.closesAt}`
    : 'Timings to be announced';
}

/** Where an exchange day comes from: NSE's list, the bundled copy, … */
function exchangeSource(d: SegmentDay, synced: Synced) {
  if (d.source === 'nse') return { text: 'NSE’s holiday list', url: synced.url };
  if (d.source === 'curated') {
    return { text: 'StockVirtue’s copy of the exchanges’ lists', url: null };
  }
  return { text: d.source, url: d.sourceUrl };
}

function SyncLine({ synced }: { synced: Synced }) {
  // The last try failed after the last good read (or there never was one).
  const failed =
    synced.lastError !== null &&
    (synced.fetchedAt === null ||
      (synced.checkedAt ?? '') > synced.fetchedAt);
  const due =
    synced.missingYear !== null ? (
      <>
        {' '}
        The {synced.missingYear} list isn’t saved yet: the server asks NSE for
        it until it is.
      </>
    ) : (
      <>
        {' '}
        NSE isn’t asked again until a year is missing (it publishes the next
        year’s list in mid-December).
      </>
    );
  return (
    <>
      {synced.source === 'nse' ? (
        <>
          The exchanges’ holidays come from NSE’s holiday list, saved here
          {synced.years.length > 0 ? ` (${synced.years.join(', ')})` : ''};
          read{' '}
          <span title={formatDateTime(synced.fetchedAt)}>
            {timeAgo(synced.fetchedAt)}
          </span>
          .{due}
        </>
      ) : (
        <>
          NSE’s holiday list hasn’t been read yet, so the calendar uses
          StockVirtue’s copy of the exchanges’ lists.{due}
        </>
      )}
      {failed && (
        <span className="mt-1 flex items-start gap-1.5 text-warning">
          <AlertTriangle
            className="mt-0.5 size-4 shrink-0"
            aria-hidden="true"
          />
          <span>
            NSE couldn’t be read{' '}
            <span title={formatDateTime(synced.checkedAt)}>
              {timeAgo(synced.checkedAt)}
            </span>{' '}
            ({synced.lastError}). If it keeps refusing the server, open{' '}
            <a
              href={synced.dataUrl}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2"
            >
              NSE’s holiday data
            </a>{' '}
            in your browser, save the page (Ctrl+S) and import the file.
          </span>
        </span>
      )}
    </>
  );
}

/** Only the segments the calendar reads: NSE's file lists a dozen. */
function pickSegments(raw: unknown): Record<string, unknown> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const all = raw as Record<string, unknown>;
  const picked: Record<string, unknown> = {};
  for (const key of ['CM', 'FO', 'CD', 'COM']) {
    if (key in all) picked[key] = all[key];
  }
  return picked;
}

function ImportButton() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  async function importFile(file: File) {
    setBusy(true);
    try {
      let raw: unknown;
      try {
        raw = JSON.parse(await file.text());
      } catch {
        toast.error(
          'That file isn’t NSE’s holiday list. Save the page NSE’s holiday data link opens, as it is, and import that.',
        );
        return;
      }
      const res = await api<CalendarSyncResult>(
        'staff/market/calendar/import',
        { method: 'POST', body: { list: pickSegments(raw) } },
      );
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      await qc.invalidateQueries({ queryKey: qk.marketCalendar });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }
  return (
    <>
      <input
        ref={input}
        type="file"
        accept="application/json,.json,.txt"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) void importFile(file);
        }}
      />
      <Button
        size="sm"
        variant="outline"
        onClick={() => input.current?.click()}
        disabled={busy}
        title="Import NSE’s holiday list saved from its site"
      >
        <Upload />
        {busy ? 'Importing…' : 'Import NSE file'}
      </Button>
    </>
  );
}

function SyncButton() {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  async function sync() {
    setBusy(true);
    try {
      const res = await api<CalendarSyncResult>('staff/market/calendar/sync', {
        method: 'POST',
      });
      if (res.ok) toast.success(res.message);
      else toast.error(res.message);
      await qc.invalidateQueries({ queryKey: qk.marketCalendar });
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button size="sm" variant="outline" onClick={sync} disabled={busy}>
      <RefreshCw className={cn(busy && 'animate-spin')} />
      {busy ? 'Fetching…' : 'Fetch from NSE'}
    </Button>
  );
}

function DaysCard({
  data,
  onEdit,
  onRemove,
}: {
  data: MarketCalendarOverview;
  onEdit: (e: CalendarEntryView) => void;
  onRemove: (e: CalendarEntryView) => void;
}) {
  const groups = groupDays(data.upcoming, data.entries, data.today);
  const months: { key: string; label: string; days: DayGroup[] }[] = [];
  for (const g of groups) {
    const key = g.date.slice(0, 7);
    const last = months[months.length - 1];
    if (last?.key === key) last.days.push(g);
    else months.push({ key, label: monthLabel(g.date), days: [g] });
  }
  const past = data.entries.filter((e) => e.date < data.today).reverse();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Holidays and special sessions</CardTitle>
        <CardDescription>
          The next 12 months: days when a market is closed, trades part of the
          day or holds a special session. Your entries decide their date for
          their markets, over the exchanges’ data. <SyncLine synced={data.synced} />
        </CardDescription>
        <CardAction className="flex flex-wrap justify-end gap-2">
          <SyncButton />
          <ImportButton />
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-6">
        {months.length === 0 ? (
          <p className="rounded-lg border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            No holidays or special sessions in the next 12 months.
          </p>
        ) : (
          months.map((m) => (
            <section key={m.key} aria-labelledby={`cal-${m.key}`}>
              <h3
                id={`cal-${m.key}`}
                className="mb-2 text-xs font-semibold tracking-wide text-muted-foreground uppercase"
              >
                {m.label}
              </h3>
              <ul className="divide-y rounded-lg border">
                {m.days.map((g) => (
                  <DayItem
                    key={g.date}
                    group={g}
                    today={data.today}
                    synced={data.synced}
                    onEdit={onEdit}
                    onRemove={onRemove}
                  />
                ))}
              </ul>
            </section>
          ))
        )}
        {past.length > 0 && (
          <details>
            <summary className="cursor-pointer text-sm font-medium">
              Past entries ({past.length})
            </summary>
            <ul className="mt-2 divide-y rounded-lg border">
              {past.map((e) => (
                <li key={e.id} className="p-3">
                  <EntryItem
                    entry={e}
                    synced={data.synced}
                    withDate
                    onEdit={onEdit}
                    onRemove={onRemove}
                  />
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
    </Card>
  );
}

function DayItem({
  group,
  today,
  synced,
  onEdit,
  onRemove,
}: {
  group: DayGroup;
  today: string;
  synced: Synced;
  onEdit: (e: CalendarEntryView) => void;
  onRemove: (e: CalendarEntryView) => void;
}) {
  const rows = exchangeRows(group).map((r) => ({
    ...r,
    source: exchangeSource(r.day, synced),
  }));
  const n = daysBetween(today, group.date);
  const when = n === 0 ? 'Today' : n === 1 ? 'Tomorrow' : `In ${n} days`;
  return (
    <li className="flex flex-col gap-3 p-3 sm:flex-row sm:gap-4 sm:p-4">
      <div className="w-28 shrink-0">
        <div className="font-medium">{dayLabel(group.date)}</div>
        <div
          className={cn(
            'text-xs',
            n === 0 ? 'font-medium text-primary' : 'text-muted-foreground',
          )}
        >
          {when}
        </div>
      </div>
      <div className="min-w-0 flex-1 space-y-2">
        {rows.map((r) => (
          <div
            key={r.segments.join()}
            className="rounded-md border bg-muted/30 px-3 py-2"
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <KindBadge
                tone={
                  r.day.status === 'closed'
                    ? 'holiday'
                    : r.day.status === 'partial'
                      ? 'partial'
                      : 'special'
                }
                label={
                  r.day.status === 'closed'
                    ? 'Holiday'
                    : r.day.status === 'partial'
                      ? 'Part day'
                      : 'Special session'
                }
              />
              <span className="font-medium">
                {r.day.name ?? 'Trading holiday'}
              </span>
              <span className="font-mono text-sm text-muted-foreground tabular-nums">
                {exchangeHours(r.day)}
              </span>
            </div>
            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
              <SegmentChips segments={r.segments} />
              <span className="text-xs text-muted-foreground">
                From the exchanges
                {(r.source.text || hostOf(r.source.url)) && (
                  <>
                    {' · '}
                    <Source {...r.source} />
                  </>
                )}
              </span>
            </div>
            {r.day.note && (
              <p className="mt-1 text-xs text-muted-foreground">{r.day.note}</p>
            )}
          </div>
        ))}
        {group.entries.map((e) => (
          <EntryItem
            key={e.id}
            entry={e}
            synced={synced}
            onEdit={onEdit}
            onRemove={onRemove}
          />
        ))}
        {rows.length === 0 && group.entries.length === 0 && (
          <p className="text-sm text-muted-foreground">
            Every market keeps its regular hours.
          </p>
        )}
      </div>
    </li>
  );
}

/** One of the owner's entries, with Edit and Delete. */
function EntryItem({
  entry,
  synced,
  withDate = false,
  onEdit,
  onRemove,
}: {
  entry: CalendarEntryView;
  synced: Synced;
  withDate?: boolean;
  onEdit: (e: CalendarEntryView) => void;
  onRemove: (e: CalendarEntryView) => void;
}) {
  const replaced = replacedListings(entry, synced);
  const on = dayLabel(entry.date, true);
  return (
    <div className={cn('flex items-start gap-2', !withDate && 'rounded-md border px-3 py-2')}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {withDate && <span className="text-sm font-medium">{on}</span>}
          <KindBadge
            tone={
              entry.kind === 'HOLIDAY'
                ? 'holiday'
                : entry.kind === 'TRADING_DAY'
                  ? 'trading'
                  : 'special'
            }
            label={KIND_LABEL[entry.kind]}
          />
          <span className="font-medium">{entry.name}</span>
          <span
            className={cn(
              'font-mono text-sm tabular-nums',
              entry.timingsTba ? 'text-warning' : 'text-muted-foreground',
            )}
          >
            {entryHours(entry)}
          </span>
        </div>
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
          <SegmentChips segments={entry.segments} />
          <span className="text-xs text-muted-foreground">
            Added here
            {(entry.source || hostOf(entry.sourceUrl)) && (
              <>
                {' · '}
                <Source text={entry.source} url={entry.sourceUrl} />
              </>
            )}
          </span>
        </div>
        {entry.note && (
          <p className="mt-1 text-xs text-muted-foreground">{entry.note}</p>
        )}
        {replaced.length > 0 && (
          <p className="mt-1 text-xs text-muted-foreground">
            Replaces the exchanges’ listing: {replaced.join(' · ')}
          </p>
        )}
      </div>
      <div className="flex shrink-0 gap-0.5">
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={() => onEdit(entry)}
          aria-label={`Edit ${entry.name} on ${on}`}
        >
          <Pencil />
        </Button>
        <Button
          variant="ghost"
          size="icon"
          className="size-8"
          onClick={() => onRemove(entry)}
          aria-label={`Delete ${entry.name} on ${on}`}
        >
          <Trash2 />
        </Button>
      </div>
    </div>
  );
}
