import { OrganizerShell } from '@/components/organizer/OrganizerShell';
import { requireOrganizer } from '@/organizer/server';

export const dynamic = 'force-dynamic';

/** Every dashboard page needs a live organizer session (checked with the API). */
export default async function OrganizerAdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const me = await requireOrganizer();
  return <OrganizerShell me={me}>{children}</OrganizerShell>;
}
