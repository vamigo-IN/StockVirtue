import type { Metadata } from 'next';
import { OrganizerAuthScreen } from '@/components/organizer/OrganizerAuthScreen';
import { SetPasswordForm } from './SetPasswordForm';

// The one-time token is in this page's address: never send it on as a referrer.
export const metadata: Metadata = {
  title: 'Choose your password',
  referrer: 'no-referrer',
};

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function OrganizerSetPasswordPage({
  searchParams,
}: {
  searchParams: Search;
}) {
  const sp = await searchParams;
  const token = typeof sp.token === 'string' ? sp.token : '';
  return (
    <OrganizerAuthScreen>
      <SetPasswordForm token={token} />
    </OrganizerAuthScreen>
  );
}
