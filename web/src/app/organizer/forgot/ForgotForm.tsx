'use client';

import { AlertCircle, Loader2, MailCheck } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';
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
    <Card>
      <CardHeader>
        <CardTitle className="text-xl">Choose a password</CardTitle>
        <CardDescription>
          Forgot your password, or the link in your approval email expired?
          We&apos;ll email you a new link.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {sent ? (
          <div className="space-y-4">
            <Alert>
              <MailCheck />
              <AlertDescription>{sent}</AlertDescription>
            </Alert>
            <Button asChild variant="outline" className="w-full">
              <Link href="/organizer/login">Back to sign in</Link>
            </Button>
          </div>
        ) : (
          <form onSubmit={submit} className="space-y-4" noValidate>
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
                autoFocus
                required
              />
            </div>
            <Button type="submit" className="w-full" disabled={busy}>
              {busy && <Loader2 className="animate-spin" />}
              {busy ? 'Sending…' : 'Email me a link'}
            </Button>
            <p className="text-center text-sm">
              <Link
                href="/organizer/login"
                className="text-muted-foreground underline-offset-4 hover:underline"
              >
                Back to sign in
              </Link>
            </p>
          </form>
        )}
      </CardContent>
    </Card>
  );
}
