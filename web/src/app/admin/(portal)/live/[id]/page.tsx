import type { Metadata } from 'next';
import { NoAccess } from '@/components/portal/common';
import { can } from '@/portal/access';
import { requireMe } from '@/portal/server';
import { LiveDesk } from './LiveDesk';

export const metadata: Metadata = { title: 'Live blog' };

export default async function LiveDeskPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const me = await requireMe();
  if (!can(me, 'live.update') && !can(me, 'live.manage')) {
    return <NoAccess permission="live.update" />;
  }
  const { id } = await params;
  return <LiveDesk id={id} />;
}
