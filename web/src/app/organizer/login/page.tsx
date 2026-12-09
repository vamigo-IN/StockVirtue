import type { Metadata } from 'next';
import { OrganizerAuthScreen } from '@/components/organizer/OrganizerAuthScreen';
import { safeNext } from '@/organizer/session';
import { LoginForm } from './LoginForm';

export const metadata: Metadata = { title: 'Sign in' };

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function OrganizerLoginPage({
  searchParams,
}: {
  searchParams: Search;
}) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
  return (
    <OrganizerAuthScreen>
      <LoginForm
        next={safeNext(one('next'))}
        reason={one('reason')}
        signedOut={one('signedOut') === '1'}
        passwordSet={one('password') === 'set'}
        email={one('email')}
      />
    </OrganizerAuthScreen>
  );
}
