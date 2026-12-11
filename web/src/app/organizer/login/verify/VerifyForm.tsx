'use client';

import { AlertCircle, ArrowRight, Clock, Loader2, MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import {
  AuthPanel,
  CodeInput,
  authAlert,
  authButton,
} from '@/components/organizer/auth-ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { cn } from '@/lib/utils';
import { ApiError, errorMessage, orgApi } from '@/organizer/api';
import {
  clearChallenge,
  loadChallenge,
  saveChallenge,
  type PendingChallenge,
} from '../challenge';

const RESEND_COOLDOWN_S = 30;

function useCountdown(until: string | undefined) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);
  if (!until) return 0;
  return Math.max(0, Math.round((new Date(until).getTime() - now) / 1000));
}

const mmss = (s: number) =>
  `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/** The second sign-in step: the code we emailed, every time. */
export function VerifyForm() {
  const router = useRouter();
  const [challenge, setChallenge] = useState<PendingChallenge | null>(null);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** The attempt is over (too many tries, expired): only a new sign-in helps. */
  const [dead, setDead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resentAt, setResentAt] = useState<number | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const submitted = useRef('');

  useEffect(() => {
    const c = loadChallenge();
    if (!c) router.replace('/organizer/login');
    else setChallenge(c);
  }, [router]);

  const left = useCountdown(challenge?.expiresAt);
  const cooldown = useCountdown(
    resentAt
      ? new Date(resentAt + RESEND_COOLDOWN_S * 1000).toISOString()
      : undefined,
  );

  async function verify(value: string) {
    if (!challenge || busy || value === submitted.current) return;
    submitted.current = value;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await orgApi('organizer/auth/verify', {
        method: 'POST',
        body: { challengeId: challenge.challengeId, code: value },
        signInFlow: true,
      });
      clearChallenge();
      window.location.assign(challenge.next);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      setDead(
        err instanceof ApiError &&
          /sign in again|no longer valid|expired|suspended/i.test(message),
      );
      setCode('');
      setBusy(false);
    }
  }

  async function resend() {
    if (!challenge) return;
    setError(null);
    setNotice(null);
    try {
      const res = await orgApi<{ expiresAt: string; sentTo: string }>(
        'organizer/auth/resend',
        {
          method: 'POST',
          body: { challengeId: challenge.challengeId },
          signInFlow: true,
        },
      );
      const updated = { ...challenge, ...res };
      saveChallenge(updated);
      setChallenge(updated);
      setResentAt(Date.now());
      submitted.current = '';
      setNotice(`We sent a new code to ${res.sentTo}.`);
    } catch (err) {
      const message = errorMessage(err);
      setError(message);
      setDead(/sign in again|no longer valid/i.test(message));
    }
  }

  function onChange(raw: string) {
    const digits = raw.replace(/\D/g, '').slice(0, 6);
    setCode(digits);
    if (digits.length === 6) void verify(digits);
  }

  if (!challenge) return null;
  const expired = left === 0;

  return (
    <AuthPanel
      step={2}
      icon={MailCheck}
      title="Check your email"
      description={
        <>
          <p>
            We sent a 6-digit code to{' '}
            <span className="font-medium break-all text-foreground">
              {challenge.sentTo}
            </span>
            .
          </p>
          <p
            className={cn(
              'mt-3 inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium tabular-nums',
              expired
                ? 'border-destructive/30 bg-destructive/5 text-destructive'
                : 'bg-card text-foreground',
            )}
          >
            <Clock className="size-3.5" aria-hidden />
            {expired ? 'The code has expired' : `Expires in ${mmss(left)}`}
          </p>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          submitted.current = '';
          void verify(code);
        }}
        className="space-y-5"
        noValidate
      >
        {error && (
          <Alert variant="destructive" role="alert" className={authAlert}>
            <AlertCircle />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        {notice && !error && (
          <Alert className={authAlert}>
            <MailCheck />
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {dead ? (
          <Button asChild className={authButton}>
            <Link href="/organizer/login" onClick={clearChallenge}>
              Sign in again <ArrowRight />
            </Link>
          </Button>
        ) : (
          <>
            <div className="space-y-2.5">
              <Label htmlFor="code">Sign-in code</Label>
              <CodeInput
                id="code"
                value={code}
                onChange={onChange}
                autoFocus
                disabled={busy || expired}
                describedBy="code-help"
              />
              <p id="code-help" className="text-xs text-muted-foreground">
                Can&apos;t find it? Check spam, or send a new code.
              </p>
            </div>
            <Button
              type="submit"
              className={authButton}
              disabled={busy || code.length !== 6 || expired}
            >
              {busy ? (
                <>
                  <Loader2 className="animate-spin" /> Signing in…
                </>
              ) : (
                <>
                  Sign in <ArrowRight />
                </>
              )}
            </Button>
            <div className="flex items-center justify-between gap-3 text-sm">
              <Button
                type="button"
                variant="link"
                className="h-auto px-0 font-medium text-foreground"
                onClick={() => void resend()}
                disabled={cooldown > 0}
              >
                {cooldown > 0
                  ? `Send a new code (${cooldown}s)`
                  : 'Send a new code'}
              </Button>
              <Link
                href="/organizer/login"
                onClick={clearChallenge}
                className="text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
              >
                Use another account
              </Link>
            </div>
          </>
        )}
      </form>
    </AuthPanel>
  );
}
