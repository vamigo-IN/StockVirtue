import type { Metadata } from 'next';
import { NoAccess } from '@/components/portal/common';
import { can } from '@/portal/access';
import { requireMe } from '@/portal/server';
import { LiveBlogsView } from './LiveBlogsView';

export const metadata: Metadata = { title: 'Live blogs' };

export default async function LiveBlogsPage() {
  const me = await requireMe();
  if (!can(me, 'live.update') && !can(me, 'live.manage')) {
    return <NoAccess permission="live.update" />;
  }
  return <LiveBlogsView />;
}
