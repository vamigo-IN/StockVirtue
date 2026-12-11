import {
  ArrowUpRight,
  FileSpreadsheet,
  ShieldCheck,
  Trophy,
  Wallet,
} from 'lucide-react';
import Link from 'next/link';
import { cn } from '@/lib/utils';

/**
 * Frame for the organizer sign-in and password screens (no portal chrome).
 * It has its own look so it never passes for the newsroom's sign-in at
 * /admin: a dark tournament side with an example leaderboard (a band on
 * top on phones), and the form on a plain side.
 */
export function OrganizerAuthScreen({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <div className="min-h-dvh bg-background lg:grid lg:grid-cols-[minmax(0,11fr)_minmax(0,10fr)]">
      <Arena />
      <div className="flex flex-col lg:min-h-dvh">
        <div className="flex items-center justify-end gap-2.5 px-5 pt-5 text-sm sm:px-8 lg:px-12 lg:pt-8">
          <span className="text-muted-foreground">New to hosting?</span>
          <Link
            href="/organizer/apply"
            className="group inline-flex items-center gap-1 rounded-full border bg-card px-3.5 py-1.5 font-medium shadow-xs transition-colors hover:border-foreground/25"
          >
            Apply
            <ArrowUpRight
              className="size-3.5 transition-transform group-hover:translate-x-px group-hover:-translate-y-px"
              aria-hidden
            />
          </Link>
        </div>
        <main className="flex flex-1 items-center justify-center px-5 py-10 sm:px-8 lg:px-12">
          <div className="w-full max-w-[25rem]">{children}</div>
        </main>
        <footer className="flex flex-col gap-2 px-5 pb-6 text-xs text-muted-foreground sm:flex-row sm:items-center sm:justify-between sm:px-8 lg:px-12">
          <p>Paper trading only: every order uses virtual money.</p>
          <nav aria-label="Organizer pages" className="flex gap-4">
            <Link href="/organizer" className="hover:text-foreground">
              Hosting
            </Link>
            <Link href="/organizer/terms" className="hover:text-foreground">
              Organizer terms
            </Link>
            <Link href="/privacy" className="hover:text-foreground">
              Privacy
            </Link>
          </nav>
        </footer>
      </div>
    </div>
  );
}

/** The dark side: brand, what the portal is for, an example leaderboard. */
function Arena() {
  return (
    <aside className="relative isolate overflow-hidden bg-[#070b16] text-white lg:sticky lg:top-0 lg:h-dvh">
      <div
        aria-hidden
        className="pointer-events-none absolute -top-48 -left-40 size-[36rem] rounded-full bg-emerald-500/20 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -right-48 -bottom-56 size-[34rem] rounded-full bg-indigo-500/25 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute top-1/3 right-0 size-64 rounded-full bg-amber-400/10 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[linear-gradient(to_right,rgb(255_255_255/0.045)_1px,transparent_1px),linear-gradient(to_bottom,rgb(255_255_255/0.045)_1px,transparent_1px)] bg-[size:44px_44px] [mask-image:radial-gradient(ellipse_at_25%_15%,black,transparent_70%)]"
      />

      <div className="relative flex h-full flex-col gap-6 px-5 py-6 sm:px-8 lg:gap-8 lg:px-12 lg:py-10">
        <div className="flex items-center gap-3">
          <Link href="/organizer" className="shrink-0" aria-label="StockVirtue: hosting tournaments">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo-on-dark.png" alt="StockVirtue" className="h-9 w-auto lg:h-10" />
          </Link>
          <span className="rounded-full border border-amber-300/35 bg-amber-300/10 px-2.5 py-0.5 text-[11px] font-semibold tracking-[0.14em] text-amber-200 uppercase">
            Organizer
          </span>
        </div>

        <div className="max-w-lg lg:mt-auto">
          <p className="text-xs font-semibold tracking-[0.2em] text-emerald-300 uppercase">
            Trading tournaments
          </p>
          <p className="mt-3 font-display text-[1.7rem] leading-[1.15] font-semibold tracking-tight text-balance sm:text-3xl lg:text-[2.6rem]">
            Run the league. We keep the score.
          </p>
          <p className="mt-3 hidden max-w-md text-[15px] leading-relaxed text-white/65 sm:block">
            Create a tournament, share its joining code, and a live leaderboard
            ranks every player by return.
          </p>
        </div>

        <ExampleLeaderboard className="hidden lg:block" />

        {/* Only where there is room for it (not on short laptop screens). */}
        <ul className="hidden gap-4 text-sm lg:grid-cols-3 [@media(min-height:821px)]:lg:grid">
          <Feature icon={Trophy} title="Public or private">
            Private ones are joined with your code.
          </Feature>
          <Feature icon={Wallet} title="Your rules">
            Set the virtual capital, dates and markets.
          </Feature>
          <Feature icon={FileSpreadsheet} title="Final standings">
            Frozen at the end, as a spreadsheet.
          </Feature>
        </ul>

        <p className="hidden items-center gap-2 text-xs text-white/55 lg:flex">
          <ShieldCheck className="size-4 text-emerald-300" aria-hidden />
          Two-step sign-in: your password, then a code we email you.
        </p>
      </div>
    </aside>
  );
}

function Feature({
  icon: Icon,
  title,
  children,
}: {
  icon: typeof Trophy;
  title: string;
  children: React.ReactNode;
}) {
  return (
    <li className="rounded-xl border border-white/10 bg-white/[0.03] p-3.5">
      <Icon className="size-4 text-amber-200" aria-hidden />
      <p className="mt-2 font-medium text-white">{title}</p>
      <p className="mt-0.5 text-xs leading-relaxed text-white/55">{children}</p>
    </li>
  );
}

const ROWS = [
  { name: 'Riya K.', initials: 'RK', ret: '+18.4%', spark: '2,17 10,15 18,16 26,11 34,12 42,7 50,8 62,3' },
  { name: 'Kabir M.', initials: 'KM', ret: '+15.2%', spark: '2,16 10,17 18,13 26,14 34,10 42,11 50,7 62,6' },
  { name: 'Ananya P.', initials: 'AP', ret: '+11.9%', spark: '2,15 10,13 18,14 26,12 34,13 42,9 50,10 62,7' },
  { name: 'Dev S.', initials: 'DS', ret: '+9.7%', spark: '2,14 10,15 18,12 26,13 34,11 42,12 50,9 62,9' },
];

const MEDALS = [
  'bg-linear-to-br from-amber-200 to-amber-500 text-amber-950',
  'bg-linear-to-br from-slate-100 to-slate-400 text-slate-900',
  'bg-linear-to-br from-orange-300 to-orange-600 text-orange-950',
];

/** Decoration: what a tournament's leaderboard looks like (not real players). */
function ExampleLeaderboard({ className }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={cn(
        'max-w-lg rounded-2xl border border-white/10 bg-white/[0.04] p-4 shadow-2xl shadow-black/40 backdrop-blur-md',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">Campus Trading League</p>
          <p className="mt-0.5 text-xs text-white/50">
            Example · Day 12 of 30 · 128 players
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-400/10 px-2 py-0.5 text-[11px] font-semibold tracking-wider text-emerald-300">
          <span className="relative flex size-1.5">
            <span className="absolute inline-flex size-full rounded-full bg-emerald-400 opacity-75 motion-safe:animate-ping" />
            <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
          </span>
          LIVE
        </span>
      </div>
      <ol className="mt-4 space-y-1.5">
        {ROWS.map((r, i) => (
          <li
            key={r.name}
            className={cn(
              'flex items-center gap-3 rounded-xl px-2.5 py-2',
              i === 0
                ? 'bg-linear-to-r from-amber-300/15 to-transparent ring-1 ring-amber-300/20'
                : 'bg-white/[0.03]',
            )}
          >
            <span
              className={cn(
                'grid size-6 place-items-center rounded-full text-[11px] font-bold',
                MEDALS[i] ?? 'bg-white/10 text-white/70',
              )}
            >
              {i + 1}
            </span>
            <span className="grid size-7 place-items-center rounded-full bg-white/10 text-[11px] font-semibold text-white/85">
              {r.initials}
            </span>
            <span className="min-w-0 flex-1 truncate text-sm">{r.name}</span>
            <svg viewBox="0 0 64 20" className="h-5 w-16" fill="none">
              <polyline
                points={r.spark}
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
                className="text-emerald-400/80"
              />
            </svg>
            <span className="w-14 text-right font-mono text-sm font-semibold text-emerald-300 tabular-nums">
              {r.ret}
            </span>
          </li>
        ))}
      </ol>
      <div className="mt-4 flex items-center justify-between border-t border-white/10 pt-3 text-xs text-white/55">
        <span>
          Joining code
          <span className="ml-2 rounded-md bg-white/10 px-1.5 py-0.5 font-mono tracking-wider text-white/90">
            CTL2026
          </span>
        </span>
        <span>Ranked by return %</span>
      </div>
    </div>
  );
}
