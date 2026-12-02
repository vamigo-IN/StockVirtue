import type { Metadata } from 'next';
import { NoAccess } from '@/components/portal/common';
import { can } from '@/portal/access';
import { requireMe } from '@/portal/server';
import { EmailDeliveryView } from './EmailDeliveryView';

export const metadata: Metadata = { title: 'Email delivery' };

export default async function EmailDeliveryPage() {
  const me = await requireMe();
  if (!can(me, 'mail.view')) return <NoAccess permission="mail.view" />;
  return <EmailDeliveryView />;
}
