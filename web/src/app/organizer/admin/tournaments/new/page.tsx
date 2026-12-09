import type { Metadata } from 'next';
import { NewTournament } from '@/components/organizer/NewTournament';

export const metadata: Metadata = { title: 'New tournament' };

export default function NewTournamentPage() {
  return <NewTournament />;
}
