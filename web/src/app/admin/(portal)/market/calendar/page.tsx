import type { Metadata } from 'next';
import { NoAccess } from '@/components/portal/common';
import { can } from '@/portal/access';
import { requireMe } from '@/portal/server';
import { CalendarView } from './CalendarView';

export const metadata: Metadata = { title: 'Market calendar' };

export default async function MarketCalendarPage() {
  const me = await requireMe();
  if (!can(me, 'market.configure')) {
    return <NoAccess permission="market.configure" />;
  }
  return <CalendarView />;
}
