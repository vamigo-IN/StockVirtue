'use client';

import { AlertCircle, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { accountHandle, NetworkMark } from '@/components/portal/social';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Checkbox } from '@/components/ui/checkbox';
import { api, ApiError, errorMessage } from '@/portal/api';
import type {
  SocialAccount,
  SocialConnectChoice,
  SocialConnectResult,
} from '@/portal/types';

const SLUGS = ['x', 'facebook', 'linkedin', 'threads'];
const NAMES: Record<string, string> = {
  x: 'X',
  facebook: 'Facebook',
  linkedin: 'LinkedIn',
  threads: 'Threads',
};
/// With this many choices or fewer, all of them start ticked.
const PICK_ALL_UP_TO = 4;

type State =
  | { step: 'working' }
  | { step: 'choose'; grant: string; choices: SocialConnectChoice[] }
  | { step: 'failed'; message: string; signIn: boolean };

function connected(accounts: SocialAccount[]): string {
  const names = accounts.map((a) => `${a.name} (${a.networkLabel})`);
  return `Connected ${names.join(', ')}. New stories are posted there.`;
}

export function ConnectReturn({
  network,
  code,
  state,
  error,
  errorDescription,
}: {
  network: string;
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}) {
  const router = useRouter();
  const [s, setS] = useState<State>({ step: 'working' });
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const started = useRef(false);
  const name = NAMES[network] ?? 'the network';

  useEffect(() => {
    // Once only: the code works once, and the first run wipes it.
    if (started.current) return;
    started.current = true;
    window.history.replaceState(null, '', window.location.pathname);
    if (!SLUGS.includes(network) || !state) {
      setS({
        step: 'failed',
        message:
          'This page opens after signing in to a network from Social media. Start again there.',
        signIn: false,
      });
      return;
    }
    api<SocialConnectResult>(`staff/social/connect/${network}/callback`, {
      method: 'POST',
      body: { code, state, error, errorDescription },
      signInFlow: true,
    })
      .then((r) => {
        if (r.kind === 'connected') {
          toast.success(connected(r.accounts));
          router.replace('/admin/social');
          return;
        }
        const usable = r.choices.filter((c) => !c.blocked);
        setPicked(
          new Set(
            usable.length <= PICK_ALL_UP_TO ? usable.map((c) => c.key) : [],
          ),
        );
        setS({ step: 'choose', grant: r.grant, choices: r.choices });
      })
      .catch((err) =>
        setS({
          step: 'failed',
          message: errorMessage(err),
          signIn: err instanceof ApiError && err.status === 401,
        }),
      );
  }, [network, code, state, error, errorDescription, router]);

  async function finish(grant: string) {
    setBusy(true);
    try {
      const r = await api<{ accounts: SocialAccount[] }>(
        'staff/social/connect-finish',
        { method: 'POST', body: { grant, picks: [...picked] } },
      );
      toast.success(connected(r.accounts));
      router.replace('/admin/social');
    } catch (err) {
      setBusy(false);
      // An expired pick can't be retried: start again.
      if (err instanceof ApiError && err.status === 400) {
        setS({ step: 'failed', message: errorMessage(err), signIn: false });
      } else {
        toast.error(errorMessage(err));
      }
    }
  }

  if (s.step === 'working') {
    return (
      <Card>
        <CardContent className="flex items-center gap-3 py-2 text-sm">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          <span role="status">Connecting your {name} account…</span>
        </CardContent>
      </Card>
    );
  }

  if (s.step === 'failed') {
    return (
      <Card>
        <CardHeader>
          <CardTitle>Nothing was connected</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Alert variant="destructive">
            <AlertCircle />
            <AlertDescription>{s.message}</AlertDescription>
          </Alert>
          <Button asChild className="w-full">
            {s.signIn ? (
              <Link href="/admin/login?next=%2Fadmin%2Fsocial">
                Sign in to the newsroom
              </Link>
            ) : (
              <Link href="/admin/social">Back to Social media</Link>
            )}
          </Button>
        </CardContent>
      </Card>
    );
  }

  const toggle = (key: string, on: boolean) =>
    setPicked((p) => {
      const next = new Set(p);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  return (
    <Card>
      <CardHeader>
        <CardTitle>Choose what to connect</CardTitle>
        <CardDescription>
          New stories are posted to the accounts you tick.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <ul className="divide-y rounded-lg border">
          {s.choices.map((c) => {
            const handle = accountHandle(c);
            return (
              <li key={c.key}>
                <label
                  className={`flex items-start gap-3 p-3 ${c.blocked ? 'opacity-70' : 'cursor-pointer'}`}
                >
                  <Checkbox
                    className="mt-1.5"
                    checked={picked.has(c.key)}
                    disabled={!!c.blocked || busy}
                    onCheckedChange={(v) => toggle(c.key, v === true)}
                  />
                  <NetworkMark network={c.network} className="size-7" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">
                      {c.name}
                    </span>
                    <span className="block text-xs text-muted-foreground">
                      {c.networkLabel}
                      {handle && handle !== c.name ? ` · ${handle}` : ''}
                    </span>
                    {c.blocked && (
                      <span className="mt-0.5 block text-xs text-destructive">
                        {c.blocked}
                      </span>
                    )}
                  </span>
                  {c.connected && (
                    <Badge variant="outline" className="shrink-0">
                      Connected
                    </Badge>
                  )}
                </label>
              </li>
            );
          })}
        </ul>
        <div className="flex flex-col gap-2">
          <Button
            onClick={() => void finish(s.grant)}
            disabled={busy || picked.size === 0}
          >
            {busy && <Loader2 className="animate-spin" />}
            Connect {picked.size > 0 ? picked.size : ''}{' '}
            {picked.size === 1 ? 'account' : 'accounts'}
          </Button>
          <Button variant="ghost" asChild disabled={busy}>
            <Link href="/admin/social">Cancel</Link>
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
