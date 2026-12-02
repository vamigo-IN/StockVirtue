import type { Metadata } from 'next';
import { NoAccess } from '@/components/portal/common';
import { can } from '@/portal/access';
import { requireMe } from '@/portal/server';
import { AdsView } from './AdsView';

export const metadata: Metadata = { title: 'Ads' };

export default async function AdsPage() {
  const me = await requireMe();
  if (!can(me, 'ads.manage')) return <NoAccess permission="ads.manage" />;
  return <AdsView />;
}
