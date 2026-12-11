'use client';

import {
  AlertCircle,
  ArrowRight,
  CheckCircle2,
  Info,
  Loader2,
} from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import {
  AuthPanel,
  PasswordInput,
  authAlert,
  authButton,
  authField,
} from '@/components/organizer/auth-ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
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

  const forgotHref = `/organizer/forgot${email.trim() ? `?email=${encodeURIComponent(email.trim())}` : ''}`;

  return (
    <AuthPanel
      step={1}
      title="Welcome back"
      description="Sign in with the email you applied with and your password. Then we email you a one-time code."
    >
      <form onSubmit={submit} className="space-y-5" noValidate>
        {notice && !error && (
          <Alert
            variant={notice.tone === 'error' ? 'destructive' : 'default'}
            className={authAlert}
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
          <Alert variant="destructive" role="alert" className={authAlert}>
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
            placeholder="The email you applied with"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            autoFocus={!presetEmail}
            required
            className={authField}
          />
        </div>
        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-3">
            <Label htmlFor="password">Password</Label>
            <Link
              href={forgotHref}
              className="text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            >
              Forgot password?
            </Link>
          </div>
          <PasswordInput
            id="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            autoFocus={!!presetEmail}
            required
          />
        </div>
        <Button type="submit" className={authButton} disabled={busy}>
          {busy ? (
            <>
              <Loader2 className="animate-spin" /> Checking…
            </>
          ) : (
            <>
              Continue <ArrowRight />
            </>
          )}
        </Button>
        <p className="text-center text-sm text-muted-foreground">
          Approved, but never chose a password?{' '}
          <Link
            href={forgotHref}
            className="font-medium text-foreground underline-offset-4 hover:underline"
          >
            Get a link
          </Link>
        </p>
      </form>
    </AuthPanel>
  );
}
