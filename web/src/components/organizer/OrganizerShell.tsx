'use client';

import { Building2, LogOut, Plus, Trophy } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { createContext, useContext, useState } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ApiError, errorMessage, orgApi } from '@/organizer/api';
import type { OrganizerMe } from '@/organizer/types';

const MeContext = createContext<OrganizerMe | null>(null);

/** The signed-in organizer (inside the dashboard). */
export function useOrganizer(): OrganizerMe {
  const me = useContext(MeContext);
  if (!me) throw new Error('useOrganizer is used outside OrganizerShell.');
  return me;
}

const NAV = [
  { href: '/organizer/admin', label: 'Tournaments', icon: Trophy },
  { href: '/organizer/admin/tournaments/new', label: 'New tournament', icon: Plus },
  { href: '/organizer/admin/profile', label: 'Your page', icon: Building2 },
] as const;

/** The dashboard's frame: a top bar with the organization and sign-out. */
export function OrganizerShell({
  me,
  children,
}: {
  me: OrganizerMe;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const [leaving, setLeaving] = useState(false);

  async function signOut() {
    setLeaving(true);
    try {
      await orgApi('organizer/auth/logout', {
        method: 'POST',
        signInFlow: true,
      });
    } catch (err) {
      // Signed out already (a dead session) is still signed out.
      const ended =
        err instanceof ApiError && (err.status === 401 || err.status === 403);
      if (!ended) {
        toast.error(errorMessage(err));
        setLeaving(false);
        return;
      }
    }
    window.location.assign('/organizer/login?signedOut=1');
  }

  const active = (href: string) =>
    href === '/organizer/admin'
      ? pathname === href || /^\/organizer\/admin\/tournaments\/(?!new)/.test(pathname)
      : pathname.startsWith(href);

  return (
    <MeContext.Provider value={me}>
      <div className="min-h-dvh bg-background">
        <header className="sticky top-0 z-30 border-b bg-background/85 backdrop-blur">
          <div className="mx-auto flex h-14 max-w-6xl items-center gap-4 px-4 sm:px-6">
            <Link
              href="/organizer/admin"
              className="flex shrink-0 items-center gap-2.5"
            >
              <span className="grid size-8 place-items-center rounded-lg bg-linear-to-br from-green-400 to-green-700 font-display text-xs font-bold text-white">
                SV
              </span>
              <span className="hidden font-display text-sm font-semibold sm:inline">
                Organizer portal
              </span>
            </Link>
            <nav className="flex items-center gap-1">
              {NAV.map(({ href, label, icon: Icon }) => (
                <Link
                  key={href}
                  href={href}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors',
                    active(href)
                      ? 'bg-accent text-accent-foreground'
                      : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
                  )}
                >
                  <Icon className="size-4" aria-hidden />
                  <span className="hidden sm:inline">{label}</span>
                </Link>
              ))}
            </nav>
            <div className="ml-auto flex min-w-0 items-center gap-3">
              <div className="hidden min-w-0 text-right md:block">
                <p className="truncate text-sm font-medium">{me.orgName}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {me.email}
                </p>
              </div>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void signOut()}
                disabled={leaving}
              >
                <LogOut />
                <span className="hidden sm:inline">Sign out</span>
              </Button>
            </div>
          </div>
        </header>
        <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
        <footer className="mx-auto max-w-6xl px-4 pb-10 text-xs text-muted-foreground sm:px-6">
          Virtual money only: no real trades, deposits or payouts.{' '}
          <Link
            href="/organizer/terms"
            className="underline underline-offset-4 hover:text-foreground"
          >
            Organizer terms
          </Link>{' '}
          ·{' '}
          <a
            href="mailto:support@stockvirtue.com"
            className="underline underline-offset-4 hover:text-foreground"
          >
            support@stockvirtue.com
          </a>
        </footer>
      </div>
    </MeContext.Provider>
  );
}
