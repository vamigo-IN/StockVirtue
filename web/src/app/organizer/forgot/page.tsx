import type { Metadata } from 'next';
import { OrganizerAuthScreen } from '@/components/organizer/OrganizerAuthScreen';
import { ForgotForm } from './ForgotForm';

export const metadata: Metadata = { title: 'Choose a password' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function OrganizerForgotPage({
  searchParams,
}: {
  searchParams: Search;
}) {
  const sp = await searchParams;
  const email = typeof sp.email === 'string' ? sp.email : undefined;
  return (
    <OrganizerAuthScreen>
      <ForgotForm email={email} />
    </OrganizerAuthScreen>
  );
}
