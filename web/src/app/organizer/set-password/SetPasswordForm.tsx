'use client';

import {
  AlertCircle,
  CheckCircle2,
  Circle,
  KeyRound,
  Link2Off,
  Loader2,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import {
  AuthPanel,
  PasswordInput,
  authAlert,
  authButton,
} from '@/components/organizer/auth-ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { errorMessage, orgApi } from '@/organizer/api';

interface LinkInfo {
  email: string;
  orgName: string;
  purpose: 'setup' | 'reset';
}

const MIN_LENGTH = 10;

/**
 * Choosing a password with the one-time link from the approval email (or a
 * reset). The link is checked first, so a dead one says so before anyone
 * types a password.
 */
export function SetPasswordForm({ token }: { token: string }) {
  const [info, setInfo] = useState<LinkInfo | null>(null);
  const [linkError, setLinkError] = useState<string | null>(
    token ? null : 'This link is incomplete. Open it from the email again.',
  );
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    orgApi<LinkInfo>('organizer/auth/password/check', {
      method: 'POST',
      body: { token },
      signInFlow: true,
    })
      .then((res) => {
        if (!cancelled) setInfo(res);
      })
      .catch((err: unknown) => {
        if (!cancelled) setLinkError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, [token]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < MIN_LENGTH) {
      setError(`Use at least ${MIN_LENGTH} characters for your password.`);
      return;
    }
    if (password !== confirm) {
      setError("The two passwords don't match.");
      return;
    }
    setBusy(true);
    try {
      const res = await orgApi<{ email: string }>(
        'organizer/auth/password/set',
        { method: 'POST', body: { token, password }, signInFlow: true },
      );
      // Off this page (and its token) at once.
      window.location.replace(
        `/organizer/login?${new URLSearchParams({ password: 'set', email: res.email }).toString()}`,
      );
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  if (linkError) {
    return (
      <AuthPanel
        icon={Link2Off}
        title="This link doesn't work"
        description={linkError}
      >
        <div className="space-y-2.5">
          <Button asChild className={authButton}>
            <Link href="/organizer/forgot">Email me a new link</Link>
          </Button>
          <Button asChild variant="outline" className="h-11 w-full rounded-xl">
            <Link href="/organizer/login">Sign in</Link>
          </Button>
        </div>
      </AuthPanel>
    );
  }

  if (!info) {
    return (
      <p className="flex items-center justify-center gap-2 py-16 text-sm text-muted-foreground">
        <Loader2 className="size-4 animate-spin" /> Checking your link…
      </p>
    );
  }

  const longEnough = password.length >= MIN_LENGTH;
  const matches = confirm.length > 0 && password === confirm;

  return (
    <AuthPanel
      icon={KeyRound}
      title={
        info.purpose === 'setup' ? 'Choose your password' : 'Choose a new password'
      }
      description={
        <>
          For <span className="font-medium text-foreground">{info.orgName}</span>{' '}
          ({info.email}). Each time you sign in we&apos;ll also email you a
          one-time code.
        </>
      }
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        {error && (
          <Alert variant="destructive" role="alert" className={authAlert}>
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {/* For password managers: which account this password is for. */}
        <input
          type="email"
          name="username"
          autoComplete="username"
          value={info.email}
          readOnly
          hidden
        />
        <div className="space-y-2">
          <Label htmlFor="password">New password</Label>
          <PasswordInput
            id="password"
            autoComplete="new-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            minLength={MIN_LENGTH}
            maxLength={128}
            autoFocus
            required
            aria-describedby="password-help"
          />
          <p id="password-help" className="text-xs text-muted-foreground">
            A short sentence is easy to remember and hard to guess.
          </p>
        </div>
        <div className="space-y-2">
          <Label htmlFor="confirm">Type it again</Label>
          <PasswordInput
            id="confirm"
            autoComplete="new-password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            maxLength={128}
            required
          />
        </div>
        <ul className="space-y-1.5 text-xs" aria-live="polite">
          <Rule ok={longEnough}>At least {MIN_LENGTH} characters</Rule>
          <Rule ok={matches}>Both passwords match</Rule>
        </ul>
        <Button type="submit" className={authButton} disabled={busy}>
          {busy && <Loader2 className="animate-spin" />}
          {busy ? 'Saving…' : 'Save password'}
        </Button>
      </form>
    </AuthPanel>
  );
}

/** One of the password's rules, ticked once it holds. */
function Rule({ ok, children }: { ok: boolean; children: React.ReactNode }) {
  const Icon = ok ? CheckCircle2 : Circle;
  return (
    <li
      className={cn(
        'flex items-center gap-2 transition-colors',
        ok ? 'text-success' : 'text-muted-foreground',
      )}
    >
      <Icon className="size-3.5" aria-hidden />
      {children}
      <span className="sr-only">{ok ? '(done)' : '(not yet)'}</span>
    </li>
  );
}
