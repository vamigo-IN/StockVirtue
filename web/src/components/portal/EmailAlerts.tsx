'use client';

import { useQueryClient } from '@tanstack/react-query';
import { MailWarning, X } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api, errorMessage } from '@/portal/api';
import { timeAgo } from '@/portal/format';
import { qk, useEmailAlerts } from '@/portal/queries';

/** Alerts this browser has already shown as a toast (a convenience only). */
const TOASTED_KEY = 'sv-portal:email-alerts-toasted';

function readToasted(): Set<string> {
  try {
    const raw = window.localStorage.getItem(TOASTED_KEY);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch {
    return new Set();
  }
}

function writeToasted(ids: Set<string>): void {
  try {
    window.localStorage.setItem(
      TOASTED_KEY,
      JSON.stringify([...ids].slice(-100)),
    );
  } catch {
    // Private mode or blocked storage: the toast may simply show again.
  }
}

/**
 * Emails you asked for (an invitation, a privacy answer) that couldn't be
 * delivered after every retry. Each shows once as a toast with Resend, and
 * stays in this header button, with where to send it again, until you
 * dismiss it. Nothing shows while all your emails are fine.
 */
export function EmailAlerts() {
  const alerts = useEmailAlerts();
  const qc = useQueryClient();
  const router = useRouter();
  const items = alerts.data?.items;

  useEffect(() => {
    if (!items?.length) return;
    const toasted = readToasted();
    let changed = false;
    for (const a of items) {
      if (toasted.has(a.deliveryId)) continue;
      toasted.add(a.deliveryId);
      changed = true;
      const href = a.source?.href;
      toast.error(`${a.label} to ${a.recipient} couldn’t be delivered.`, {
        id: `email-alert-${a.deliveryId}`,
        description: a.lastError ?? undefined,
        duration: 15_000,
        action: href
          ? { label: 'Resend', onClick: () => router.push(href) }
          : undefined,
      });
    }
    if (changed) writeToasted(toasted);
  }, [items, router]);

  if (!items?.length) return null;

  async function dismiss(id: string) {
    try {
      await api(`staff/mail/alerts/${id}/dismiss`, { method: 'POST' });
      void qc.invalidateQueries({ queryKey: qk.emailAlerts });
    } catch (err) {
      toast.error(errorMessage(err));
    }
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="gap-1.5 text-destructive hover:text-destructive"
          aria-label={`${items.length} email${items.length === 1 ? '' : 's'} couldn’t be delivered`}
        >
          <MailWarning />
          <span className="tabular-nums">{items.length}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <DropdownMenuLabel>Emails that couldn’t be delivered</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <ul className="max-h-96 overflow-y-auto">
          {items.map((a) => (
            <li key={a.deliveryId} className="flex items-start gap-2 px-2 py-2">
              <div className="min-w-0 flex-1 text-sm">
                <p className="font-medium">{a.label}</p>
                <p className="truncate text-xs text-muted-foreground">
                  To {a.recipient} · {timeAgo(a.failedAt)}
                </p>
                {a.lastError && (
                  <p className="mt-0.5 line-clamp-2 text-xs text-destructive">
                    {a.lastError}
                  </p>
                )}
                {a.source &&
                  (a.source.href ? (
                    <Link
                      href={a.source.href}
                      className="mt-1 inline-block text-xs font-medium text-primary hover:underline"
                    >
                      {a.source.label}
                    </Link>
                  ) : (
                    <p className="mt-1 text-xs text-muted-foreground">
                      {a.source.label}
                    </p>
                  ))}
              </div>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="Dismiss"
                onClick={() => void dismiss(a.deliveryId)}
              >
                <X />
              </Button>
            </li>
          ))}
        </ul>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
