import type { Metadata } from 'next';
import { NoAccess } from '@/components/portal/common';
import { can } from '@/portal/access';
import { requireMe } from '@/portal/server';
import { SocialView } from './SocialView';

export const metadata: Metadata = { title: 'Social media' };

export default async function SocialPage() {
  const me = await requireMe();
  if (!can(me, 'social.share') && !can(me, 'social.manage')) {
    return <NoAccess permission="social.share" />;
  }
  return <SocialView />;
}
