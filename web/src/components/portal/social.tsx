'use client';

import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import { api } from '@/portal/api';
import type {
  SocialAccountStatus,
  SocialConnectSlug,
  SocialNetwork,
  SocialPostStatus,
} from '@/portal/types';

/** A small lettered mark per network (brand logos aren't in the icon set). */
const MARKS: Record<SocialNetwork, { text: string; className: string }> = {
  FACEBOOK: { text: 'f', className: 'bg-[#1877f2] text-white' },
  INSTAGRAM: {
    text: 'IG',
    className:
      'bg-linear-to-br from-[#f58529] via-[#dd2a7b] to-[#8134af] text-white',
  },
  X: { text: 'X', className: 'bg-black text-white ring-1 ring-white/15' },
  LINKEDIN: { text: 'in', className: 'bg-[#0a66c2] text-white' },
  THREADS: { text: '@', className: 'bg-black text-white ring-1 ring-white/15' },
  TELEGRAM: { text: 'TG', className: 'bg-[#229ed9] text-white' },
};

export function NetworkMark({
  network,
  className,
}: {
  network: SocialNetwork;
  className?: string;
}) {
  const m = MARKS[network];
  return (
    <span
      aria-hidden
      className={cn(
        'grid size-8 shrink-0 place-items-center rounded-lg font-display text-xs font-bold select-none',
        m.className,
        className,
      )}
    >
      {m.text}
    </span>
  );
}

/** How an account is named: its @handle where it has one. */
export function accountHandle(a: {
  network: SocialNetwork;
  username: string | null;
}): string | null {
  if (!a.username) return null;
  return a.network === 'TELEGRAM' || a.network === 'FACEBOOK'
    ? a.username
    : `@${a.username}`;
}

/** The sign-in that connects (or reconnects) an account on this network. */
export const CONNECT_SLUG: Record<SocialNetwork, SocialConnectSlug | null> = {
  X: 'x',
  FACEBOOK: 'facebook',
  INSTAGRAM: 'facebook',
  LINKEDIN: 'linkedin',
  THREADS: 'threads',
  TELEGRAM: null,
};

/** Sends the browser to the network's sign-in; it comes back to /admin/connect/<slug>. */
export async function startConnect(slug: SocialConnectSlug): Promise<void> {
  const { url } = await api<{ url: string }>(`staff/social/connect/${slug}`, {
    method: 'POST',
  });
  window.location.assign(url);
}

export const POST_STATUS: Record<
  SocialPostStatus,
  { label: string; style: string }
> = {
  QUEUED: {
    label: 'Waiting',
    style: 'border-warning/30 bg-warning/10 text-warning',
  },
  POSTING: {
    label: 'Posting',
    style: 'border-warning/30 bg-warning/10 text-warning',
  },
  POSTED: {
    label: 'Posted',
    style: 'border-success/30 bg-success/10 text-success',
  },
  SKIPPED: { label: 'Not posted', style: 'text-muted-foreground' },
  FAILED: {
    label: 'Failed',
    style: 'border-destructive/40 bg-destructive/10 text-destructive',
  },
};

export function PostStatusBadge({ status }: { status: SocialPostStatus }) {
  const s = POST_STATUS[status];
  return (
    <Badge variant="outline" className={cn('font-medium', s.style)}>
      {s.label}
    </Badge>
  );
}

const ACCOUNT_STATUS: Record<
  SocialAccountStatus,
  { label: string; style: string }
> = {
  ACTIVE: {
    label: 'Connected',
    style: 'border-success/30 bg-success/10 text-success',
  },
  NEEDS_RECONNECT: {
    label: 'Connect again',
    style: 'border-destructive/40 bg-destructive/10 text-destructive',
  },
  DISCONNECTED: { label: 'Disconnected', style: 'text-muted-foreground' },
};

export function AccountStatusBadge({
  status,
}: {
  status: SocialAccountStatus;
}) {
  const s = ACCOUNT_STATUS[status];
  return (
    <Badge variant="outline" className={cn('font-medium', s.style)}>
      {s.label}
    </Badge>
  );
}
