import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { TournamentManager } from '@/components/organizer/TournamentManager';

export const metadata: Metadata = { title: 'Tournament' };

export default async function OrganizerTournamentPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  return <TournamentManager id={id} />;
}
