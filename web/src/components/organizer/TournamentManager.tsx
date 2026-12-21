'use client';

import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  Award,
  Ban,
  Check,
  Copy,
  Download,
  ExternalLink,
  EyeOff,
  Loader2,
  Lock,
  Globe,
  Trash2,
  UserMinus,
  UserPlus,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { toast } from 'sonner';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Skeleton } from '@/components/ui/skeleton';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import { SITE } from '@/lib/site';
import { cn } from '@/lib/utils';
import { errorMessage, orgApi } from '@/organizer/api';
import { istDateTime, rupees, signedPct } from '@/organizer/format';
import {
  SEGMENT_LABELS,
  type StandingRow,
  type TournamentDetail,
} from '@/organizer/types';
import { useOrganizer } from './OrganizerShell';
import { PhaseBadge } from './PhaseBadge';
import { TournamentForm } from './TournamentForm';
import { TOURNAMENTS_KEY } from './TournamentsDashboard';

const key = (id: string) => ['organizer', 'tournament', id] as const;

/** One tournament: share it, follow the standings, change it, end it. */
export function TournamentManager({ id }: { id: string }) {
  const me = useOrganizer();
  const router = useRouter();
  const queryClient = useQueryClient();
  const q = useQuery({
    queryKey: key(id),
    queryFn: () => orgApi<TournamentDetail>(`organizer/tournaments/${id}`),
    // Live standings move with the market.
    refetchInterval: (query) =>
      query.state.data?.tournament.phase === 'live' ? 30_000 : false,
  });
  const [tab, setTab] = useState('standings');

  const update = (detail: TournamentDetail) => {
    queryClient.setQueryData(key(id), detail);
    void queryClient.invalidateQueries({ queryKey: TOURNAMENTS_KEY });
  };

  if (q.isPending) {
    return (
      <div className="space-y-4">
        <Skeleton className="h-10 w-2/3" />
        <Skeleton className="h-32" />
        <Skeleton className="h-64" />
      </div>
    );
  }
  if (q.isError) {
    return (
      <div className="space-y-4">
        <BackLink />
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(q.error)}</AlertDescription>
        </Alert>
      </div>
    );
  }

  const d = q.data;
  const t = d.tournament;

  return (
    <div className="space-y-6">
      <BackLink />
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-semibold">{t.name}</h1>
            <PhaseBadge phase={t.phase} />
            <Badge variant="outline" className="gap-1">
              {isListed(t) ? (
                <Globe className="size-3" aria-hidden />
              ) : (
                <Lock className="size-3" aria-hidden />
              )}
              {t.unpublishedAt ? 'Unpublished' : t.isPublic ? 'Public' : 'Private'}
            </Badge>
          </div>
          <p className="mt-1 text-sm text-muted-foreground">
            {istDateTime(t.startsAt)} → {istDateTime(t.endsAt)} IST
          </p>
          {t.webUrl && (
            <p className="mt-1 text-sm">
              <a
                href={t.webUrl}
                target="_blank"
                rel="noopener"
                className="inline-flex items-center gap-1.5 text-primary underline-offset-4 hover:underline"
              >
                <ExternalLink className="size-3.5" aria-hidden />
                Its page on the website
                {t.showStandings ? ' (with the standings)' : ''}
              </a>
            </p>
          )}
        </div>
        <ExportButton id={id} />
      </div>

      {t.phase === 'cancelled' && (
        <Alert variant="destructive">
          <Ban />
          <AlertTitle>Cancelled {istDateTime(t.cancelledAt)}</AlertTitle>
          <AlertDescription>{t.cancelReason}</AlertDescription>
        </Alert>
      )}

      {t.unpublishedAt && (t.phase === 'upcoming' || t.phase === 'live') && (
        <Alert>
          <EyeOff />
          <AlertTitle>Taken off the public list</AlertTitle>
          <AlertDescription>
            <p>
              StockVirtue did this on {istDateTime(t.unpublishedAt)} IST
              {t.unpublishedReason ? `: ${t.unpublishedReason}` : '.'}
            </p>
            <p>
              Everyone in it carries on as before, and people can still join
              with the code while joining is open. Reply to our email if you
              have questions.
            </p>
          </AlertDescription>
        </Alert>
      )}

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Fact
          label="In it"
          value={`${d.counts.active} / ${t.maxParticipants}`}
          hint={
            d.counts.left || d.counts.removed
              ? `${d.counts.left} left · ${d.counts.removed} removed`
              : undefined
          }
        />
        <Fact label="Capital each" value={rupees(t.capital)} />
        <Fact
          label="Joining"
          value={
            t.phase === 'cancelled' || new Date(t.joinUntil) <= new Date()
              ? 'Closed'
              : 'Open'
          }
          hint={`Until ${istDateTime(t.joinUntil)} IST`}
        />
        <Fact
          label="Can trade"
          value={t.segments.map((s) => SEGMENT_LABELS[s]).join(', ')}
          hint={
            t.minTrades
              ? `${t.minTrades} trade${t.minTrades === 1 ? '' : 's'} needed to be ranked`
              : undefined
          }
        />
      </div>

      {(t.phase === 'upcoming' || t.phase === 'live') && <ShareBox detail={d} />}

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="standings">Standings</TabsTrigger>
          <TabsTrigger value="settings">Settings</TabsTrigger>
          <TabsTrigger value="rules">Rules</TabsTrigger>
        </TabsList>
        <TabsContent value="standings" className="mt-4">
          <Standings detail={d} onChange={update} />
        </TabsContent>
        <TabsContent value="settings" className="mt-4 space-y-6">
          <TournamentForm
            key={`${t.id}:${t.phase}`}
            saved={t}
            phase={t.phase}
            maxParticipantsLimit={Math.max(me.maxParticipants, t.maxParticipants)}
            onSaved={(detail) => {
              update(detail);
              toast.success('Saved.');
            }}
          />
          <EndActions
            detail={d}
            onCancelled={update}
            onDeleted={() => {
              void queryClient.invalidateQueries({ queryKey: TOURNAMENTS_KEY });
              toast.success('Deleted.');
              router.push('/organizer/admin');
            }}
          />
        </TabsContent>
        <TabsContent value="rules" className="mt-4">
          <Card>
            <CardContent className="space-y-5 pt-6">
              {t.description && (
                <section>
                  <h3 className="mb-1 text-sm font-semibold">About</h3>
                  <p className="text-sm whitespace-pre-wrap">{t.description}</p>
                </section>
              )}
              <section>
                <h3 className="mb-1 text-sm font-semibold">Rules</h3>
                <p className="text-sm whitespace-pre-wrap">{t.rules}</p>
              </section>
              {t.prizes && (
                <section>
                  <h3 className="mb-1 text-sm font-semibold">Prizes</h3>
                  <p className="text-sm whitespace-pre-wrap">{t.prizes}</p>
                </section>
              )}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}

/** On the app's public Tournaments list. */
function isListed(t: TournamentDetail['tournament']): boolean {
  return t.isPublic && !t.unpublishedAt;
}

function BackLink() {
  return (
    <Link
      href="/organizer/admin"
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" aria-hidden /> Tournaments
    </Link>
  );
}

function Fact({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <Card className="gap-1 py-4">
      <CardContent className="px-4">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        <p className="mt-1 text-base font-semibold">{value}</p>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </CardContent>
    </Card>
  );
}

function useCopy() {
  const [copied, setCopied] = useState<string | null>(null);
  return {
    copied,
    copy: async (what: string, text: string) => {
      try {
        await navigator.clipboard.writeText(text);
        setCopied(what);
        setTimeout(() => setCopied((c) => (c === what ? null : c)), 2000);
      } catch {
        toast.error("Couldn't copy. Select the text and copy it yourself.");
      }
    },
  };
}

/** The code, and a ready-made message for participants. */
function ShareBox({ detail }: { detail: TournamentDetail }) {
  const t = detail.tournament;
  const { copied, copy } = useCopy();
  const message = [
    `Join "${t.name}" on StockVirtue, a trading competition with ${rupees(t.capital)} of virtual money each.`,
    `1. Install StockVirtue: ${SITE.playUrl}`,
    `2. Open Rooms, then Tournaments, and tap "Join with code".`,
    `3. Enter the code ${t.code}.`,
    `It runs from ${istDateTime(t.startsAt)} to ${istDateTime(t.endsAt)} IST.`,
  ].join('\n');
  return (
    <Card>
      <CardHeader>
        <CardTitle>Invite participants</CardTitle>
        <CardDescription>
          They join in the StockVirtue app (Android) with this code
          {isListed(t) ? ', or find it under Tournaments.' : '.'}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4 md:grid-cols-[auto_1fr]">
        <div className="flex items-center gap-3">
          <span className="rounded-lg border bg-muted px-4 py-2 font-mono text-2xl font-semibold tracking-[0.2em]">
            {t.code}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void copy('code', t.code)}
          >
            {copied === 'code' ? <Check /> : <Copy />}
            {copied === 'code' ? 'Copied' : 'Copy code'}
          </Button>
        </div>
        <div className="space-y-2">
          <pre className="max-h-40 overflow-auto rounded-lg border bg-muted/50 p-3 font-sans text-xs whitespace-pre-wrap">
            {message}
          </pre>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void copy('message', message)}
          >
            {copied === 'message' ? <Check /> : <Copy />}
            {copied === 'message' ? 'Copied' : 'Copy the message'}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function ExportButton({ id }: { id: string }) {
  const [busy, setBusy] = useState(false);
  async function download() {
    setBusy(true);
    try {
      const res = await orgApi<{ filename: string; csv: string }>(
        `organizer/tournaments/${id}/export`,
      );
      const url = URL.createObjectURL(
        new Blob([res.csv], { type: 'text/csv;charset=utf-8' }),
      );
      const a = document.createElement('a');
      a.href = url;
      a.download = res.filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Button variant="outline" onClick={() => void download()} disabled={busy}>
      {busy ? <Loader2 className="animate-spin" /> : <Download />}
      Download standings (CSV)
    </Button>
  );
}

function Standings({
  detail,
  onChange,
}: {
  detail: TournamentDetail;
  onChange: (d: TournamentDetail) => void;
}) {
  const t = detail.tournament;
  const s = detail.standings;
  const [acting, setActing] = useState<{
    row: StandingRow;
    action: 'remove' | 'restore';
  } | null>(null);
  const canAct = t.phase !== 'cancelled';
  const note = s.frozen
    ? `Final standings, stored ${istDateTime(s.valuedAt)} IST. Everyone who was in it at the end has a certificate in the app.`
    : s.valuedAt
      ? `Live: valued ${istDateTime(s.valuedAt)} IST at market prices. Updates every 30 seconds.`
      : 'Everyone holds the starting capital until it starts.';

  return (
    <Card>
      <CardHeader>
        <CardTitle>Standings</CardTitle>
        <CardDescription>
          {note} Ranked by return on the starting capital.
        </CardDescription>
      </CardHeader>
      <CardContent className="px-0 sm:px-6">
        {s.rows.length === 0 ? (
          <p className="px-6 py-10 text-center text-sm text-muted-foreground sm:px-0">
            No one has joined yet. Share the code to invite people.
          </p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-12">#</TableHead>
                <TableHead>Participant</TableHead>
                <TableHead className="text-right">Return</TableHead>
                <TableHead className="hidden text-right sm:table-cell">
                  Equity
                </TableHead>
                <TableHead className="hidden text-right sm:table-cell">
                  Trades
                </TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {s.rows.map((r) => (
                <TableRow
                  key={r.entryId}
                  className={cn(r.status !== 'ACTIVE' && 'opacity-60')}
                >
                  <TableCell className="font-semibold">{r.rank ?? '—'}</TableCell>
                  <TableCell>
                    <div className="font-medium">{r.name}</div>
                    {r.answer && (
                      <div className="text-xs text-muted-foreground">
                        {t.joinQuestion ? `${t.joinQuestion}: ` : ''}
                        {r.answer}
                      </div>
                    )}
                    <RowStatus row={r} minTrades={t.minTrades} />
                    {r.certificate && (
                      <a
                        href={r.certificate.url}
                        target="_blank"
                        rel="noopener"
                        className="mt-0.5 inline-flex items-center gap-1 text-xs text-primary underline-offset-4 hover:underline"
                      >
                        <Award className="size-3" aria-hidden />
                        Certificate
                        {r.certificate.name && r.certificate.name !== r.name
                          ? ` (${r.certificate.name})`
                          : ''}
                      </a>
                    )}
                  </TableCell>
                  <TableCell
                    className={cn(
                      'text-right font-mono',
                      r.returnPct > 0 && 'text-emerald-600 dark:text-emerald-400',
                      r.returnPct < 0 && 'text-destructive',
                    )}
                  >
                    {signedPct(r.returnPct)}
                  </TableCell>
                  <TableCell className="hidden text-right font-mono sm:table-cell">
                    {rupees(r.equity, true)}
                  </TableCell>
                  <TableCell className="hidden text-right font-mono sm:table-cell">
                    {r.trades}
                  </TableCell>
                  <TableCell className="text-right">
                    {canAct && !r.accountClosed && r.status === 'ACTIVE' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setActing({ row: r, action: 'remove' })}
                      >
                        <UserMinus /> Remove
                      </Button>
                    )}
                    {canAct && !r.accountClosed && r.status === 'REMOVED' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setActing({ row: r, action: 'restore' })}
                      >
                        <UserPlus /> Let back in
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
      <ParticipantDialog
        tournamentId={t.id}
        frozen={s.frozen}
        acting={acting}
        onClose={() => setActing(null)}
        onDone={(d) => {
          onChange(d);
          setActing(null);
        }}
      />
    </Card>
  );
}

function RowStatus({ row, minTrades }: { row: StandingRow; minTrades: number }) {
  const text = row.accountClosed
    ? 'Their StockVirtue account is closed'
    : row.status === 'LEFT'
      ? 'Left'
      : row.status === 'REMOVED'
        ? `Removed${row.removedReason ? `: ${row.removedReason}` : ''}`
        : !row.qualified
          ? `${row.trades} of ${minTrades} trades needed`
          : null;
  if (!text) return null;
  return <div className="mt-0.5 text-xs text-muted-foreground">{text}</div>;
}

function ParticipantDialog({
  tournamentId,
  frozen,
  acting,
  onClose,
  onDone,
}: {
  tournamentId: string;
  /** It has ended: this changes the final result and a certificate. */
  frozen: boolean;
  acting: { row: StandingRow; action: 'remove' | 'restore' } | null;
  onClose: () => void;
  onDone: (d: TournamentDetail) => void;
}) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removing = acting?.action === 'remove';

  async function go() {
    if (!acting) return;
    setBusy(true);
    setError(null);
    try {
      const d = await orgApi<TournamentDetail>(
        `organizer/tournaments/${tournamentId}/participants/${acting.row.entryId}/${acting.action}`,
        { method: 'POST', body: removing ? { reason } : {} },
      );
      toast.success(
        removing
          ? `${acting.row.name} was removed and told why.`
          : `${acting.row.name} is back in.`,
      );
      setReason('');
      onDone(d);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={acting !== null}
      onOpenChange={(open) => {
        if (!open) {
          setError(null);
          onClose();
        }
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>
            {removing
              ? `Remove ${acting?.row.name ?? ''}?`
              : `Let ${acting?.row.name ?? ''} back in?`}
          </DialogTitle>
          <DialogDescription>
            {removing
              ? frozen
                ? "They lose their place and their certificate stops being valid. The others move up. They're told the reason in the app. You can let them back in later."
                : "They can't trade in it any more and aren't ranked. They're told the reason in the app. You can let them back in later."
              : frozen
                ? 'They get their place and their certificate back.'
                : 'They can trade again and are ranked with everyone else.'}
          </DialogDescription>
        </DialogHeader>
        {removing && (
          <Textarea
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={300}
            rows={3}
            placeholder="Why, e.g. Shared an account with another participant."
            aria-label="Reason"
          />
        )}
        {error && <p className="text-sm text-destructive">{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={busy}>
            Keep as is
          </Button>
          <Button
            variant={removing ? 'destructive' : 'default'}
            onClick={() => void go()}
            disabled={busy || (removing && reason.trim().length < 3)}
          >
            {busy && <Loader2 className="animate-spin" />}
            {removing ? 'Remove' : 'Let back in'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Delete before the start; cancel while it's live. */
function EndActions({
  detail,
  onCancelled,
  onDeleted,
}: {
  detail: TournamentDetail;
  onCancelled: (d: TournamentDetail) => void;
  onDeleted: () => void;
}) {
  const t = detail.tournament;
  const [open, setOpen] = useState<'delete' | 'cancel' | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (t.phase === 'ended' || t.phase === 'cancelled') return null;
  const deleting = detail.canDelete;

  async function go() {
    setBusy(true);
    setError(null);
    try {
      if (deleting) {
        await orgApi(`organizer/tournaments/${t.id}`, { method: 'DELETE' });
        onDeleted();
      } else {
        const d = await orgApi<TournamentDetail>(
          `organizer/tournaments/${t.id}/cancel`,
          { method: 'POST', body: { reason } },
        );
        onCancelled(d);
        toast.success('Cancelled. Everyone in it was told.');
      }
      setOpen(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="border-destructive/30">
      <CardHeader>
        <CardTitle>{deleting ? 'Delete the tournament' : 'Cancel the tournament'}</CardTitle>
        <CardDescription>
          {deleting
            ? "It hasn't started, so it can be deleted. Everyone who joined is told."
            : 'Trading in it stops at once and pending orders are cancelled. Everyone in it is told your reason. This can’t be undone.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Button
          variant="destructive"
          onClick={() => setOpen(deleting ? 'delete' : 'cancel')}
        >
          {deleting ? <Trash2 /> : <Ban />}
          {deleting ? 'Delete' : 'Cancel the tournament'}
        </Button>
      </CardContent>
      <Dialog
        open={open !== null}
        onOpenChange={(o) => {
          if (!o) {
            setOpen(null);
            setError(null);
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {deleting ? `Delete ${t.name}?` : `Cancel ${t.name}?`}
            </DialogTitle>
            <DialogDescription>
              {deleting
                ? 'Its entries go too. This can’t be undone.'
                : 'Say why: everyone in it is told.'}
            </DialogDescription>
          </DialogHeader>
          {!deleting && (
            <Textarea
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              maxLength={500}
              rows={3}
              placeholder="e.g. The event was postponed to next term."
              aria-label="Reason"
            />
          )}
          {error && <p className="text-sm text-destructive">{error}</p>}
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(null)} disabled={busy}>
              Keep it
            </Button>
            <Button
              variant="destructive"
              onClick={() => void go()}
              disabled={busy || (!deleting && reason.trim().length < 5)}
            >
              {busy && <Loader2 className="animate-spin" />}
              {deleting ? 'Delete' : 'Cancel the tournament'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
