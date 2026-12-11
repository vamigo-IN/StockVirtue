'use client';

import { AlertCircle, ArrowLeft, KeyRound, Loader2, MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
import { z } from 'zod';
import {
  AuthPanel,
  authAlert,
  authButton,
  authField,
} from '@/components/organizer/auth-ui';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { errorMessage, orgApi } from '@/organizer/api';

const schema = z.email('Enter the email address you applied with.');

/**
 * "Forgot password" (and "the approval link expired"): emails a link to
 * choose a password. The answer is the same whether or not the email is an
 * approved organizer's.
 */
export function ForgotForm({ email: presetEmail }: { email?: string }) {
  const [email, setEmail] = useState(presetEmail ?? '');
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const parsed = schema.safeParse(email.trim());
    if (!parsed.success) {
      setError(parsed.error.issues[0].message);
      return;
    }
    setBusy(true);
    try {
      const res = await orgApi<{ message: string }>(
        'organizer/auth/password/forgot',
        { method: 'POST', body: { email: parsed.data }, signInFlow: true },
      );
      setSent(res.message);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <Link
        href="/organizer/login"
        className="mb-8 inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden /> Back to sign in
      </Link>
      {sent ? (
        <AuthPanel icon={MailCheck} title="Check your inbox" description={sent}>
          <p className="text-sm text-muted-foreground">
            Nothing yet? Look in spam, or{' '}
            <Button
              type="button"
              variant="link"
              className="h-auto p-0 font-medium text-foreground"
              onClick={() => setSent(null)}
            >
              send it again
            </Button>
            .
          </p>
        </AuthPanel>
      ) : (
        <AuthPanel
          icon={KeyRound}
          title="Choose a password"
          description="Forgot your password, or the link in your approval email expired? We'll email you a new link."
        >
          <form onSubmit={submit} className="space-y-5" noValidate>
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
                autoFocus
                required
                className={authField}
              />
            </div>
            <Button type="submit" className={authButton} disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? 'Sending…' : 'Email me a link'}
            </Button>
          </form>
        </AuthPanel>
      )}
    </div>
  );
}
