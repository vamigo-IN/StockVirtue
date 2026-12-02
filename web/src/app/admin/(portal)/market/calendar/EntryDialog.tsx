'use client';

import { useQueryClient } from '@tanstack/react-query';
import { AlertTriangle } from 'lucide-react';
import { useEffect, useState } from 'react';
import { toast } from 'sonner';
import { ChoiceSelect } from '@/components/editor/widget-form/pickers';
import { Button } from '@/components/ui/button';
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
import { Textarea } from '@/components/ui/textarea';
import { dayLabel, SEGMENT_NAME, SEGMENTS } from '@/market/calendar';
import { api, errorMessage } from '@/portal/api';
import {
  blankEntry,
  checkEntry,
  dateBounds,
  entryEffect,
  entryForm,
  KIND_LABEL,
  LIMITS,
  type EntryErrors,
  type EntryForm,
} from '@/portal/market-calendar';
import { qk } from '@/portal/queries';
import type {
  CalendarEntryKind,
  CalendarEntryView,
  SyncedHoliday,
} from '@/portal/types';

const KIND_CHOICES = (
  ['SPECIAL_SESSION', 'HOLIDAY', 'TRADING_DAY'] as const
).map((value) => ({ value, label: KIND_LABEL[value] }));

const KIND_HINT: Record<CalendarEntryKind, string> = {
  SPECIAL_SESSION:
    'The markets trade only between the times you give, on any day, weekends included (Muhurat trading). Without times they stay closed and show “timings to be announced”.',
  HOLIDAY:
    'The markets are closed all day, whatever the exchanges’ list says.',
  TRADING_DAY:
    'The markets keep their regular hours, even on a weekend or an exchange holiday: a holiday called off, or a full session on a Sunday.',
};

function Field({
  id,
  label,
  error,
  hint,
  children,
}: {
  id: string;
  label: string;
  error?: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {error ? (
        <p id={`${id}-error`} className="text-xs text-destructive">
          {error}
        </p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}

/** The aria props of a field that may show an error under it. */
const invalid = (id: string, error?: string) => ({
  'aria-invalid': error ? true : undefined,
  'aria-describedby': error ? `${id}-error` : undefined,
});

/**
 * Add or change an entry of the market calendar: a special session (such
 * as Muhurat trading), a holiday or a trading day, for one date and one or
 * more markets. `entry` is "new" to add one; null keeps the dialog shut.
 */
export function EntryDialog({
  entry,
  onOpenChange,
  today,
  holidays,
}: {
  entry: CalendarEntryView | 'new' | null;
  onOpenChange: (open: boolean) => void;
  /** Today in IST, from the API. */
  today: string;
  /** The exchanges' holidays, for the "changes nothing" caution. */
  holidays: SyncedHoliday[];
}) {
  const qc = useQueryClient();
  const [form, setForm] = useState<EntryForm>(blankEntry);
  const [errors, setErrors] = useState<EntryErrors>({});
  const [busy, setBusy] = useState(false);
  const editing = entry && entry !== 'new' ? entry : null;

  useEffect(() => {
    if (!entry) return;
    setForm(entry === 'new' ? blankEntry() : entryForm(entry));
    setErrors({});
  }, [entry]);

  function set<K extends keyof EntryForm>(key: K, value: EntryForm[K]) {
    setForm((f) => ({ ...f, [key]: value }));
    setErrors((e) => (e[key] ? { ...e, [key]: undefined } : e));
  }

  async function save(ev: React.FormEvent) {
    ev.preventDefault();
    const { errors: found, body } = checkEntry(form, today);
    setErrors(found);
    if (!body) return;
    setBusy(true);
    try {
      if (editing) {
        await api<CalendarEntryView>(`staff/market/calendar/${editing.id}`, {
          method: 'PUT',
          body,
        });
      } else {
        await api<CalendarEntryView>('staff/market/calendar', {
          method: 'POST',
          body,
        });
      }
      await qc.invalidateQueries({ queryKey: qk.marketCalendar });
      toast.success(
        `${editing ? 'Saved' : 'Added'} “${body.name}” on ${dayLabel(body.date, true)}. The app and the website follow within a few minutes.`,
      );
      onOpenChange(false);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const { min, max } = dateBounds(today);
  const special = form.kind === 'SPECIAL_SESSION';
  const effect = entryEffect(form, holidays);

  return (
    <Dialog open={!!entry} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent className="max-h-[92vh] overflow-y-auto sm:max-w-lg">
        <form onSubmit={save} className="space-y-4" noValidate>
          <DialogHeader>
            <DialogTitle>
              {editing ? `Edit ${editing.name}` : 'Add a calendar entry'}
            </DialogTitle>
            <DialogDescription>
              An entry decides its date for the markets you choose, over the
              exchanges’ own data. Times are IST.
            </DialogDescription>
          </DialogHeader>

          <fieldset disabled={busy} className="space-y-4">
            <div className="grid gap-4 sm:grid-cols-2">
              <Field id="cal-date" label="Date" error={errors.date}>
                <Input
                  id="cal-date"
                  type="date"
                  min={min}
                  max={max}
                  value={form.date}
                  onChange={(e) => set('date', e.target.value)}
                  {...invalid('cal-date', errors.date)}
                />
              </Field>
              <ChoiceSelect
                id="cal-kind"
                label="Kind"
                value={form.kind}
                onChange={(k) => set('kind', k)}
                choices={KIND_CHOICES}
              />
            </div>
            <p className="text-xs text-muted-foreground">
              {KIND_HINT[form.kind]}
            </p>

            <fieldset
              className="space-y-2"
              aria-describedby={
                errors.segments ? 'cal-segments-error' : undefined
              }
            >
              <legend className="text-sm font-medium">Markets</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {SEGMENTS.map((s) => (
                  <label key={s} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={form.segments.includes(s)}
                      onCheckedChange={(v) =>
                        set(
                          'segments',
                          v === true
                            ? SEGMENTS.filter(
                                (x) => x === s || form.segments.includes(x),
                              )
                            : form.segments.filter((x) => x !== s),
                        )
                      }
                      aria-invalid={errors.segments ? true : undefined}
                    />
                    {SEGMENT_NAME[s]}
                  </label>
                ))}
              </div>
              {errors.segments && (
                <p id="cal-segments-error" className="text-xs text-destructive">
                  {errors.segments}
                </p>
              )}
            </fieldset>

            {special && (
              <div className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                <Field id="cal-opens" label="Opens (IST)" error={errors.opensAt}>
                  <Input
                    id="cal-opens"
                    value={form.opensAt}
                    onChange={(e) => set('opensAt', e.target.value)}
                    placeholder="14:20"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={5}
                    className="font-mono"
                    {...invalid('cal-opens', errors.opensAt)}
                  />
                </Field>
                <Field
                  id="cal-closes"
                  label="Closes (IST)"
                  error={errors.closesAt}
                >
                  <Input
                    id="cal-closes"
                    value={form.closesAt}
                    onChange={(e) => set('closesAt', e.target.value)}
                    placeholder="15:30"
                    inputMode="numeric"
                    autoComplete="off"
                    maxLength={5}
                    className="font-mono"
                    {...invalid('cal-closes', errors.closesAt)}
                  />
                </Field>
                <p className="text-xs text-muted-foreground sm:col-span-2">
                  24-hour, as HH:MM. Leave both empty while the exchange
                  hasn’t announced the timings.
                </p>
              </div>
            )}

            <Field id="cal-name" label="Name" error={errors.name}>
              <Input
                id="cal-name"
                value={form.name}
                onChange={(e) => set('name', e.target.value)}
                placeholder="Muhurat trading"
                maxLength={LIMITS.name}
                {...invalid('cal-name', errors.name)}
              />
            </Field>
            <Field id="cal-note" label="Note (optional)" error={errors.note}>
              <Textarea
                id="cal-note"
                value={form.note}
                onChange={(e) => set('note', e.target.value)}
                placeholder="Pre-open 14:05 to 14:20."
                maxLength={LIMITS.note}
                rows={2}
                {...invalid('cal-note', errors.note)}
              />
            </Field>
            <Field
              id="cal-source"
              label="Source (optional)"
              error={errors.source}
              hint="Where the timings or the closure come from."
            >
              <Input
                id="cal-source"
                value={form.source}
                onChange={(e) => set('source', e.target.value)}
                placeholder="NSE circular NSE/CMTR/76941 (19 Oct 2026)"
                maxLength={LIMITS.source}
                {...invalid('cal-source', errors.source)}
              />
            </Field>
            <Field
              id="cal-url"
              label="Source link (optional)"
              error={errors.sourceUrl}
            >
              <Input
                id="cal-url"
                type="url"
                inputMode="url"
                value={form.sourceUrl}
                onChange={(e) => set('sourceUrl', e.target.value)}
                placeholder="https://nsearchives.nseindia.com/…"
                maxLength={LIMITS.sourceUrl}
                {...invalid('cal-url', errors.sourceUrl)}
              />
            </Field>
          </fieldset>

          {effect && (
            <div className="rounded-md border bg-muted/40 px-3 py-2 text-sm">
              <p>{effect.text}</p>
              {effect.caution && (
                <p className="mt-1 flex items-start gap-1.5 text-xs text-warning">
                  <AlertTriangle
                    className="mt-0.5 size-3.5 shrink-0"
                    aria-hidden="true"
                  />
                  {effect.caution}
                </p>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
              disabled={busy}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy}>
              {busy ? 'Saving…' : editing ? 'Save' : 'Add entry'}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
