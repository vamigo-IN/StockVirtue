'use client';

import { AlertCircle, KeyRound, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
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
      <Card>
        <CardHeader>
          <CardTitle className="text-xl">This link doesn&apos;t work</CardTitle>
          <CardDescription>{linkError}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-2">
          <Button asChild className="w-full">
            <Link href="/organizer/forgot">Email me a new link</Link>
          </Button>
          <Button asChild variant="outline" className="w-full">
            <Link href="/organizer/login">Sign in</Link>
          </Button>
        </CardContent>
      </Card>
    );
  }

  if (!info) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground">
          <Loader2 className="size-4 animate-spin" /> Checking your link…
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader>
        <span className="mb-1 grid size-10 place-items-center rounded-full bg-primary/10">
          <KeyRound className="size-5 text-primary" aria-hidden />
        </span>
        <CardTitle className="text-xl">
          {info.purpose === 'setup' ? 'Choose your password' : 'Choose a new password'}
        </CardTitle>
        <CardDescription>
          For <span className="font-medium text-foreground">{info.orgName}</span>{' '}
          ({info.email}). Each time you sign in we&apos;ll also email you a
          one-time code.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4" noValidate>
          {error && (
            <Alert variant="destructive" role="alert">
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
            <Input
              id="password"
              type="password"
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
              At least {MIN_LENGTH} characters. A short sentence is easy to
              remember and hard to guess.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="confirm">Type it again</Label>
            <Input
              id="confirm"
              type="password"
              autoComplete="new-password"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              maxLength={128}
              required
            />
          </div>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {busy ? 'Saving…' : 'Save password'}
          </Button>
        </form>
      </CardContent>
    </Card>
  );
}
