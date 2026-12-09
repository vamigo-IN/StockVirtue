'use client';

import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { useOrganizer } from './OrganizerShell';
import { TournamentForm } from './TournamentForm';
import { TOURNAMENTS_KEY } from './TournamentsDashboard';

export function NewTournament() {
  const me = useOrganizer();
  const router = useRouter();
  const queryClient = useQueryClient();
  return (
    <div className="mx-auto max-w-3xl">
      <Link
        href="/organizer/admin"
        className="mb-4 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Tournaments
      </Link>
      <h1 className="text-2xl font-semibold">New tournament</h1>
      <p className="mt-1 mb-6 text-sm text-muted-foreground">
        You can change most of this until it starts.
      </p>
      <TournamentForm
        saved={null}
        phase="upcoming"
        maxParticipantsLimit={me.maxParticipants}
        onSaved={(detail) => {
          void queryClient.invalidateQueries({ queryKey: TOURNAMENTS_KEY });
          toast.success(`Created. Its join code is ${detail.tournament.code}.`);
          router.push(`/organizer/admin/tournaments/${detail.tournament.id}`);
        }}
      />
    </div>
  );
}
