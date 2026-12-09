import type { Metadata } from 'next';
import { OrganizerLanding } from '@/components/site/organizer/OrganizerLanding';
import { pageMetadata } from '@/lib/metadata';

export async function generateMetadata(): Promise<Metadata> {
  return pageMetadata({
    title: 'Host a trading competition',
    description:
      'Host a stock-market trading competition for your college, club or company. Participants trade with virtual money in the StockVirtue app and are ranked by return.',
    path: '/organizer',
  });
}

/**
 * stockvirtue.com/organizer: hosting tournaments. The organizer portal
 * itself is /organizer/login and /organizer/admin (app/organizer).
 */
export default function OrganizerPage() {
  return <OrganizerLanding />;
}
