import type { Metadata } from 'next';
import { TournamentsDashboard } from '@/components/organizer/TournamentsDashboard';

export const metadata: Metadata = { title: 'Tournaments' };

export default function OrganizerDashboardPage() {
  return <TournamentsDashboard />;
}
