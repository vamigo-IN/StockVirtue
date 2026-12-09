import type { Metadata, Viewport } from 'next';
import '../admin/portal.css';
import { PortalProviders } from '@/components/portal/PortalProviders';

export const metadata: Metadata = {
  title: {
    default: 'Organizer portal',
    template: '%s · StockVirtue Organizer',
  },
  robots: { index: false, follow: false, nocache: true },
};

export const viewport: Viewport = { colorScheme: 'light dark' };

/**
 * The organizer portal (stockvirtue.com/organizer/login, /set-password and
 * /organizer/admin): colleges, clubs and companies that host trading
 * tournaments. It shares the newsroom portal's stylesheet and component
 * kit, but not its session: organizers sign in with their own accounts.
 * The marketing site's scripts, ads and code injection never load here.
 * The public pages (/organizer and /organizer/apply) are in (public).
 */
export default function OrganizerLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <PortalProviders>{children}</PortalProviders>;
}
