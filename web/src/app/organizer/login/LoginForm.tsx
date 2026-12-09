'use client';

import { AlertCircle, CheckCircle2, Info, Loader2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { z } from 'zod';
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
import { isSessionEnd, SESSION_END_MESSAGES } from '@/organizer/session';
import type { OrganizerMe } from '@/organizer/types';
import { saveChallenge } from './challenge';

const schema = z.object({
  email: z.email('Enter the email address you applied with.'),
  password: z.string().min(1, 'Enter your password.'),
});

export function LoginForm({
  next,
  reason,
  signedOut,
  passwordSet,
  email: presetEmail,
}: {
  next: string;
  reason?: string;
  signedOut: boolean;
  /** Arrived from choosing a password with the emailed link. */
  passwordSet: boolean;
  email?: string;
}) {
  const router = useRouter();
  const [email, setEmail] = useState(presetEmail ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Already signed in? Go straight to the dashboard.
  useEffect(() => {
    if (signedOut) return;
    let cancelled = false;
    orgApi<OrganizerMe>('organizer/auth/me', { signInFlow: true })
      .then(() => {
        if (!cancelled) window.location.replace(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [next, signedOut]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = schema.safeParse({ email: email.trim(), password });
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setBusy(true);
    try {
      const res = await orgApi<{
        challengeId: string;
        expiresAt: string;
        sentTo: string;
      }>('organizer/auth/login', {
        method: 'POST',
        body: parsed.data,
        signInFlow: true,
      });
      saveChallenge({ ...res, next });
      router.push('/organizer/login/verify');
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  }

  const notice = passwordSet
    ? {
        tone: 'ok' as const,
        text: 'Your password is set. Sign in with it now.',
      }
    : signedOut
      ? { tone: 'ok' as const, text: "You've signed out." }
      : isSessionEnd(reason) && reason !== 'organizer_session_required'
        ? {
            tone:
              reason === 'organizer_suspended'
                ? ('error' as const)
                : ('info' as const),
            text: SESSION_END_MESSAGES[reason],
          }
        : null;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Sign in</CardTitle>
        <CardDescription>
          Use the email you applied with and your password. We&apos;ll then
          email you a one-time code.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={submit} className="space-y-4" noValidate>
          {notice && !error && (
            <Alert
              variant={notice.tone === 'error' ? 'destructive' : 'default'}
            >
              {notice.tone === 'ok' ? (
                <CheckCircle2 />
              ) : notice.tone === 'info' ? (
                <Info />
              ) : (
                <AlertCircle />
              )}
              <AlertDescription>{notice.text}</AlertDescription>
            </Alert>
          )}
          {error && (
            <Alert variant="destructive" role="alert">
              <AlertCircle />
              <AlertDescription>{error}</AlertDescription>
            </Alert>
          )}
          <div className="space-y-2">
            <Label htmlFor="email">Email</Label>
            <Input
              id="email"
              type="email"
              autoComplete="username"
              inputMode="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoFocus={!presetEmail}
              required
            />
          </div>
          <div className="space-y-2">
            <Label htmlFor="password">Password</Label>
            <Input
              id="password"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoFocus={!!presetEmail}
              required
            />
          </div>
          <Button type="submit" className="w-full" disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {busy ? 'Checking…' : 'Continue'}
          </Button>
          <p className="text-center text-sm">
            <Link
              href={`/organizer/forgot${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ''}`}
              className="text-muted-foreground underline-offset-4 hover:underline"
            >
              Forgot your password, or never chose one?
            </Link>
          </p>
        </form>
      </CardContent>
    </Card>
  );
}
