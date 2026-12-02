'use client';

import { toast } from 'sonner';
import { api } from './api';
import type { EmailDeliveryStatus, EmailStatus } from './types';

/** Pauses between looks at a queued email: about two and a half minutes. */
const PAUSES_MS = [
  1500, 2000, 3000, 3000, 5000, 5000, 10_000, 15_000, 15_000, 30_000, 30_000,
  30_000,
];

export interface FollowEmailOptions {
  /** What was sent, e.g. "Invitation to asha@example.com". */
  what: string;
  /** When the outcome is known (refresh the lists that show it). */
  onSettled?: () => void;
  /** Sends it again (re-runs the action: a fresh code or link). */
  resend?: () => void;
}

/** What the toast needs to know about an email. */
type Seen = Pick<EmailDeliveryStatus, 'status'> &
  Partial<Omit<EmailDeliveryStatus, 'status'>>;

/**
 * Follows an email the portal just asked for, in one toast: "Email queued"
 * at once, then "Delivered", or "Couldn't deliver" with Resend. The mail
 * queue retries on its own (bulk email for about two hours); after a couple
 * of minutes the toast says so and stops watching, and a failure for good
 * still reaches the sender as an alert at the top of the portal.
 */
export function followEmail(
  delivery:
    | { deliveryId: string | null; status: EmailStatus }
    | null
    | undefined,
  opts: FollowEmailOptions,
): void {
  const deliveryId = delivery?.deliveryId;
  if (!delivery || !deliveryId) {
    // Not tracked (a development setup without SMTP logs the email instead).
    toast.success(`${opts.what}: email sent.`);
    return;
  }
  const id = `email-${deliveryId}`;
  /** Updates the toast; true once the outcome is known. */
  const show = (s: Seen): boolean => {
    if (s.status === 'sent') {
      toast.success(`${opts.what}: email delivered.`, {
        id,
        description: undefined,
      });
      return true;
    }
    if (s.status === 'failed' || s.status === 'dropped') {
      const href = s.source?.href;
      toast.error(`${opts.what}: couldn’t deliver the email.`, {
        id,
        description: s.lastError ?? undefined,
        duration: Infinity,
        action: opts.resend
          ? { label: 'Resend', onClick: () => opts.resend?.() }
          : href
            ? { label: 'Open', onClick: () => window.location.assign(href) }
            : undefined,
      });
      return true;
    }
    toast.loading(`${opts.what}: email queued.`, {
      id,
      description:
        s.attempts && s.maxAttempts
          ? `It didn’t go through (try ${s.attempts} of ${s.maxAttempts}); retrying by itself.`
          : 'We’ll tell you here when it’s delivered.',
    });
    return false;
  };
  if (show({ status: delivery.status })) {
    opts.onSettled?.();
    return;
  }
  let step = 0;
  const look = async () => {
    let seen: Seen | null = null;
    try {
      seen = await api<EmailDeliveryStatus>(
        `staff/mail/deliveries/${deliveryId}`,
      );
    } catch {
      // A missed look is fine: try again after the next pause.
    }
    if (seen && show(seen)) {
      opts.onSettled?.();
      return;
    }
    if (step >= PAUSES_MS.length) {
      toast.info(`${opts.what}: still being delivered.`, {
        id,
        description:
          'The queue keeps retrying in the background. If it fails for good, you’ll see an alert at the top of the portal.',
      });
      opts.onSettled?.();
      return;
    }
    setTimeout(() => void look(), PAUSES_MS[step++]);
  };
  setTimeout(() => void look(), PAUSES_MS[step++]);
}

/** "Email queued", "Email delivered", "Couldn't deliver": a short label. */
export function emailStatusLabel(status: EmailStatus, attempts = 0): string {
  switch (status) {
    case 'sent':
      return 'Email delivered';
    case 'failed':
      return 'Couldn’t deliver the email';
    case 'dropped':
      return 'Email not sent (expired)';
    default:
      return attempts > 0
        ? `Email retrying (try ${attempts})`
        : 'Email queued';
  }
}
