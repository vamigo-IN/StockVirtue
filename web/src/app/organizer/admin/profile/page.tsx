import type { Metadata } from 'next';
import { OrganizerPage } from '@/components/organizer/OrganizerPage';

export const metadata: Metadata = { title: 'Your page' };

export default function OrganizerProfilePage() {
  return <OrganizerPage />;
}
