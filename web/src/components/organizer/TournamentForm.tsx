'use client';

import { AlertCircle, Info, Loader2, Lock, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import {
  errorMessage,
  orgApi,
  problemsOf,
  type FieldProblem,
} from '@/organizer/api';
import { fromIstInput, rupees, toIstInput } from '@/organizer/format';
import {
  SEGMENT_LABELS,
  SEGMENTS,
  type Phase,
  type Segment,
  type TournamentDetail,
} from '@/organizer/types';

/** As the API checks them (tournament-rules.ts). */
const CAPITAL_MIN = 10_000;
const CAPITAL_MAX = 10_00_00_000;
const DEFAULT_CAPITAL = 10_00_000;
const MAX_MIN_TRADES = 1000;

type Field =
  | 'name'
  | 'description'
  | 'rules'
  | 'prizes'
  | 'isPublic'
  | 'code'
  | 'capital'
  | 'startsAt'
  | 'endsAt'
  | 'joinUntil'
  | 'maxParticipants'
  | 'segments'
  | 'minTrades'
  | 'joinQuestion'
  | 'showStandings';

const ALL: Field[] = [
  'name',
  'description',
  'rules',
  'prizes',
  'isPublic',
  'code',
  'capital',
  'startsAt',
  'endsAt',
  'joinUntil',
  'maxParticipants',
  'segments',
  'minTrades',
  'joinQuestion',
  'showStandings',
];

/** What can still change, by phase (the API enforces the same). */
const EDITABLE: Record<Phase, ReadonlySet<Field>> = {
  upcoming: new Set(ALL),
  live: new Set<Field>([
    'name',
    'description',
    'rules',
    'prizes',
    'isPublic',
    'code',
    'endsAt',
    'joinUntil',
    'maxParticipants',
    'showStandings',
  ]),
  ended: new Set<Field>(['name', 'description', 'prizes', 'showStandings']),
  cancelled: new Set<Field>(['name', 'description', 'prizes']),
};

const STARTER_RULES = `1. One entry per person. Use your real name in the StockVirtue app so the winners can be identified.
2. Only trades in this tournament's account count. Your own StockVirtue account is separate.
3. Everyone starts with the same virtual capital. The ranking is by return on that capital when the tournament ends.
4. Prices, market hours and charges are StockVirtue's simulator's: live market prices, virtual money.
5. No sharing accounts and no collusion. The organizer may remove anyone who breaks these rules.
6. The organizer's decision on the final standings is final.`;

interface Values {
  name: string;
  description: string;
  rules: string;
  prizes: string;
  isPublic: boolean;
  code: string;
  capital: string;
  startsAt: string;
  endsAt: string;
  lateJoin: boolean;
  joinUntil: string;
  maxParticipants: string;
  segments: Segment[];
  minTrades: string;
  joinQuestion: string;
  showStandings: boolean;
}

/** Tomorrow 9:15 am to a week later 3:30 pm, in India time. */
function defaultTimes(): { startsAt: string; endsAt: string } {
  const istNow = new Date(Date.now() + (5 * 60 + 30) * 60_000);
  const day = (offset: number) => {
    const d = new Date(istNow);
    d.setUTCDate(d.getUTCDate() + offset);
    return d.toISOString().slice(0, 10);
  };
  return { startsAt: `${day(1)}T09:15`, endsAt: `${day(8)}T15:30` };
}

function initialValues(
  saved: TournamentDetail['tournament'] | null,
  maxParticipants: number,
): Values {
  if (!saved) {
    const { startsAt, endsAt } = defaultTimes();
    return {
      name: '',
      description: '',
      rules: '',
      prizes: '',
      isPublic: false,
      code: '',
      capital: String(DEFAULT_CAPITAL),
      startsAt,
      endsAt,
      lateJoin: false,
      joinUntil: '',
      maxParticipants: String(maxParticipants),
      segments: ['EQUITY', 'FNO'],
      minTrades: '0',
      joinQuestion: '',
      showStandings: false,
    };
  }
  const lateJoin = saved.joinUntil !== saved.startsAt;
  return {
    name: saved.name,
    description: saved.description ?? '',
    rules: saved.rules,
    prizes: saved.prizes ?? '',
    isPublic: saved.isPublic,
    code: saved.code,
    capital: String(saved.capital),
    startsAt: toIstInput(saved.startsAt),
    endsAt: toIstInput(saved.endsAt),
    lateJoin,
    joinUntil: lateJoin ? toIstInput(saved.joinUntil) : '',
    maxParticipants: String(saved.maxParticipants),
    segments: saved.segments,
    minTrades: String(saved.minTrades),
    joinQuestion: saved.joinQuestion ?? '',
    showStandings: saved.showStandings ?? false,
  };
}

/**
 * Creates a tournament, or changes one. Locked settings (by phase) stay on
 * the form, disabled, and are sent unchanged.
 */
export function TournamentForm({
  saved,
  phase,
  maxParticipantsLimit,
  onSaved,
}: {
  /** The tournament being changed; null for a new one. */
  saved: TournamentDetail['tournament'] | null;
  phase: Phase;
  maxParticipantsLimit: number;
  onSaved: (detail: TournamentDetail) => void;
}) {
  const [v, setV] = useState<Values>(() =>
    initialValues(saved, maxParticipantsLimit),
  );
  const [problems, setProblems] = useState<FieldProblem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const editable = EDITABLE[saved ? phase : 'upcoming'];
  const locked = (f: Field) => !editable.has(f);

  const set = <K extends keyof Values>(key: K, value: Values[K]) =>
    setV((old) => ({ ...old, [key]: value }));
  const problem = (f: Field | Field[]) =>
    problems.find((p) => (Array.isArray(f) ? f : [f]).includes(p.field as Field))
      ?.message;

  const capitalText = useMemo(() => {
    const n = Number(v.capital);
    return Number.isFinite(n) && n > 0 ? rupees(n) : null;
  }, [v.capital]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setProblems([]);
    const body = {
      name: v.name,
      description: v.description,
      rules: v.rules,
      prizes: v.prizes,
      isPublic: v.isPublic,
      code: v.code,
      capital: Number(v.capital),
      startsAt: fromIstInput(v.startsAt),
      endsAt: fromIstInput(v.endsAt),
      joinUntil: v.lateJoin ? fromIstInput(v.joinUntil) : '',
      maxParticipants: Number(v.maxParticipants),
      segments: v.segments,
      minTrades: Number(v.minTrades || 0),
      joinQuestion: v.joinQuestion,
      showStandings: v.showStandings,
    };
    try {
      const detail = saved
        ? await orgApi<TournamentDetail>(`organizer/tournaments/${saved.id}`, {
            method: 'PATCH',
            body,
          })
        : await orgApi<TournamentDetail>('organizer/tournaments', {
            method: 'POST',
            body,
          });
      onSaved(detail);
    } catch (err) {
      const found = problemsOf(err);
      setProblems(found);
      setError(
        found.length > 1
          ? 'Nothing was saved. Fix the fields marked below.'
          : errorMessage(err),
      );
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } finally {
      setBusy(false);
    }
  }

  const lockNote =
    saved && phase === 'live'
      ? 'It has started: the capital, the start, what can be traded, the trades needed and the joining question stay as they are.'
      : saved && phase === 'ended'
        ? 'Only the name, description, prizes and the standings on the website can change now.'
        : saved && phase === 'cancelled'
          ? 'Only the name, description and prizes can change now.'
          : null;

  return (
    <form onSubmit={submit} className="space-y-6" noValidate>
      {error && (
        <Alert variant="destructive" role="alert">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      {lockNote && (
        <Alert>
          <Lock />
          <AlertDescription>{lockNote}</AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader>
          <CardTitle>About it</CardTitle>
          <CardDescription>
            What participants see in the app before they join.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <FieldBox id="name" label="Name" error={problem('name')}>
            <Input
              id="name"
              value={v.name}
              onChange={(e) => set('name', e.target.value)}
              maxLength={80}
              placeholder="e.g. Trading Premier League 2026"
              disabled={locked('name')}
              aria-invalid={!!problem('name')}
              required
            />
          </FieldBox>
          <FieldBox
            id="description"
            label="Description (optional)"
            error={problem('description')}
          >
            <Textarea
              id="description"
              value={v.description}
              onChange={(e) => set('description', e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="Who it's for and what it's about."
              disabled={locked('description')}
            />
          </FieldBox>
          <FieldBox
            id="rules"
            label="Rules"
            hint="Everyone accepts these when they join. Changing them later tells everyone in it."
            error={problem('rules')}
            action={
              !locked('rules') && !v.rules.trim() ? (
                <Button
                  type="button"
                  variant="link"
                  size="sm"
                  className="h-auto px-0"
                  onClick={() => set('rules', STARTER_RULES)}
                >
                  <Sparkles /> Start from our template
                </Button>
              ) : null
            }
          >
            <Textarea
              id="rules"
              value={v.rules}
              onChange={(e) => set('rules', e.target.value)}
              maxLength={5000}
              rows={8}
              disabled={locked('rules')}
              aria-invalid={!!problem('rules')}
              required
            />
          </FieldBox>
          <FieldBox
            id="prizes"
            label="Prizes (optional)"
            hint="Prizes are yours to give: StockVirtue doesn't handle money for them."
            error={problem('prizes')}
          >
            <Textarea
              id="prizes"
              value={v.prizes}
              onChange={(e) => set('prizes', e.target.value)}
              maxLength={1000}
              rows={3}
              placeholder="e.g. Winner: certificate and internship interview."
              disabled={locked('prizes')}
            />
          </FieldBox>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Who can join and see it</CardTitle>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div>
              <Label htmlFor="isPublic">List it in the app</Label>
              <p className="mt-1 text-sm text-muted-foreground">
                {saved?.unpublishedAt
                  ? 'StockVirtue took it off the public list: for now, only people with the join code can join.'
                  : v.isPublic
                    ? 'Public: anyone can find it under Tournaments and join.'
                    : 'Private: only people with the join code can join.'}
              </p>
            </div>
            <Switch
              id="isPublic"
              checked={v.isPublic}
              onCheckedChange={(on) => set('isPublic', on)}
              disabled={locked('isPublic')}
            />
          </div>
          <div className="flex items-start justify-between gap-4 rounded-lg border p-4">
            <div>
              <Label htmlFor="showStandings">
                Show the standings on the website
              </Label>
              <p className="mt-1 text-sm text-muted-foreground">
                {v.showStandings
                  ? 'Anyone can see them on its page at stockvirtue.com, live and after it ends. People appear by first name and initial only, and the app tells them.'
                  : 'Only people in the tournament see them, in the app.'}
              </p>
            </div>
            <Switch
              id="showStandings"
              checked={v.showStandings}
              onCheckedChange={(on) => set('showStandings', on)}
              disabled={locked('showStandings')}
            />
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <FieldBox
              id="code"
              label="Join code"
              hint={saved ? '6–12 letters and digits.' : 'Leave empty for a random code, or choose 6–12 letters and digits.'}
              error={problem('code')}
            >
              <Input
                id="code"
                value={v.code}
                onChange={(e) =>
                  set(
                    'code',
                    e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''),
                  )
                }
                maxLength={12}
                placeholder={saved ? undefined : 'e.g. TPL2026'}
                className="font-mono tracking-wider"
                disabled={locked('code')}
                aria-invalid={!!problem('code')}
                autoComplete="off"
              />
            </FieldBox>
            <FieldBox
              id="maxParticipants"
              label="Participants, at most"
              hint={`Your account allows up to ${maxParticipantsLimit.toLocaleString('en-IN')}.`}
              error={problem('maxParticipants')}
            >
              <Input
                id="maxParticipants"
                type="number"
                inputMode="numeric"
                min={2}
                max={maxParticipantsLimit}
                value={v.maxParticipants}
                onChange={(e) => set('maxParticipants', e.target.value)}
                disabled={locked('maxParticipants')}
                aria-invalid={!!problem('maxParticipants')}
              />
            </FieldBox>
          </div>
          <FieldBox
            id="joinQuestion"
            label="A question for everyone who joins (optional)"
            hint="e.g. Roll number, or Section. Only you see the answers, beside their names."
            error={problem('joinQuestion')}
          >
            <Input
              id="joinQuestion"
              value={v.joinQuestion}
              onChange={(e) => set('joinQuestion', e.target.value)}
              maxLength={80}
              disabled={locked('joinQuestion')}
            />
          </FieldBox>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>When</CardTitle>
          <CardDescription>
            India time. Trading follows the market&apos;s own hours within
            these dates.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <FieldBox id="startsAt" label="Starts" error={problem('startsAt')}>
              <Input
                id="startsAt"
                type="datetime-local"
                value={v.startsAt}
                onChange={(e) => set('startsAt', e.target.value)}
                disabled={locked('startsAt')}
                aria-invalid={!!problem('startsAt')}
                required
              />
            </FieldBox>
            <FieldBox id="endsAt" label="Ends" error={problem('endsAt')}>
              <Input
                id="endsAt"
                type="datetime-local"
                value={v.endsAt}
                onChange={(e) => set('endsAt', e.target.value)}
                disabled={locked('endsAt')}
                aria-invalid={!!problem('endsAt')}
                required
              />
            </FieldBox>
          </div>
          <div className="space-y-3 rounded-lg border p-4">
            <div className="flex items-start justify-between gap-4">
              <div>
                <Label htmlFor="lateJoin">Let people join after it starts</Label>
                <p className="mt-1 text-sm text-muted-foreground">
                  Otherwise joining closes when it starts. Late joiners start
                  with the same capital.
                </p>
              </div>
              <Switch
                id="lateJoin"
                checked={v.lateJoin}
                onCheckedChange={(on) => {
                  set('lateJoin', on);
                  if (on && !v.joinUntil) set('joinUntil', v.endsAt);
                }}
                disabled={locked('joinUntil')}
              />
            </div>
            {v.lateJoin && (
              <FieldBox
                id="joinUntil"
                label="Joining closes"
                error={problem('joinUntil')}
              >
                <Input
                  id="joinUntil"
                  type="datetime-local"
                  value={v.joinUntil}
                  onChange={(e) => set('joinUntil', e.target.value)}
                  disabled={locked('joinUntil')}
                  aria-invalid={!!problem('joinUntil')}
                />
              </FieldBox>
            )}
            {!v.lateJoin && problem('joinUntil') && (
              <p className="text-sm text-destructive">{problem('joinUntil')}</p>
            )}
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Trading</CardTitle>
          <CardDescription>
            Everyone gets a separate tournament account with this virtual
            capital, apart from their own StockVirtue account.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-5">
          <div className="grid gap-5 sm:grid-cols-2">
            <FieldBox
              id="capital"
              label="Starting capital (₹)"
              hint={`${capitalText ? `${capitalText}. ` : ''}${rupees(CAPITAL_MIN)} to ${rupees(CAPITAL_MAX)}.`}
              error={problem('capital')}
            >
              <Input
                id="capital"
                type="number"
                inputMode="numeric"
                min={CAPITAL_MIN}
                max={CAPITAL_MAX}
                step={1000}
                value={v.capital}
                onChange={(e) => set('capital', e.target.value)}
                disabled={locked('capital')}
                aria-invalid={!!problem('capital')}
              />
            </FieldBox>
            <FieldBox
              id="minTrades"
              label="Trades needed to be ranked"
              hint="0 for none. Counts their own filled orders."
              error={problem('minTrades')}
            >
              <Input
                id="minTrades"
                type="number"
                inputMode="numeric"
                min={0}
                max={MAX_MIN_TRADES}
                value={v.minTrades}
                onChange={(e) => set('minTrades', e.target.value)}
                disabled={locked('minTrades')}
                aria-invalid={!!problem('minTrades')}
              />
            </FieldBox>
          </div>
          <fieldset className="space-y-3">
            <legend className="text-sm font-medium">What can be traded</legend>
            <div className="grid gap-2 sm:grid-cols-2">
              {SEGMENTS.map((s) => {
                const checked = v.segments.includes(s);
                return (
                  <label
                    key={s}
                    className={cn(
                      'flex items-center gap-3 rounded-lg border p-3 text-sm',
                      locked('segments') ? 'opacity-60' : 'cursor-pointer hover:bg-accent/40',
                    )}
                  >
                    <Checkbox
                      checked={checked}
                      disabled={locked('segments')}
                      onCheckedChange={(on) =>
                        set(
                          'segments',
                          SEGMENTS.filter((x) =>
                            x === s ? on === true : v.segments.includes(x),
                          ),
                        )
                      }
                    />
                    {SEGMENT_LABELS[s]}
                  </label>
                );
              })}
            </div>
            {problem('segments') && (
              <p className="text-sm text-destructive">{problem('segments')}</p>
            )}
          </fieldset>
          <p className="flex items-start gap-2 text-xs text-muted-foreground">
            <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            Ranking: return on the starting capital (open positions at live
            prices), highest first. Equal returns share a place.
          </p>
        </CardContent>
      </Card>

      <div className="flex justify-end gap-2">
        <Button type="submit" disabled={busy} size="lg">
          {busy && <Loader2 className="animate-spin" />}
          {saved ? 'Save changes' : 'Create tournament'}
        </Button>
      </div>
    </form>
  );
}

function FieldBox({
  id,
  label,
  hint,
  error,
  action,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>{label}</Label>
        {action}
      </div>
      {children}
      {error ? (
        <p className="text-sm text-destructive">{error}</p>
      ) : hint ? (
        <p className="text-xs text-muted-foreground">{hint}</p>
      ) : null}
    </div>
  );
}
