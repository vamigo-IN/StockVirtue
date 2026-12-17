'use client';

import { useQuery } from '@tanstack/react-query';
import { CalendarClock, Lock, Plus, Trophy, Users } from 'lucide-react';
import Link from 'next/link';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';
import { errorMessage, orgApi } from '@/organizer/api';
import { istDateTime, rupees } from '@/organizer/format';
import type { TournamentList } from '@/organizer/types';
import { useOrganizer } from './OrganizerShell';
import { PhaseBadge } from './PhaseBadge';

export const TOURNAMENTS_KEY = ['organizer', 'tournaments'] as const;

/** The organizer's home: their tournaments and what they can still host. */
export function TournamentsDashboard() {
  const me = useOrganizer();
  const q = useQuery({
    queryKey: TOURNAMENTS_KEY,
    queryFn: () => orgApi<TournamentList>('organizer/tournaments'),
    refetchInterval: 60_000,
  });

  const limits = q.data?.limits;
  const full = limits ? limits.running >= limits.maxActiveTournaments : false;

  return (
    <div>
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold">Tournaments</h1>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">
            Run trading competitions for {me.orgName}. Participants join in the
            StockVirtue app with your code and trade virtual money at live
            market prices; they&apos;re ranked by return.
          </p>
        </div>
        {full ? (
          <Button disabled title="You've reached the number you can run at once">
            <Plus /> New tournament
          </Button>
        ) : (
          <Button asChild>
            <Link href="/organizer/admin/tournaments/new">
              <Plus /> New tournament
            </Link>
          </Button>
        )}
      </div>

      {limits && (
        <p className="mb-4 text-sm text-muted-foreground">
          Running or upcoming: {limits.running} of{' '}
          {limits.maxActiveTournaments} at once · up to{' '}
          {limits.maxParticipants.toLocaleString('en-IN')} participants each.
          {full && ' Create the next one when one ends, or write to us for more.'}
        </p>
      )}

      {q.isPending ? (
        <div className="grid gap-4 md:grid-cols-2">
          {[0, 1].map((i) => (
            <Skeleton key={i} className="h-40 rounded-xl" />
          ))}
        </div>
      ) : q.isError ? (
        <Alert variant="destructive">
          <AlertDescription>{errorMessage(q.error)}</AlertDescription>
        </Alert>
      ) : q.data.tournaments.length === 0 ? (
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-14 text-center">
            <span className="grid size-12 place-items-center rounded-full bg-primary/10">
              <Trophy className="size-6 text-primary" aria-hidden />
            </span>
            <h2 className="text-lg font-semibold">Host your first tournament</h2>
            <p className="max-w-md text-sm text-muted-foreground">
              Choose the dates, the virtual capital everyone starts with, what
              can be traded and your rules. You get a join code to share;
              the leaderboard updates live.
            </p>
            <Button asChild className="mt-2">
              <Link href="/organizer/admin/tournaments/new">
                <Plus /> New tournament
              </Link>
            </Button>
          </CardContent>
        </Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2">
          {q.data.tournaments.map((t) => (
            <Link
              key={t.id}
              href={`/organizer/admin/tournaments/${t.id}`}
              className="group rounded-xl focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-none"
            >
              <Card className="h-full gap-3 py-5 transition-colors group-hover:border-primary/40 group-hover:bg-accent/30">
                <CardContent className="space-y-3 px-5">
                  <div className="flex items-start justify-between gap-3">
                    <h2 className="min-w-0 text-base font-semibold leading-snug">
                      {t.name}
                    </h2>
                    <PhaseBadge phase={t.phase} />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5 font-mono text-foreground">
                      {(!t.isPublic || t.unpublished) && (
                        <Lock
                          className="size-3.5"
                          aria-label={t.unpublished ? 'Off the public list' : 'Private'}
                        />
                      )}
                      {t.code}
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="size-3.5" aria-hidden />
                      {t.participants} / {t.maxParticipants}
                    </span>
                    <span>{rupees(t.capital)} each</span>
                  </div>
                  <p className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                    <CalendarClock className="size-3.5" aria-hidden />
                    {istDateTime(t.startsAt)} → {istDateTime(t.endsAt)} IST
                  </p>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}
