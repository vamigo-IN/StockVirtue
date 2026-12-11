import type { Metadata } from 'next';
import { AuthScreen } from '@/components/portal/AuthScreen';
import { ConnectReturn } from './ConnectReturn';

export const metadata: Metadata = {
  title: 'Connect an account',
  // The address carries the network's one-time code.
  referrer: 'no-referrer',
};

type Search = Promise<Record<string, string | string[] | undefined>>;

/**
 * Where X, Facebook, LinkedIn and Threads send the browser back after
 * signing in (the callback address registered with each developer app).
 * Outside the portal's layout on purpose: the browser arrives from the
 * network's site, so the SameSite=Strict session cookie isn't sent with
 * this page. The page then hands the code to the API itself, a same-site
 * call that carries the session.
 */
export default async function ConnectPage({
  params,
  searchParams,
}: {
  params: Promise<{ network: string }>;
  searchParams: Search;
}) {
  const { network } = await params;
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? sp[k] : undefined);
  return (
    <AuthScreen>
      <ConnectReturn
        network={network}
        code={one('code')}
        state={one('state')}
        error={one('error')}
        errorDescription={one('error_description') ?? one('error_message')}
      />
    </AuthScreen>
  );
}
