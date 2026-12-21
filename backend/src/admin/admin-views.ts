import {
  type AdPlace,
  type AppAdsSettings,
  type FormProblem,
  LIMITS,
  type MaxRating,
} from '../app-ads/app-ads.config';
import type { SignupStage, StageFilter } from '../users/signup-stage';
import type { ReminderSend, UserRow } from './admin-users.service';
import { type ReminderFilter, usersQuery } from './user-filters';

/// Server-rendered HTML for every admin dashboard page. Pure string
/// builders — no Handlebars / EJS / view engine. We pull Tailwind from
/// the CDN so styling stays modern without a build pipeline.
///
/// The layout function takes a `body` block and decorates it with the
/// sidebar + top bar. Active nav item is computed from `current`.

/// HTML-escape user-controlled text so a clever displayName can't break
/// out of an attribute or run a script. Every value we interpolate
/// through these templates goes through this.
export function esc(value: unknown): string {
  if (value == null) return '';
  return stringify(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/// Safe stringification for template interpolation. Objects would otherwise
/// render as "[object Object]"; JSON is at least diagnosable.
function stringify(value: unknown): string {
  if (typeof value === 'string') return value;
  if (
    typeof value === 'number' ||
    typeof value === 'boolean' ||
    typeof value === 'bigint'
  ) {
    return value.toString();
  }
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return '';
  }
}

const IST_OFFSET_MS = (5 * 60 + 30) * 60 * 1000;

/// Renders a timestamp in IST (UTC+5:30) as an ISO-8601-style string
/// ("YYYY-MM-DDTHH:MM:SS.sssZ"), so the existing `.slice()` / `.replace()`
/// display code reads IST. `toISOString()` always renders UTC regardless of
/// the process TZ, so admin timestamps must be shifted explicitly here.
/// Accepts a Date, a UTC ISO string, or an epoch-ms number.
export function istIso(d: Date | string | number): string {
  const date = d instanceof Date ? d : new Date(d);
  return new Date(date.getTime() + IST_OFFSET_MS).toISOString();
}

/// Indian-rupee formatting for stat cards. Matches the mobile client's
/// formatInr() output ("₹12,34,567.89"), abbreviated to L/Cr above 1 lakh.
export function inr(value: number, opts: { compact?: boolean } = {}): string {
  if (!Number.isFinite(value)) return '—';
  if (opts.compact) {
    const abs = Math.abs(value);
    if (abs >= 10000000) return `₹${(value / 10000000).toFixed(2)} Cr`;
    if (abs >= 100000) return `₹${(value / 100000).toFixed(2)} L`;
    if (abs >= 1000) return `₹${(value / 1000).toFixed(2)} K`;
  }
  const neg = value < 0;
  const abs = Math.abs(value).toFixed(2);
  const [intStr, frac] = abs.split('.');
  let grouped: string;
  if (intStr.length <= 3) {
    grouped = intStr;
  } else {
    const last3 = intStr.slice(-3);
    let rest = intStr.slice(0, -3);
    const groups = [last3];
    while (rest.length > 2) {
      groups.unshift(rest.slice(-2));
      rest = rest.slice(0, -2);
    }
    if (rest.length) groups.unshift(rest);
    grouped = groups.join(',');
  }
  return `${neg ? '-' : ''}₹${grouped}.${frac}`;
}

export interface LayoutOpts {
  title: string;
  current:
    | 'dashboard'
    | 'users'
    | 'trading'
    | 'corporate-actions'
    | 'rooms'
    | 'organizers'
    | 'hosted-tournaments'
    | 'referrals'
    | 'learning'
    | 'academy'
    | 'quizzes'
    | 'daily-challenge'
    | 'messages'
    | 'notifications'
    | 'announcements'
    | 'ads'
    | 'newsroom'
    | 'monitoring'
    | 'email-accounts'
    | 'smartapi-accounts'
    | 'health'
    | 'settings'
    | 'audit';
  adminEmail: string;
  body: string;
}

const NAV_ITEMS = [
  { key: 'dashboard', label: 'Overview', href: '/admin', icon: '◉' },
  { key: 'users', label: 'Users', href: '/admin/users', icon: '◐' },
  { key: 'trading', label: 'Trading', href: '/admin/trading', icon: '⇄' },
  {
    key: 'corporate-actions',
    label: 'Splits and dividends',
    href: '/admin/corporate-actions',
    icon: '÷',
  },
  { key: 'rooms', label: 'Rooms', href: '/admin/rooms', icon: '◌' },
  {
    key: 'organizers',
    label: 'Organizers',
    href: '/admin/organizers',
    icon: '♜',
  },
  {
    key: 'hosted-tournaments',
    label: 'Hosted tournaments',
    href: '/admin/hosted-tournaments',
    icon: '♛',
  },
  { key: 'referrals', label: 'Referrals', href: '/admin/referrals', icon: '↗' },
  { key: 'learning', label: 'Learning', href: '/admin/learning', icon: '◆' },
  {
    key: 'academy',
    label: 'Academy lessons',
    href: '/admin/academy',
    icon: '◇',
  },
  { key: 'quizzes', label: 'Bonus quizzes', href: '/admin/quizzes', icon: '★' },
  {
    key: 'daily-challenge',
    label: 'Daily challenge',
    href: '/admin/daily-challenge',
    icon: '⇅',
  },
  { key: 'messages', label: 'Messages', href: '/admin/messages', icon: '✉' },
  {
    key: 'notifications',
    label: 'Notifications',
    href: '/admin/notifications',
    icon: '✷',
  },
  {
    key: 'announcements',
    label: 'Announcements',
    href: '/admin/announcements',
    icon: '⚑',
  },
  { key: 'ads', label: 'App ads', href: '/admin/ads', icon: '▣' },
  { key: 'newsroom', label: 'Newsroom', href: '/admin/newsroom', icon: '✎' },
  { key: 'monitoring', label: 'Traffic', href: '/admin/monitoring', icon: '◎' },
  {
    key: 'email-accounts',
    label: 'Email accounts',
    href: '/admin/email-accounts',
    icon: '@',
  },
  {
    key: 'smartapi-accounts',
    label: 'SmartAPI accounts',
    href: '/admin/smartapi-accounts',
    icon: '⌁',
  },
  { key: 'health', label: 'System health', href: '/admin/health', icon: '♥' },
  { key: 'settings', label: 'Settings', href: '/admin/settings', icon: '⚙' },
  { key: 'audit', label: 'Audit log', href: '/admin/audit', icon: '☰' },
] as const;

export function layout(opts: LayoutOpts): string {
  const nav = NAV_ITEMS.map((item) => {
    const active = item.key === opts.current;
    return `<a href="${item.href}" class="${navClass(active)}">
      <span class="text-zinc-500 mr-2">${item.icon}</span>${item.label}
    </a>`;
  }).join('');
  return `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>${esc(opts.title)} · StockVirtue admin</title>
<script src="https://cdn.tailwindcss.com"></script>
<script>tailwind.config={darkMode:'class',theme:{extend:{fontFamily:{sans:['Inter','system-ui','sans-serif']}}}}</script>
<style>
  body{font-family:Inter,system-ui,sans-serif}
  .nav-active{background:rgba(99,102,241,.18);color:#a5b4fc;border-left:3px solid #6366f1}
  .nav-idle{color:#a1a1aa;border-left:3px solid transparent}
  .nav-idle:hover{background:rgba(99,102,241,.08);color:#e4e4e7}
  table thead th{position:sticky;top:0;background:#18181b}
  .glow{box-shadow:0 0 0 1px rgba(99,102,241,.18),0 8px 32px -8px rgba(99,102,241,.25)}
</style>
</head>
<body class="bg-zinc-950 text-zinc-100 min-h-screen flex">
  <aside class="w-60 shrink-0 bg-zinc-900/70 border-r border-zinc-800 flex flex-col">
    <div class="p-5 border-b border-zinc-800">
      <div class="flex items-center gap-2">
        <div class="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-pink-500 flex items-center justify-center text-white font-black">N</div>
        <div>
          <div class="font-bold tracking-tight">StockVirtue</div>
          <div class="text-[10px] text-zinc-500 uppercase tracking-widest">Admin console</div>
        </div>
      </div>
    </div>
    <nav class="flex-1 py-4 flex flex-col">
      ${nav}
    </nav>
    <div class="p-4 border-t border-zinc-800 text-xs">
      <div class="text-zinc-500">Signed in as</div>
      <div class="font-semibold truncate">${esc(opts.adminEmail)}</div>
      <form method="post" action="/admin/logout" class="mt-3">
        <button class="w-full text-left text-zinc-400 hover:text-rose-400 transition">→ Log out</button>
      </form>
    </div>
  </aside>
  <main class="flex-1 overflow-y-auto">
    <header class="px-8 py-5 border-b border-zinc-800 flex items-center gap-4 sticky top-0 bg-zinc-950/85 backdrop-blur z-10">
      <h1 class="text-xl font-bold tracking-tight">${esc(opts.title)}</h1>
      <span class="text-zinc-600 text-xs">${istIso(new Date()).replace('T', ' ').slice(0, 19)} IST</span>
    </header>
    <div class="p-8">${opts.body}</div>
  </main>
</body>
</html>`;
}

function navClass(active: boolean): string {
  const base =
    'flex items-center px-5 py-2.5 text-sm font-medium transition select-none';
  return `${base} ${active ? 'nav-active' : 'nav-idle'}`;
}

// ─── Login page ─────────────────────────────────────────────────────────

export function loginPage(opts: {
  error?: string | null;
  back?: string;
}): string {
  return `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>StockVirtue admin · sign in</title>
<script src="https://cdn.tailwindcss.com"></script>
<style>body{font-family:Inter,system-ui,sans-serif}</style>
</head>
<body class="bg-zinc-950 text-zinc-100 min-h-screen flex items-center justify-center px-6">
  <div class="w-full max-w-sm">
    <div class="text-center mb-8">
      <div class="inline-flex items-center gap-3">
        <div class="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-pink-500 flex items-center justify-center text-white text-lg font-black">N</div>
        <div class="text-left">
          <div class="font-bold text-lg">StockVirtue</div>
          <div class="text-[11px] text-zinc-500 uppercase tracking-widest">Admin console</div>
        </div>
      </div>
    </div>
    <form method="post" action="/admin/login" class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-7">
      <h1 class="text-base font-bold mb-6">Sign in to continue</h1>
      <label class="block text-xs uppercase tracking-wider text-zinc-500 mb-1">Email</label>
      <input type="email" name="email" required autofocus
        class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 mb-4 focus:outline-none focus:border-indigo-500" />
      <label class="block text-xs uppercase tracking-wider text-zinc-500 mb-1">Password</label>
      <input type="password" name="password" required
        class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 mb-2 focus:outline-none focus:border-indigo-500" />
      <input type="hidden" name="back" value="${esc(opts.back ?? '/admin')}" />
      ${
        opts.error
          ? `<div class="mt-3 mb-2 text-xs px-3 py-2 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30">${esc(opts.error)}</div>`
          : ''
      }
      <input type="hidden" name="fp" id="fp" />
      <button type="submit" class="mt-5 w-full bg-indigo-500 hover:bg-indigo-400 transition text-white font-bold py-2.5 rounded-lg">Sign in</button>
    </form>
  </div>
${FP_SCRIPT}
</body>
</html>`;
}

/// Client-side device signals for the fingerprint. These are NEVER trusted for
/// authorisation — the server only hashes them — so a forged value can make a
/// device look NEW (triggering more verification) but never less.
///
/// NOTE: this is an inline script, which works only because helmet's CSP is
/// disabled (main.ts). If CSP is ever enabled it needs a nonce or a static file.
const FP_SCRIPT = `<script>
(function(){try{
  var o=Intl.DateTimeFormat().resolvedOptions();
  var s=['tz='+(o&&o.timeZone||''),
    'sr='+screen.width+'x'+screen.height+'x'+(screen.colorDepth||0),
    'lang='+(navigator.language||''),
    'plat='+(navigator.platform||''),
    'hc='+(navigator.hardwareConcurrency||0)].join('&');
  var f=document.querySelectorAll('input[name="fp"]');
  for(var i=0;i<f.length;i++){f[i].value=s;}
}catch(e){}})();
</script>`;

/// Live delivery indicator for the verification email. The send runs in the
/// background so the login form isn't blocked on SMTP; this polls a coarse
/// status endpoint (no code, no address) until it settles, so a mail failure
/// is visible instead of looking like a code that never arrives.
const MAIL_STATUS = `
      <div id="mailstat" class="mt-2 text-[11px] flex items-center gap-1.5 text-zinc-400">
        <span id="mailstat-dot" class="inline-block w-1.5 h-1.5 rounded-full bg-amber-400"></span>
        <span id="mailstat-text">Sending email…</span>
      </div>
      <script>
      (function(){
        var dot=document.getElementById('mailstat-dot');
        var txt=document.getElementById('mailstat-text');
        if(!dot||!txt)return;
        var tries=0;
        function paint(color,label){dot.className='inline-block w-1.5 h-1.5 rounded-full '+color;txt.textContent=label;}
        function poll(){
          tries++;
          fetch('/admin/login/verify/status',{credentials:'same-origin'})
            .then(function(r){return r.json();})
            .then(function(d){
              if(d.status==='SENT'){paint('bg-emerald-400','Email sent');return;}
              if(d.status==='FAILED'){paint('bg-rose-400','Email failed to send — use Resend');return;}
              if(d.status==='EXPIRED'){paint('bg-zinc-500','Session expired');return;}
              if(tries<40){setTimeout(poll,1500);}
              else{paint('bg-zinc-500','Still sending — use Resend if it does not arrive');}
            })
            .catch(function(){if(tries<40)setTimeout(poll,2000);});
        }
        poll();
      })();
      </script>`;

/// Second-factor page. The OTP and the passcode are verified INDEPENDENTLY —
/// each has its own form, its own Verify button and its own Resend — and the
/// final "Enter dashboard" action only unlocks once both are green.
export function verifyPage(opts: {
  back?: string;
  otpVerified: boolean;
  passcodeVerified: boolean;
  sessionId: string;
  otpMessage?: string | null;
  passcodeMessage?: string | null;
  error?: string | null;
}): string {
  const back = esc(opts.back ?? '/admin');
  const both = opts.otpVerified && opts.passcodeVerified;

  const tick = (done: boolean) =>
    done
      ? `<span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Verified</span>`
      : `<span class="text-[10px] font-bold uppercase tracking-wider px-2 py-0.5 rounded-full bg-zinc-700/40 text-zinc-400 border border-zinc-600/40">Pending</span>`;

  const note = (msg?: string | null) =>
    msg
      ? `<div class="mt-2 text-[11px] px-3 py-2 rounded-lg bg-zinc-800/70 text-zinc-300 border border-zinc-700">${esc(msg)}</div>`
      : '';

  /// One factor card: label, input, Verify + Resend as two separate forms.
  ///
  /// Deliberately hint-free. The page never states where a code comes from,
  /// how it is derived, or what shape it has — anyone who reaches this screen
  /// already has the password, and describing the scheme here would hand the
  /// remaining secret to exactly the attacker it is meant to stop. The
  /// operator knows the rules; the HTML does not.
  const factor = (o: {
    title: string;
    action: string;
    resendAction: string;
    resendLabel: string;
    verified: boolean;
    message?: string | null;
    /// Optional extra markup rendered under the input (e.g. mail status).
    extra?: string;
  }) => `
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-5 mb-4">
      <div class="flex items-center justify-between mb-3">
        <h2 class="text-sm font-bold">${esc(o.title)}</h2>
        ${tick(o.verified)}
      </div>
      ${
        o.verified
          ? `<div class="text-xs text-emerald-300">This factor is confirmed.</div>`
          : `<form method="post" action="${o.action}" class="flex gap-2">
               <input type="text" name="code" inputmode="numeric" autocomplete="off"
                 maxlength="6" pattern="[0-9]{6}" required
                 class="flex-1 bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 tracking-[0.3em] text-center focus:outline-none focus:border-indigo-500" />
               <input type="hidden" name="back" value="${back}" />
               <input type="hidden" name="fp" />
               <button type="submit" class="px-4 bg-indigo-500 hover:bg-indigo-400 transition text-white font-bold rounded-lg text-sm">Verify</button>
             </form>
             <form method="post" action="${o.resendAction}" class="mt-2">
               <input type="hidden" name="back" value="${back}" />
               <input type="hidden" name="fp" />
               <button type="submit" class="text-[11px] text-zinc-400 hover:text-zinc-200 underline">${esc(o.resendLabel)}</button>
             </form>`
      }
      ${o.extra ?? ''}
      ${note(o.message)}
    </div>`;

  return `<!doctype html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1" />
<title>StockVirtue admin · verification</title>
<script src="https://cdn.tailwindcss.com"></script>
<style>body{font-family:Inter,system-ui,sans-serif}</style>
</head>
<body class="bg-zinc-950 text-zinc-100 min-h-screen flex items-center justify-center px-6 py-10">
  <div class="w-full max-w-sm">
    <div class="text-center mb-7">
      <div class="inline-flex items-center gap-3">
        <div class="w-10 h-10 rounded-xl bg-gradient-to-br from-indigo-500 to-pink-500 flex items-center justify-center text-white text-lg font-black">N</div>
        <div class="text-left">
          <div class="font-bold text-lg">Two-step verification</div>
          <div class="text-[11px] text-zinc-500 uppercase tracking-widest">Both factors required</div>
        </div>
      </div>
    </div>
    ${
      opts.error
        ? `<div class="mb-4 text-xs px-3 py-2 rounded-lg bg-rose-500/15 text-rose-300 border border-rose-500/30">${esc(opts.error)}</div>`
        : ''
    }
    ${factor({
      title: 'Code',
      action: '/admin/login/verify/otp',
      resendAction: '/admin/login/verify/resend-otp',
      resendLabel: 'Resend',
      verified: opts.otpVerified,
      message: opts.otpMessage,
      extra: opts.otpVerified ? '' : MAIL_STATUS,
    })}
    ${factor({
      title: 'Passcode',
      action: '/admin/login/verify/passcode',
      resendAction: '/admin/login/verify/resend-passcode',
      resendLabel: 'Reset',
      verified: opts.passcodeVerified,
      message: opts.passcodeMessage,
    })}
    <form method="post" action="/admin/login/verify/complete">
      <input type="hidden" name="back" value="${back}" />
      <input type="hidden" name="fp" />
      <button type="submit" ${both ? '' : 'disabled'}
        class="w-full font-bold py-2.5 rounded-lg transition ${
          both
            ? 'bg-emerald-500 hover:bg-emerald-400 text-white'
            : 'bg-zinc-800 text-zinc-500 cursor-not-allowed'
        }">Enter dashboard</button>
    </form>
    <div class="text-center mt-4 text-[10px] text-zinc-600">Login session ${esc(opts.sessionId.slice(0, 12))}</div>
  </div>
${FP_SCRIPT}
</body>
</html>`;
}

// ─── Dashboard overview ─────────────────────────────────────────────────

interface Overview {
  users: {
    total: number;
    newToday: number;
    newThisWeek: number;
    active24h: number;
    blocked: number;
  };
  orders: {
    today: number;
    filledToday: number;
    pending: number;
    cancelledToday: number;
  };
  money: { totalCash: number; totalReserved: number; lifetimeFees: number };
  activity: {
    openPositions: number;
    rooms: number;
    liveTournaments: number;
    referralsCompleted: number;
  };
  lastSnapshot: { asOfDate: Date; createdAt: Date } | null;
}

export function dashboardBody(s: Overview): string {
  const cards = [
    statCard('Total users', s.users.total.toLocaleString(), {
      sub: `${s.users.newToday} today · ${s.users.newThisWeek} this week`,
      tint: 'from-indigo-500/30 to-indigo-500/5',
    }),
    statCard('Active (24h)', s.users.active24h.toLocaleString(), {
      sub: `${s.users.blocked} blocked`,
      tint: 'from-emerald-500/30 to-emerald-500/5',
    }),
    statCard('Orders today', s.orders.today.toLocaleString(), {
      sub: `${s.orders.filledToday} filled · ${s.orders.pending} pending`,
      tint: 'from-cyan-500/30 to-cyan-500/5',
    }),
    statCard('Open positions', s.activity.openPositions.toLocaleString(), {
      sub: `Across all users`,
      tint: 'from-amber-500/30 to-amber-500/5',
    }),
    statCard('Cash in wallets', inr(s.money.totalCash, { compact: true }), {
      sub: `+${inr(s.money.totalReserved, { compact: true })} reserved`,
      tint: 'from-fuchsia-500/30 to-fuchsia-500/5',
    }),
    statCard('Lifetime fees', inr(s.money.lifetimeFees, { compact: true }), {
      sub: 'Brokerage + STT + GST + …',
      tint: 'from-pink-500/30 to-pink-500/5',
    }),
    statCard('Trading rooms', s.activity.rooms.toLocaleString(), {
      sub: `${s.activity.liveTournaments} live tournaments`,
      tint: 'from-violet-500/30 to-violet-500/5',
    }),
    statCard(
      'Referrals completed',
      s.activity.referralsCompleted.toLocaleString(),
      {
        sub: 'Codes successfully redeemed',
        tint: 'from-rose-500/30 to-rose-500/5',
      },
    ),
  ].join('');

  const lastSnap = s.lastSnapshot
    ? `Last run for ${esc(
        istIso(s.lastSnapshot.asOfDate).slice(0, 10),
      )} at ${esc(
        istIso(s.lastSnapshot.createdAt).replace('T', ' ').slice(0, 19),
      )} IST`
    : 'No snapshots have run yet';

  return `
    <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">${cards}</div>
    <section class="mt-8 grid grid-cols-1 lg:grid-cols-3 gap-4">
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6 lg:col-span-2">
        <h2 class="font-bold mb-1">Daily portfolio snapshot</h2>
        <p class="text-xs text-zinc-500 mb-4">Runs at 00:05 IST. Backs the calendar heatmap, period leaderboards, and room baselines.</p>
        <div class="text-sm">${esc(lastSnap)}</div>
        <form method="post" action="/admin/snapshot/run" class="mt-4">
          <button class="text-xs px-3 py-1.5 rounded-lg bg-indigo-500/20 text-indigo-300 hover:bg-indigo-500/30 border border-indigo-500/40">Run snapshot now</button>
        </form>
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-3">Quick links</h2>
        <ul class="text-sm space-y-1.5 text-zinc-300">
          <li>→ <a class="hover:text-indigo-400" href="/admin/users">Users (search, detail)</a></li>
          <li>→ <a class="hover:text-indigo-400" href="/admin/trading">Recent orders</a></li>
          <li>→ <a class="hover:text-indigo-400" href="/admin/rooms">Rooms + tournaments</a></li>
          <li>→ <a class="hover:text-indigo-400" href="/admin/referrals">Top referrers</a></li>
          <li>→ <a class="hover:text-indigo-400" href="/admin/health">System health</a></li>
        </ul>
      </div>
    </section>
  `;
}

function statCard(
  label: string,
  value: string,
  opts: { sub?: string; tint?: string } = {},
): string {
  const tint = opts.tint ?? 'from-indigo-500/30 to-indigo-500/5';
  return `<div class="relative overflow-hidden bg-zinc-900/60 border border-zinc-800 rounded-2xl p-5">
    <div class="absolute -top-12 -right-12 w-32 h-32 rounded-full bg-gradient-to-br ${tint} blur-2xl"></div>
    <div class="relative">
      <div class="text-[11px] uppercase tracking-widest text-zinc-500 font-semibold">${esc(label)}</div>
      <div class="text-3xl font-black mt-1 tracking-tight">${esc(value)}</div>
      ${opts.sub ? `<div class="text-xs text-zinc-500 mt-1">${esc(opts.sub)}</div>` : ''}
    </div>
  </div>`;
}

// ─── Users list ─────────────────────────────────────────────────────────

const STAGE_TABS: ReadonlyArray<{ key: StageFilter; label: string }> = [
  { key: 'all', label: 'All' },
  { key: 'unverified', label: 'Email not verified' },
  { key: 'incomplete', label: 'Profile unfinished' },
  { key: 'no-contact', label: 'No email or phone' },
  { key: 'empty', label: 'Nothing at all' },
  { key: 'deleted', label: 'Deleted (locked)' },
];

/** What each filter shows, and what the page can do about it. */
const STAGE_HELP: Record<StageFilter, string> = {
  all: '',
  unverified:
    'Started an email sign-up but never entered the emailed code, so they have never signed in. A reminder asks them to sign in with their email and password; the app then emails them a fresh code.',
  incomplete:
    'They can sign in, but the profile still has no real name or mobile number. A reminder asks them to open the app, which asks for the missing details straight away.',
  'no-contact':
    'No email and no phone number: nobody can sign in to these accounts any more, and there is no way to reach them. Most are email sign-ups that were never confirmed. Those marked Empty hold nothing else and can be deleted; the rest have trades, rooms or credits and stay.',
  empty:
    'No email, no phone, never signed in, and nothing linked to them: no trades, rooms, referrals or credits. Deleting removes them for good and touches nothing else.',
  deleted:
    'Deleted at the person’s request or for inactivity. The DPDP rules ask for a locked copy to be kept for a year; each is erased automatically on the date shown, so they can’t be deleted here.',
};

const STAGE_BADGE: Record<SignupStage, { label: string; tone: string }> = {
  unverified: {
    label: 'Email not verified',
    tone: 'bg-amber-500/15 text-amber-300',
  },
  incomplete: {
    label: 'Profile unfinished',
    tone: 'bg-sky-500/15 text-sky-300',
  },
  'no-contact': {
    label: 'No email or phone',
    tone: 'bg-rose-500/15 text-rose-300',
  },
  complete: { label: 'Complete', tone: 'bg-emerald-500/15 text-emerald-300' },
  deleted: { label: 'Deleted', tone: 'bg-zinc-700/40 text-zinc-400' },
};

const SIGN_IN_LABELS: Record<string, string> = {
  password: 'Email + password',
  google: 'Google',
  phone: 'Phone',
};

const DELIVERY_LABELS: Record<string, { label: string; tone: string }> = {
  queued: { label: 'queued', tone: 'text-zinc-400' },
  sent: { label: 'delivered', tone: 'text-emerald-400' },
  failed: { label: 'couldn’t deliver', tone: 'text-rose-400' },
  dropped: { label: 'dropped', tone: 'text-zinc-500' },
};

const REMINDER_TABS: ReadonlyArray<{ key: ReminderFilter; label: string }> = [
  { key: 'any', label: 'Everyone' },
  { key: 'never', label: 'Not reminded yet' },
  { key: 'sent', label: 'Already reminded' },
];

/** "7 Dec 2026, 14:05 IST". */
function istShort(iso: string): string {
  return `${istIso(iso).slice(0, 16).replace('T', ' ')} IST`;
}

/**
 * A bulk form's ticks: the select-all box, the "N ticked" count and each
 * button's confirm. `formId` is the form's id on the page.
 */
export const bulkScript = (formId: string) => `<script>
(function () {
  var form = document.getElementById('${formId}');
  if (!form) return;
  var all = form.querySelector('[data-select-page]');
  var count = form.querySelector('[data-ticked]');
  function boxes() {
    return Array.prototype.slice.call(form.querySelectorAll('input[name="ids"]:not(:disabled)'));
  }
  function ticked() {
    return boxes().filter(function (b) { return b.checked; }).length;
  }
  function sync() {
    var n = ticked();
    var total = boxes().length;
    if (count) count.textContent = n ? n + ' ticked' : 'None ticked';
    form.querySelectorAll('[data-needs-ticks]').forEach(function (b) { b.disabled = n === 0; });
    if (all) {
      all.checked = total > 0 && n === total;
      all.indeterminate = n > 0 && n < total;
    }
  }
  if (all) all.addEventListener('change', function () {
    boxes().forEach(function (b) { b.checked = all.checked; });
    sync();
  });
  form.addEventListener('change', function (e) {
    if (e.target && e.target.name === 'ids') sync();
  });
  form.querySelectorAll('button[data-confirm]').forEach(function (b) {
    b.addEventListener('click', function (e) {
      var text = b.getAttribute('data-confirm').split('{n}').join(String(ticked()));
      if (!window.confirm(text)) e.preventDefault();
    });
  });
  sync();
})();
</script>`;

/**
 * A page's small behaviours (main.ts stamps the nonce on it): a form's
 * data-confirm asks before it's sent, and a click in a data-select-on-click
 * box selects all of it. No inline handlers (onsubmit=, onclick=): the admin
 * pages' CSP ignores them. Once per page, or a form asks twice.
 */
const PAGE_SCRIPT = `<script>
(function(){
  document.querySelectorAll('form[data-confirm]').forEach(function(f){
    f.addEventListener('submit',function(e){ if(!confirm(f.getAttribute('data-confirm'))) e.preventDefault(); });
  });
  document.querySelectorAll('input[data-select-on-click]').forEach(function(i){
    i.addEventListener('click',function(){ i.select(); });
  });
})();
</script>`;

export function usersBody(list: {
  stage: StageFilter;
  q: string;
  reminded: ReminderFilter;
  page: number;
  pages: number;
  total: number;
  counts: Record<StageFilter, number>;
  rows: UserRow[];
  sends: ReminderSend[];
  /// Result of the last action, echoed back after the redirect.
  notice: { ok: boolean; message: string } | null;
}): string {
  const filter = { stage: list.stage, q: list.q, reminded: list.reminded };
  const href = (extra: Partial<typeof filter>, page?: number) => {
    const qs = usersQuery(
      { ...filter, ...extra },
      page && page > 1 ? { page } : {},
    );
    return `/admin/users${qs ? `?${qs}` : ''}`;
  };
  const remindable = list.stage === 'unverified' || list.stage === 'incomplete';
  const deleting = list.stage === 'no-contact' || list.stage === 'empty';
  const ticks = remindable || deleting;

  const notice = list.notice
    ? `<div class="mb-4 text-sm px-4 py-3 rounded-xl ${
        list.notice.ok
          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
          : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
      }">${esc(list.notice.message)}</div>`
    : '';

  const tabs = STAGE_TABS.map((t) => {
    const active = t.key === list.stage;
    const n = list.counts[t.key] ?? 0;
    return `<a href="${href({ stage: t.key, reminded: 'any' })}" class="px-3 py-1.5 rounded-lg text-sm border transition ${
      active
        ? 'bg-indigo-500/20 border-indigo-500/50 text-indigo-200 font-semibold'
        : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200 hover:border-zinc-700'
    }">${esc(t.label)} <span class="ml-1 text-xs tabular-nums ${active ? 'text-indigo-300' : 'text-zinc-500'}">${n.toLocaleString('en-IN')}</span></a>`;
  }).join('');

  const help = STAGE_HELP[list.stage]
    ? `<p class="mt-3 text-sm text-zinc-400 max-w-4xl">${esc(STAGE_HELP[list.stage])}</p>`
    : '';

  const reminderTabs = remindable
    ? `<div class="mt-3 flex flex-wrap items-center gap-2 text-xs">
        <span class="text-zinc-500">Reminders:</span>
        ${REMINDER_TABS.map((t) => {
          const active = t.key === list.reminded;
          return `<a href="${href({ reminded: t.key })}" class="px-2.5 py-1 rounded-md border ${
            active
              ? 'bg-zinc-800 border-zinc-600 text-zinc-100'
              : 'border-zinc-800 text-zinc-400 hover:text-zinc-200'
          }">${esc(t.label)}</a>`;
        }).join('')}
      </div>`
    : '';

  const search = `<form method="get" class="flex items-center gap-2 mb-4">
    ${list.stage !== 'all' ? `<input type="hidden" name="stage" value="${esc(list.stage)}" />` : ''}
    ${list.reminded !== 'any' ? `<input type="hidden" name="reminded" value="${esc(list.reminded)}" />` : ''}
    <input type="text" name="q" value="${esc(list.q)}" placeholder="Search by name, phone, email, ID or referral code"
      class="flex-1 bg-zinc-900 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500" />
    <button class="px-4 py-2 bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-sm rounded-lg">Search</button>
    ${list.q ? `<a href="${href({ q: '' })}" class="text-zinc-500 text-sm">Clear</a>` : ''}
  </form>`;

  const rows = list.rows
    .map((u) => {
      const statusTone =
        u.status === 'ACTIVE'
          ? 'bg-emerald-500/15 text-emerald-300'
          : u.status === 'BLOCKED'
            ? 'bg-rose-500/15 text-rose-300'
            : u.status === 'DELETED'
              ? 'bg-zinc-700/40 text-zinc-400'
              : 'bg-amber-500/15 text-amber-300';
      const badge = STAGE_BADGE[u.stage];
      const name = u.displayName ?? '—';
      const locked =
        deleting && !u.deletable
          ? 'disabled title="Not empty: it can’t be deleted"'
          : '';
      const tick = ticks
        ? `<td class="px-3 py-3 align-top"><input type="checkbox" name="ids" value="${esc(u.id)}" aria-label="Tick ${esc(name)}" class="accent-indigo-500 w-4 h-4" ${locked} /></td>`
        : '';
      const email = u.email
        ? `${esc(u.email)} ${
            u.emailVerified
              ? '<span title="Confirmed" class="text-emerald-400">✓</span>'
              : '<span title="Not confirmed" class="text-amber-400 text-xs">not confirmed</span>'
          }`
        : '<span class="text-zinc-600">—</span>';
      const signIn = u.signIn.length
        ? u.signIn.map((s) => esc(SIGN_IN_LABELS[s] ?? s)).join(' · ')
        : '<span class="text-zinc-600">none left</span>';
      const delivery = u.reminders.delivery
        ? DELIVERY_LABELS[u.reminders.delivery]
        : null;
      const reminders = u.reminders.count
        ? `<div class="font-semibold">${u.reminders.count}×</div><div class="text-[11px] text-zinc-500">last ${esc(istShort(u.reminders.lastAt as string))}</div>${
            delivery
              ? `<div class="text-[11px] ${delivery.tone}">${esc(delivery.label)}</div>`
              : ''
          }`
        : '<span class="text-zinc-600">—</span>';
      const erased =
        u.status === 'DELETED' && u.eraseAfter
          ? `<div class="text-[11px] text-zinc-500 mt-1">erased ${esc(istIso(u.eraseAfter).slice(0, 10))}</div>`
          : '';
      const emptyTag = u.deletable
        ? ' <span class="text-[10px] px-1.5 py-0.5 rounded bg-zinc-800 text-zinc-300 font-bold tracking-wider">EMPTY</span>'
        : '';
      return `<tr class="border-b border-zinc-800 hover:bg-zinc-900/60">
        ${tick}
        <td class="px-3 py-3 align-top"><a href="/admin/users/${esc(u.id)}" class="font-medium text-indigo-300 hover:underline">${esc(name)}</a>${u.isStaff ? ' <span class="text-[10px] text-zinc-400">STAFF</span>' : ''}<div class="text-[11px] text-zinc-500">${esc(u.phone ?? '')}</div></td>
        <td class="px-3 py-3 align-top text-zinc-300">${email}<div class="text-[11px] text-zinc-500">${signIn}</div></td>
        <td class="px-3 py-3 align-top"><span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider whitespace-nowrap ${badge.tone}">${esc(badge.label)}</span>${emptyTag}</td>
        <td class="px-3 py-3 align-top text-sm">${reminders}</td>
        <td class="px-3 py-3 align-top"><span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider ${statusTone}">${esc(u.status)}</span>${erased}</td>
        <td class="px-3 py-3 align-top text-right">${esc(inr(u.balance, { compact: true }))}</td>
        <td class="px-3 py-3 align-top text-right">${u.orderCount}</td>
        <td class="px-3 py-3 align-top text-right">${u.positionCount}</td>
        <td class="px-3 py-3 align-top text-right">${u.referralCount}</td>
        <td class="px-3 py-3 align-top font-mono text-[11px] text-zinc-500 whitespace-nowrap">${esc(u.referralCode ?? '—')}</td>
        <td class="px-3 py-3 align-top text-[11px] text-zinc-500">${esc(istIso(u.createdAt).slice(0, 10))}<div>${u.lastLoginAt ? `seen ${esc(istIso(u.lastLoginAt).slice(0, 10))}` : 'never signed in'}</div></td>
      </tr>`;
    })
    .join('');

  const btn =
    'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed';
  const everyone = list.total.toLocaleString('en-IN');
  const toolbar = remindable
    ? `<button type="submit" name="do" value="remind:ticked" data-needs-ticks data-confirm="Email a reminder to the {n} ticked account(s)? Anyone reminded in the last 24 hours is skipped." class="${btn} bg-indigo-500/20 text-indigo-200 border-indigo-500/40 hover:bg-indigo-500/30">✉ Email reminder to ticked</button>
       <button type="submit" name="do" value="remind:all" data-confirm="Email a reminder to all ${esc(everyone)} account(s) this filter matches? Anyone reminded in the last 24 hours is skipped." class="${btn} bg-zinc-900 text-zinc-200 border-zinc-700 hover:bg-zinc-800" ${list.total ? '' : 'disabled'}>✉ Email all ${esc(everyone)} matching</button>`
    : deleting
      ? `<button type="submit" name="do" value="delete:ticked" data-needs-ticks data-confirm="Delete the {n} ticked account(s) for good? Only empty ones are deleted." class="${btn} bg-rose-500/20 text-rose-200 border-rose-500/40 hover:bg-rose-500/30">✕ Delete ticked</button>
         <button type="submit" name="do" value="delete:all" data-confirm="Delete every empty account this filter matches, for good? Accounts with trades, rooms, referrals or credits stay." class="${btn} bg-zinc-900 text-rose-200 border-zinc-700 hover:bg-zinc-800" ${list.counts.empty ? '' : 'disabled'}>✕ Delete all empty${list.stage === 'empty' ? ` (${esc(everyone)})` : ''}</button>`
      : '';

  const head = `<tr>
    ${ticks ? '<th class="px-3 py-3 text-left w-8"><input type="checkbox" data-select-page aria-label="Tick every account on this page" class="accent-indigo-500 w-4 h-4" /></th>' : ''}
    <th class="px-3 py-3 text-left">User</th>
    <th class="px-3 py-3 text-left">Email · sign-in</th>
    <th class="px-3 py-3 text-left">Sign-up</th>
    <th class="px-3 py-3 text-left">Reminders</th>
    <th class="px-3 py-3 text-left">Status</th>
    <th class="px-3 py-3 text-right">Balance</th>
    <th class="px-3 py-3 text-right">Orders</th>
    <th class="px-3 py-3 text-right">Positions</th>
    <th class="px-3 py-3 text-right">Invited</th>
    <th class="px-3 py-3 text-left">Code</th>
    <th class="px-3 py-3 text-left">Joined</th>
  </tr>`;
  const columns = ticks ? 12 : 11;
  const table = `<div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-x-auto">
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800">${head}</thead>
        <tbody>${rows || `<tr><td colspan="${columns}" class="px-3 py-12 text-center text-zinc-500">No accounts match.</td></tr>`}</tbody>
      </table>
    </div>`;

  const body = ticks
    ? `<form method="post" action="/admin/users/bulk" id="users-bulk">
        <input type="hidden" name="stage" value="${esc(list.stage)}" />
        <input type="hidden" name="q" value="${esc(list.q)}" />
        <input type="hidden" name="reminded" value="${esc(list.reminded)}" />
        <div class="flex flex-wrap items-center gap-2 mb-3">
          <span data-ticked class="text-xs text-zinc-400 mr-2">None ticked</span>
          ${toolbar}
          ${remindable ? '<span class="text-[11px] text-zinc-500">One reminder a day per person at most. Emails go out through the mail queue.</span>' : ''}
        </div>
        ${table}
      </form>
      ${bulkScript('users-bulk')}`
    : table;

  const sends = list.sends.length
    ? `<section class="mt-8 bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
        <div class="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
          <h3 class="font-bold">Recent reminder sends</h3>
          <span class="text-xs text-zinc-500">Each person’s count is in the Reminders column; the emails are on the portal’s Email delivery page.</span>
        </div>
        <table class="w-full text-sm">
          <thead class="text-[11px] uppercase tracking-wider text-zinc-500"><tr>
            <th class="px-3 py-2 text-left">When</th>
            <th class="px-3 py-2 text-left">Reminder</th>
            <th class="px-3 py-2 text-left">To</th>
            <th class="px-3 py-2 text-left">By</th>
            <th class="px-3 py-2 text-left">State</th>
            <th class="px-3 py-2 text-right">Sent</th>
            <th class="px-3 py-2 text-right">Skipped</th>
            <th class="px-3 py-2 text-right">Failed</th>
          </tr></thead>
          <tbody>${list.sends
            .map((s) => {
              const tone =
                s.state === 'done'
                  ? 'text-emerald-300'
                  : s.state === 'failed'
                    ? 'text-rose-300'
                    : 'text-amber-300';
              return `<tr class="border-t border-zinc-800">
                <td class="px-3 py-2 text-[11px] text-zinc-400">${esc(istShort(s.at))}</td>
                <td class="px-3 py-2">${esc(s.stage === 'unverified' ? 'Verify your email' : 'Finish your profile')}</td>
                <td class="px-3 py-2 text-zinc-400">${esc(s.scope)}</td>
                <td class="px-3 py-2 text-[11px] text-zinc-500">${esc(s.by)}</td>
                <td class="px-3 py-2 ${tone}">${esc(s.state)}${s.error ? `<div class="text-[11px] text-rose-400">${esc(s.error)}</div>` : ''}</td>
                <td class="px-3 py-2 text-right tabular-nums">${s.result ? s.result.sent : '—'}</td>
                <td class="px-3 py-2 text-right tabular-nums">${s.result ? s.result.skipped : '—'}</td>
                <td class="px-3 py-2 text-right tabular-nums">${s.result ? s.result.failed : '—'}</td>
              </tr>`;
            })
            .join('')}</tbody>
        </table>
      </section>`
    : '';

  const pager = renderPager(list.page, list.pages, (p) => href({}, p));
  return `
    ${notice}
    <div class="flex flex-wrap gap-2 mb-1">${tabs}</div>
    ${help}
    ${reminderTabs}
    <div class="mt-5">${search}</div>
    <div class="text-xs text-zinc-500 mb-2">${list.total.toLocaleString('en-IN')} account${list.total === 1 ? '' : 's'} match</div>
    ${body}
    ${pager}
    ${sends}
  `;
}

export function renderPager(
  page: number,
  pages: number,
  href: (p: number) => string,
): string {
  if (pages <= 1) return '';
  const prev =
    page > 1
      ? `<a href="${href(page - 1)}" class="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-sm hover:bg-zinc-800">← Prev</a>`
      : `<span class="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-900 text-sm text-zinc-700">← Prev</span>`;
  const next =
    page < pages
      ? `<a href="${href(page + 1)}" class="px-3 py-1.5 rounded-lg bg-zinc-900 border border-zinc-800 text-sm hover:bg-zinc-800">Next →</a>`
      : `<span class="px-3 py-1.5 rounded-lg bg-zinc-950 border border-zinc-900 text-sm text-zinc-700">Next →</span>`;
  return `<div class="flex items-center gap-2 mt-4">
    ${prev}<span class="text-sm text-zinc-500">Page ${page} of ${pages}</span>${next}
  </div>`;
}

// ─── User detail ────────────────────────────────────────────────────────

export function userDetailBody(u: NonNullable<UserDetailLike>): string {
  const positionRows = u.positionsPretty
    .map(
      (p) => `<tr class="border-b border-zinc-800">
        <td class="px-3 py-2 font-medium">${esc(p.symbol)}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-500">${esc(p.exchange)} · ${esc(p.product)}</td>
        <td class="px-3 py-2 text-right">${p.quantity}</td>
        <td class="px-3 py-2 text-right">${esc(inr(p.avgPrice))}</td>
        <td class="px-3 py-2 text-right ${p.realizedPnL >= 0 ? 'text-emerald-300' : 'text-rose-300'}">${esc(inr(p.realizedPnL))}</td>
        <td class="px-3 py-2 text-right text-zinc-400">${esc(inr(p.charges))}</td>
      </tr>`,
    )
    .join('');
  const orderRows = u.ordersPretty
    .map(
      (o) => `<tr class="border-b border-zinc-800">
        <td class="px-3 py-2"><span class="font-medium">${esc(o.symbol)}</span> <span class="text-[10px] text-zinc-500">${esc(o.side)} ${esc(o.type)}</span></td>
        <td class="px-3 py-2">${orderStatusTag(o.status)}</td>
        <td class="px-3 py-2 text-right">${o.quantity}</td>
        <td class="px-3 py-2 text-right">${o.fillPrice ? esc(inr(o.fillPrice)) : o.limitPrice ? esc(inr(o.limitPrice)) : '—'}</td>
        <td class="px-3 py-2 text-right text-zinc-400">${esc(inr(o.fees))}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-500">${esc(istIso(o.createdAt).slice(0, 16).replace('T', ' '))}</td>
      </tr>`,
    )
    .join('');
  const referredBy = u.referredBy
    ? `<a class="text-indigo-300 hover:underline" href="/admin/users/${esc(u.referredBy.id)}">${esc(u.referredBy.displayName ?? u.referredBy.email ?? 'Unknown')}</a>`
    : '<span class="text-zinc-500">—</span>';
  const isBlocked = u.status === 'BLOCKED';
  const blockAction = isBlocked
    ? `<form method="post" action="/admin/users/${esc(u.id)}/unblock" class="inline">
        <button class="text-xs px-3 py-1.5 rounded-lg bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 hover:bg-emerald-500/30 font-bold">↑ Unblock</button>
      </form>`
    : `<form method="post" action="/admin/users/${esc(u.id)}/block" class="inline" data-confirm="Block this user? They will be signed out and unable to log back in until you unblock them.">
        <button class="text-xs px-3 py-1.5 rounded-lg bg-rose-500/20 text-rose-300 border border-rose-500/40 hover:bg-rose-500/30 font-bold">↓ Block account</button>
      </form>`;
  return `
    <div class="flex items-center justify-between">
      <a href="/admin/users" class="text-sm text-zinc-400 hover:text-indigo-300">← Back to all users</a>
      <div>${blockAction}</div>
    </div>
    <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 mt-4">
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6 lg:col-span-2">
        <h2 class="text-lg font-bold">${esc(u.displayName ?? '—')}</h2>
        <div class="text-xs text-zinc-500 mt-0.5">${esc(u.phone ?? '')} · ${esc(u.emailAlias ?? 'no email')}</div>
        <div class="mt-4 grid grid-cols-3 gap-3">
          <div><div class="text-[10px] uppercase tracking-wider text-zinc-500">Status</div><div class="mt-1 text-sm font-bold">${esc(u.status)}</div></div>
          <div><div class="text-[10px] uppercase tracking-wider text-zinc-500">Joined</div><div class="mt-1 text-sm">${esc(istIso(u.createdAt).slice(0, 10))}</div></div>
          <div><div class="text-[10px] uppercase tracking-wider text-zinc-500">Last login</div><div class="mt-1 text-sm">${esc(u.lastLoginAt ? istIso(u.lastLoginAt).slice(0, 10) : '—')}</div></div>
          <div><div class="text-[10px] uppercase tracking-wider text-zinc-500">Referral code</div><div class="mt-1 text-sm font-mono">${esc(u.referralCode ?? '—')}</div></div>
          <div><div class="text-[10px] uppercase tracking-wider text-zinc-500">Referred by</div><div class="mt-1 text-sm">${referredBy}</div></div>
          <div><div class="text-[10px] uppercase tracking-wider text-zinc-500">Invited</div><div class="mt-1 text-sm font-bold">${u.referralsCount}</div></div>
        </div>
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h3 class="font-bold mb-3">Wallet</h3>
        <div class="text-3xl font-black tracking-tight">${esc(inr(u.balanceRupees, { compact: true }))}</div>
        <div class="text-xs text-zinc-500 mt-2">Reserved ${esc(inr(u.reservedRupees, { compact: true }))} · Margin ${esc(inr(u.marginRupees, { compact: true }))}</div>
        <div class="text-xs text-zinc-500 mt-1">${u.roomsCount} room${u.roomsCount === 1 ? '' : 's'}</div>
      </div>
    </div>
    <section class="mt-6 bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <div class="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
        <h3 class="font-bold">Positions</h3>
        <span class="text-xs text-zinc-500">${u.positionsPretty.length} row${u.positionsPretty.length === 1 ? '' : 's'}</span>
      </div>
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500"><tr>
          <th class="px-3 py-2 text-left">Symbol</th>
          <th class="px-3 py-2 text-left">Where</th>
          <th class="px-3 py-2 text-right">Qty</th>
          <th class="px-3 py-2 text-right">Avg</th>
          <th class="px-3 py-2 text-right">Realized P&amp;L (gross)</th>
          <th class="px-3 py-2 text-right">Charges</th>
        </tr></thead>
        <tbody>${positionRows || `<tr><td colspan="6" class="px-3 py-8 text-center text-zinc-500">No positions.</td></tr>`}</tbody>
      </table>
    </section>
    <section class="mt-6 bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <div class="px-5 py-3 border-b border-zinc-800 flex items-center justify-between">
        <h3 class="font-bold">Recent orders</h3>
        <span class="text-xs text-zinc-500">Latest 50</span>
      </div>
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500"><tr>
          <th class="px-3 py-2 text-left">Symbol</th>
          <th class="px-3 py-2 text-left">Status</th>
          <th class="px-3 py-2 text-right">Qty</th>
          <th class="px-3 py-2 text-right">Price</th>
          <th class="px-3 py-2 text-right">Fees</th>
          <th class="px-3 py-2 text-left">Placed</th>
        </tr></thead>
        <tbody>${orderRows || `<tr><td colspan="6" class="px-3 py-8 text-center text-zinc-500">No orders.</td></tr>`}</tbody>
      </table>
    </section>
    ${PAGE_SCRIPT}
  `;
}

export interface UserDetailLike {
  id: string;
  phone: string | null;
  emailAlias: string | null;
  displayName: string | null;
  status: string;
  referralCode: string | null;
  createdAt: Date;
  lastLoginAt: Date | null;
  referredBy: {
    id: string;
    displayName: string | null;
    email: string | null;
  } | null;
  balanceRupees: number;
  reservedRupees: number;
  marginRupees: number;
  referralsCount: number;
  roomsCount: number;
  positionsPretty: Array<{
    symbol: string;
    exchange: string;
    product: string;
    quantity: number;
    avgPrice: number;
    realizedPnL: number;
    charges: number;
  }>;
  ordersPretty: Array<{
    id: string;
    symbol: string;
    side: string;
    type: string;
    product: string;
    status: string;
    quantity: number;
    fillPrice: number | null;
    limitPrice: number | null;
    fees: number;
    createdAt: string;
  }>;
}

function orderStatusTag(status: string): string {
  const tones: Record<string, string> = {
    FILLED: 'bg-emerald-500/15 text-emerald-300',
    PENDING: 'bg-amber-500/15 text-amber-300',
    CANCELLED: 'bg-zinc-500/15 text-zinc-400',
    REJECTED: 'bg-rose-500/15 text-rose-300',
  };
  const tone = tones[status] ?? 'bg-zinc-700/30 text-zinc-300';
  return `<span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider ${tone}">${esc(status)}</span>`;
}

// ─── Trading feed ───────────────────────────────────────────────────────

export function tradingBody(opts: {
  status: string;
  rows: Array<{
    id: string;
    userId: string;
    userName: string;
    symbol: string;
    side: string;
    type: string;
    product: string;
    status: string;
    quantity: number;
    fillPrice: number | null;
    limitPrice: number | null;
    fees: number;
    createdAt: string;
    filledAt: string | null;
  }>;
}): string {
  const statuses = ['ALL', 'FILLED', 'PENDING', 'CANCELLED', 'REJECTED'];
  const filters = statuses
    .map((s) => {
      const active = s === opts.status;
      const cls = active
        ? 'bg-indigo-500/20 text-indigo-300 border border-indigo-500/40'
        : 'bg-zinc-900 text-zinc-400 border border-zinc-800 hover:text-zinc-200';
      return `<a href="/admin/trading?status=${s}" class="px-3 py-1.5 rounded-lg text-xs font-bold tracking-wider ${cls}">${s}</a>`;
    })
    .join('');
  const rows = opts.rows
    .map(
      (o) => `<tr class="border-b border-zinc-800 hover:bg-zinc-900/60">
        <td class="px-3 py-2 text-[11px] text-zinc-500"><a href="/admin/users/${esc(o.userId)}" class="hover:text-indigo-300">${esc(o.userName)}</a></td>
        <td class="px-3 py-2 font-medium">${esc(o.symbol)}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-500">${esc(o.side)} ${esc(o.type)} · ${esc(o.product)}</td>
        <td class="px-3 py-2">${orderStatusTag(o.status)}</td>
        <td class="px-3 py-2 text-right">${o.quantity}</td>
        <td class="px-3 py-2 text-right">${o.fillPrice ? esc(inr(o.fillPrice)) : o.limitPrice ? esc(inr(o.limitPrice)) : '—'}</td>
        <td class="px-3 py-2 text-right text-zinc-400">${esc(inr(o.fees))}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-500">${esc(istIso(o.createdAt).slice(0, 16).replace('T', ' '))}</td>
      </tr>`,
    )
    .join('');
  return `
    <div class="flex flex-wrap items-center gap-2 mb-4">${filters}</div>
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800"><tr>
          <th class="px-3 py-3 text-left">Trader</th>
          <th class="px-3 py-3 text-left">Symbol</th>
          <th class="px-3 py-3 text-left">Side</th>
          <th class="px-3 py-3 text-left">Status</th>
          <th class="px-3 py-3 text-right">Qty</th>
          <th class="px-3 py-3 text-right">Price</th>
          <th class="px-3 py-3 text-right">Fees</th>
          <th class="px-3 py-3 text-left">Placed</th>
        </tr></thead>
        <tbody>${rows || `<tr><td colspan="8" class="px-3 py-12 text-center text-zinc-500">No orders match this filter.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

// ─── Referrals ─────────────────────────────────────────────────────────

export function referralsBody(
  rows: Array<{
    userId: string;
    displayName: string;
    email: string | null;
    referralCode: string | null;
    count: number;
  }>,
): string {
  const body = rows
    .map(
      (r, i) => `<tr class="border-b border-zinc-800">
        <td class="px-3 py-3 text-right text-zinc-500 font-bold w-12">${i + 1}</td>
        <td class="px-3 py-3"><a href="/admin/users/${esc(r.userId)}" class="font-medium hover:text-indigo-300">${esc(r.displayName)}</a><div class="text-[11px] text-zinc-500">${esc(r.email ?? '')}</div></td>
        <td class="px-3 py-3 font-mono text-[11px] text-zinc-500">${esc(r.referralCode ?? '—')}</td>
        <td class="px-3 py-3 text-right"><span class="text-base font-black tracking-tight">${r.count}</span> <span class="text-[10px] text-zinc-500 ml-1">invited</span></td>
      </tr>`,
    )
    .join('');
  return `
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800"><tr>
          <th class="px-3 py-3 text-right w-12">#</th>
          <th class="px-3 py-3 text-left">Referrer</th>
          <th class="px-3 py-3 text-left">Code</th>
          <th class="px-3 py-3 text-right">Invites</th>
        </tr></thead>
        <tbody>${body || `<tr><td colspan="4" class="px-3 py-12 text-center text-zinc-500">No completed referrals yet.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

// ─── Settings (auth methods / feature flags) ────────────────────────────

export function settingsBody(opts: {
  mobileOtp: { key: string; enabled: boolean };
  tradingHalted: { key: string; enabled: boolean };
  weeklyReport: { key: string; enabled: boolean };
  /// Result of a password-change attempt, echoed back after the redirect.
  passwordNotice?: { ok: boolean; message: string } | null;
}): string {
  const pw = opts.passwordNotice;
  return `
    <div class="max-w-2xl space-y-6">
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Admin password</h2>
        <p class="text-xs text-zinc-500 mb-5">The only way to rotate this credential. Changing it signs out every other session.</p>
        ${
          pw
            ? `<div class="mb-4 text-xs px-3 py-2 rounded-lg ${
                pw.ok
                  ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
                  : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
              }">${esc(pw.message)}</div>`
            : ''
        }
        <form method="post" action="/admin/settings/password" class="space-y-3">
          <input type="password" name="current" required autocomplete="current-password" placeholder="Current password"
            class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-indigo-500" />
          <input type="password" name="next" required minlength="12" autocomplete="new-password" placeholder="New password (min 12 characters)"
            class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-indigo-500" />
          <input type="password" name="confirm" required minlength="12" autocomplete="new-password" placeholder="Confirm new password"
            class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-indigo-500" />
          <button type="submit" class="bg-indigo-500 hover:bg-indigo-400 transition text-white font-bold text-sm px-4 py-2.5 rounded-lg">Update password</button>
        </form>
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Authentication methods</h2>
        <p class="text-xs text-zinc-500 mb-5">Control which sign-in options the mobile app offers. Changes take effect the next time the app launches or refreshes its config.</p>
        ${authMethodRow('Email &amp; password', 'Server-managed accounts with email-OTP verification. Always on.', true, null)}
        ${authMethodRow('Google sign-in', 'Federated sign-in via Firebase. Always on.', true, null)}
        ${authMethodRow('Mobile OTP (phone)', 'Phone-number login via Firebase SMS. Pause to hide it in the app.', opts.mobileOtp.enabled, opts.mobileOtp.key)}
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Sent automatically</h2>
        <p class="text-xs text-zinc-500 mb-5">Messages that go out by themselves. Everyone can also turn them off in the app.</p>
        ${authMethodRow('Weekly report card', 'Saturday from 9:30 am (Sunday when markets trade that Saturday), to everyone who closed a trade in the week. While it is paused, the card can still be opened in the app.', opts.weeklyReport.enabled, opts.weeklyReport.key)}
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Platform controls</h2>
        <p class="text-xs text-zinc-500 mb-5">Emergency levers — use with care.</p>
        ${killSwitchRow(opts.tradingHalted)}
      </div>
    </div>
    ${PAGE_SCRIPT}
  `;
}

/// Trading kill-switch row. Inverted semantics vs. the auth toggles: "enabled"
/// means HALTED (bad), so it gets danger styling and a confirm on halt.
function killSwitchRow(flag: { key: string; enabled: boolean }): string {
  const halted = flag.enabled;
  const badge = halted
    ? `<span class="text-[10px] px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-300 font-bold tracking-wider">HALTED</span>`
    : `<span class="text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 font-bold tracking-wider">LIVE</span>`;
  const confirm = halted
    ? ''
    : `data-confirm="Halt ALL order placement across the app right now?"`;
  return `<div class="flex items-center gap-3 py-3.5">
    <div class="min-w-0">
      <div class="font-medium text-sm flex items-center gap-2">Order placement ${badge}</div>
      <div class="text-xs text-zinc-500 mt-0.5">When halted, the backend rejects all new orders (existing pending orders are untouched). Takes effect immediately.</div>
    </div>
    <form method="post" action="/admin/settings/feature-flag" class="ml-auto shrink-0" ${confirm}>
      <input type="hidden" name="key" value="${esc(flag.key)}" />
      <input type="hidden" name="enabled" value="${halted ? 'false' : 'true'}" />
      <button class="text-xs px-3 py-1.5 rounded-lg border font-bold ${
        halted
          ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
          : 'bg-rose-500/20 text-rose-300 border-rose-500/40 hover:bg-rose-500/30'
      }">${halted ? 'Resume trading' : 'Halt trading'}</button>
    </form>
  </div>`;
}

function authMethodRow(
  label: string,
  desc: string,
  enabled: boolean,
  toggleKey: string | null,
): string {
  const badge = enabled
    ? `<span class="text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 font-bold tracking-wider">ENABLED</span>`
    : `<span class="text-[10px] px-2 py-0.5 rounded-md bg-amber-500/15 text-amber-300 font-bold tracking-wider">PAUSED</span>`;
  const action = toggleKey
    ? `<form method="post" action="/admin/settings/feature-flag" class="ml-auto shrink-0">
        <input type="hidden" name="key" value="${esc(toggleKey)}" />
        <input type="hidden" name="enabled" value="${enabled ? 'false' : 'true'}" />
        <button class="text-xs px-3 py-1.5 rounded-lg border font-bold ${
          enabled
            ? 'bg-amber-500/20 text-amber-300 border-amber-500/40 hover:bg-amber-500/30'
            : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/30'
        }">${enabled ? 'Pause' : 'Resume'}</button>
      </form>`
    : `<span class="ml-auto shrink-0 text-[10px] px-2 py-0.5 rounded-md bg-zinc-700/30 text-zinc-400 font-bold tracking-wider">LOCKED</span>`;
  return `<div class="flex items-center gap-3 py-3.5 border-b border-zinc-800 last:border-0">
    <div class="min-w-0">
      <div class="font-medium text-sm flex items-center gap-2">${label} ${badge}</div>
      <div class="text-xs text-zinc-500 mt-0.5">${desc}</div>
    </div>
    ${action}
  </div>`;
}

// ─── Notifications ──────────────────────────────────────────────────────

export function notificationsBody(opts: {
  sent: { recipients: number } | null;
}): string {
  const input =
    'w-full bg-zinc-800/70 border border-zinc-700 rounded-lg px-3 py-2 text-sm text-zinc-100 focus:outline-none focus:border-indigo-500';
  const label = 'block text-xs font-medium text-zinc-400 mb-1.5';
  return `
    <div class="max-w-2xl space-y-6">
      ${
        opts.sent
          ? `<div class="bg-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 text-sm text-emerald-300">Notification sent to ${opts.sent.recipients} recipient${opts.sent.recipients === 1 ? '' : 's'}.</div>`
          : ''
      }
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Send a push notification</h2>
        <p class="text-xs text-zinc-500 mb-5">Delivers instantly to open apps over the realtime socket, stores a copy in each recipient's in-app inbox, and pushes via FCM for background delivery.</p>
        <form method="post" action="/admin/notifications/send" class="space-y-4" data-confirm="Send this notification now?">
          <div>
            <label class="${label}">Audience</label>
            <select name="audience" class="${input}">
              <option value="all">All users</option>
              <option value="user">A single user (by user id)</option>
            </select>
          </div>
          <div>
            <label class="${label}">User id <span class="text-zinc-600">(only when targeting a single user)</span></label>
            <input name="userId" class="${input}" placeholder="clxxxxxxxx…" />
          </div>
          <div>
            <label class="${label}">Title</label>
            <input name="title" maxlength="80" required class="${input}" placeholder="e.g. New feature: options chain" />
          </div>
          <div>
            <label class="${label}">Message</label>
            <textarea name="body" maxlength="300" required rows="3" class="${input}" placeholder="What do you want to tell your users?"></textarea>
          </div>
          <button class="text-sm px-4 py-2 rounded-lg bg-indigo-500/20 text-indigo-200 border border-indigo-500/40 font-bold hover:bg-indigo-500/30">Send notification</button>
        </form>
      </div>
    </div>
    ${PAGE_SCRIPT}
  `;
}

// ─── Monitoring / Traffic ───────────────────────────────────────────────

interface FlagRow {
  id: string;
  kind: string;
  subjectType: string;
  subject: string;
  severity: number;
  count: number;
  threshold: number;
  detail: string | null;
  autoAction: string | null;
  createdAt: Date;
}

interface ReqLogRow {
  ts: Date;
  method: string;
  route: string;
  status: number;
  latencyMs: number;
  userId: string | null;
  ip: string | null;
}

function httpStatusTone(status: number): string {
  if (status >= 500) return 'text-rose-300';
  if (status === 429) return 'text-amber-300';
  if (status >= 400) return 'text-orange-300';
  return 'text-emerald-300';
}

function monStatCard(
  label: string,
  value: string,
  tone = 'text-zinc-100',
): string {
  return `<div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-4">
    <div class="text-[11px] uppercase tracking-wider text-zinc-500">${esc(label)}</div>
    <div class="text-2xl font-bold mt-1 ${tone}">${esc(value)}</div>
  </div>`;
}

function flagActionForm(
  id: string,
  action: string,
  label: string,
  cls: string,
): string {
  return `<form method="post" action="/admin/monitoring/flag/${esc(id)}/${esc(action)}" class="inline">
    <button class="text-[11px] px-2 py-1 rounded-md border font-bold ${cls}">${esc(label)}</button>
  </form>`;
}

type EndpointRow = {
  method: string;
  route: string;
  count: number;
  clientErrors: number;
  serverErrors: number;
  avgMs: number;
  maxMs: number;
};

export function monitoringBody(opts: {
  overview: {
    reqLastMin: number;
    reqPrevMin: number;
    serverErrPrevMin: number;
    clientErrPrevMin: number;
    openFlags: number;
    blockedIps: number;
  };
  topEndpoints: EndpointRow[];
  failingEndpoints: EndpointRow[];
  topIps: Array<{ subject: string; count: number }>;
  topUsers: Array<{ subject: string; count: number }>;
  flags: FlagRow[];
  recent: ReqLogRow[];
}): string {
  const o = opts.overview;
  // Shares of the last full minute's requests.
  const rate = (n: number) => (o.reqPrevMin > 0 ? (n / o.reqPrevMin) * 100 : 0);
  const serverRate = rate(o.serverErrPrevMin);
  const clientRate = rate(o.clientErrPrevMin);
  const serverTone =
    serverRate >= 1
      ? 'text-rose-300'
      : o.serverErrPrevMin > 0
        ? 'text-amber-300'
        : 'text-zinc-100';

  const endpointRows = (rows: EndpointRow[], empty: string) =>
    rows.length
      ? rows
          .map(
            (e) => `<tr class="border-t border-zinc-800">
        <td class="px-3 py-2 font-mono text-[11px]">${esc(e.method)} ${esc(e.route)}</td>
        <td class="px-3 py-2 text-right">${e.count}</td>
        <td class="px-3 py-2 text-right ${e.clientErrors ? 'text-amber-300' : 'text-zinc-500'}">${e.clientErrors}</td>
        <td class="px-3 py-2 text-right ${e.serverErrors ? 'text-rose-300' : 'text-zinc-500'}">${e.serverErrors}</td>
        <td class="px-3 py-2 text-right">${e.avgMs}ms</td>
        <td class="px-3 py-2 text-right text-zinc-400">${e.maxMs}ms</td>
      </tr>`,
          )
          .join('')
      : `<tr><td class="px-3 py-4 text-zinc-500" colspan="6">${esc(empty)}</td></tr>`;
  const endpointHead = `<thead class="text-[11px] uppercase tracking-wider text-zinc-500 text-left">
        <tr><th class="px-3 py-2">Endpoint</th><th class="px-3 py-2 text-right">Reqs</th><th class="px-3 py-2 text-right">4xx</th><th class="px-3 py-2 text-right">5xx</th><th class="px-3 py-2 text-right">Avg</th><th class="px-3 py-2 text-right">Max</th></tr>
      </thead>`;
  const endpoints = endpointRows(opts.topEndpoints, 'No traffic recorded yet.');
  const failing = endpointRows(
    opts.failingEndpoints,
    'No error answers in the last 15 minutes.',
  );

  const actorRows = (
    rows: Array<{ subject: string; count: number }>,
    kind: string,
  ) =>
    rows.length
      ? rows
          .map(
            (r) => `<tr class="border-t border-zinc-800">
          <td class="px-3 py-2"><a class="text-indigo-300 hover:underline font-mono text-[12px]" href="/admin/monitoring/${kind}/${encodeURIComponent(r.subject)}">${esc(r.subject)}</a></td>
          <td class="px-3 py-2 text-right">${r.count}</td>
          ${
            kind === 'ip'
              ? `<td class="px-3 py-2 text-right"><form method="post" action="/admin/monitoring/block-ip" class="inline"><input type="hidden" name="ip" value="${esc(r.subject)}"/><button class="text-[11px] px-2 py-1 rounded-md border border-rose-500/40 bg-rose-500/15 text-rose-300 font-bold">Block</button></form></td>`
              : '<td></td>'
          }
        </tr>`,
          )
          .join('')
      : `<tr><td class="px-3 py-4 text-zinc-500" colspan="3">None.</td></tr>`;

  const flagRows = opts.flags.length
    ? opts.flags
        .map(
          (f) => `<tr class="border-t border-zinc-800">
        <td class="px-3 py-2 text-[11px] text-zinc-400">${esc(istIso(f.createdAt).slice(5, 16).replace('T', ' '))}</td>
        <td class="px-3 py-2"><span class="text-[10px] px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 font-bold">${esc(f.kind)}</span></td>
        <td class="px-3 py-2 font-mono text-[11px]">${esc(f.subjectType)}:${esc(f.subject)}</td>
        <td class="px-3 py-2 text-right">${f.count}/${f.threshold}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-400">${esc(f.detail ?? '')}${f.autoAction ? ` <span class="text-rose-300">[${esc(f.autoAction)}]</span>` : ''}</td>
        <td class="px-3 py-2 text-right whitespace-nowrap">
          ${flagActionForm(f.id, 'ack', 'Ack', 'border-zinc-600 text-zinc-300')}
          ${flagActionForm(f.id, 'ignore', 'Ignore', 'border-zinc-700 text-zinc-500')}
          ${f.subjectType === 'IP' ? `<form method="post" action="/admin/monitoring/block-ip" class="inline"><input type="hidden" name="ip" value="${esc(f.subject)}"/><button class="text-[11px] px-2 py-1 rounded-md border border-rose-500/40 bg-rose-500/15 text-rose-300 font-bold">Block</button></form>` : ''}
        </td>
      </tr>`,
        )
        .join('')
    : `<tr><td class="px-3 py-4 text-zinc-500" colspan="6">No open flags. 🎉</td></tr>`;

  const recentRows = opts.recent
    .slice(0, 60)
    .map(
      (r) => `<tr class="border-t border-zinc-800/60">
      <td class="px-3 py-1.5 text-[11px] text-zinc-500">${esc(istIso(r.ts).slice(11, 19))}</td>
      <td class="px-3 py-1.5 font-mono text-[11px]">${esc(r.method)} ${esc(r.route)}</td>
      <td class="px-3 py-1.5 text-right ${httpStatusTone(r.status)}">${r.status}</td>
      <td class="px-3 py-1.5 text-right text-zinc-400">${r.latencyMs}ms</td>
      <td class="px-3 py-1.5 font-mono text-[11px] text-zinc-500">${esc(r.ip ?? '')}</td>
    </tr>`,
    )
    .join('');

  return `
    <meta http-equiv="refresh" content="20" />
    <div class="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3 mb-2">
      ${monStatCard('Req / min', String(o.reqLastMin))}
      ${monStatCard('Prev min', String(o.reqPrevMin), 'text-zinc-400')}
      ${monStatCard('Server errors (5xx)', `${serverRate.toFixed(1)}%`, serverTone)}
      ${monStatCard('Client errors (4xx)', `${clientRate.toFixed(1)}%`, clientRate >= 10 ? 'text-amber-300' : 'text-zinc-100')}
      ${monStatCard('Open flags', String(o.openFlags), o.openFlags > 0 ? 'text-amber-300' : 'text-emerald-300')}
      ${monStatCard('Blocked IPs', String(o.blockedIps), o.blockedIps > 0 ? 'text-rose-300' : 'text-zinc-100')}
    </div>
    <p class="text-[11px] text-zinc-500 mb-6">Error rates are shares of the last full minute's requests. 5xx means the server failed or couldn't serve right then: that's the one to watch. 4xx means a request was turned down (not found, not signed in, too many requests), which is usually expected.</p>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden mb-6">
      <div class="px-4 py-3 font-bold border-b border-zinc-800">Flagged abuse events (open)</div>
      <table class="w-full text-sm"><thead class="text-[11px] uppercase tracking-wider text-zinc-500 text-left">
        <tr><th class="px-3 py-2">When</th><th class="px-3 py-2">Kind</th><th class="px-3 py-2">Subject</th><th class="px-3 py-2 text-right">Count</th><th class="px-3 py-2">Detail</th><th class="px-3 py-2 text-right">Action</th></tr>
      </thead><tbody>${flagRows}</tbody></table>
    </div>

    <div class="grid md:grid-cols-2 gap-6 mb-6">
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
        <div class="px-4 py-3 font-bold border-b border-zinc-800">Top IPs (15 min)</div>
        <table class="w-full text-sm"><tbody>${actorRows(opts.topIps, 'ip')}</tbody></table>
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
        <div class="px-4 py-3 font-bold border-b border-zinc-800">Top users (15 min)</div>
        <table class="w-full text-sm"><tbody>${actorRows(opts.topUsers, 'user')}</tbody></table>
      </div>
    </div>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden mb-6">
      <div class="px-4 py-3 font-bold border-b border-zinc-800">Endpoints answering errors (15 min)</div>
      <table class="w-full text-sm">${endpointHead}<tbody>${failing}</tbody></table>
    </div>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden mb-6">
      <div class="px-4 py-3 font-bold border-b border-zinc-800">Top endpoints (15 min)</div>
      <table class="w-full text-sm">${endpointHead}<tbody>${endpoints}</tbody></table>
    </div>

    <details class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <summary class="px-4 py-3 font-bold cursor-pointer">Recent requests (live)</summary>
      <table class="w-full text-sm"><tbody>${recentRows}</tbody></table>
    </details>
  `;
}

export function monitoringActorBody(opts: {
  kind: 'ip' | 'user';
  subject: string;
  blocked: boolean;
  flags: FlagRow[];
  logs: ReqLogRow[];
  /** Most rows kept per endpoint and status each minute for an error. */
  errorLogCap: number;
}): string {
  const flagRows = opts.flags.length
    ? opts.flags
        .map(
          (f) => `<tr class="border-t border-zinc-800">
        <td class="px-3 py-2 text-[11px] text-zinc-400">${esc(istIso(f.createdAt).slice(5, 16).replace('T', ' '))}</td>
        <td class="px-3 py-2">${esc(f.kind)}</td>
        <td class="px-3 py-2 text-right">${f.count}/${f.threshold}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-400">${esc(f.detail ?? '')}</td>
      </tr>`,
        )
        .join('')
    : `<tr><td class="px-3 py-4 text-zinc-500" colspan="4">No flags.</td></tr>`;

  const logRows = opts.logs.length
    ? opts.logs
        .map(
          (r) => `<tr class="border-t border-zinc-800/60">
        <td class="px-3 py-1.5 text-[11px] text-zinc-500">${esc(istIso(r.ts).slice(5, 19).replace('T', ' '))}</td>
        <td class="px-3 py-1.5 font-mono text-[11px]">${esc(r.method)} ${esc(r.route)}</td>
        <td class="px-3 py-1.5 text-right ${httpStatusTone(r.status)}">${r.status}</td>
        <td class="px-3 py-1.5 text-right text-zinc-400">${r.latencyMs}ms</td>
        ${opts.kind === 'ip' ? `<td class="px-3 py-1.5 font-mono text-[11px] text-zinc-500">${esc(r.userId ?? '')}</td>` : `<td class="px-3 py-1.5 font-mono text-[11px] text-zinc-500">${esc(r.ip ?? '')}</td>`}
      </tr>`,
        )
        .join('')
    : `<tr><td class="px-3 py-4 text-zinc-500" colspan="5">No recent requests logged.</td></tr>`;

  const blockBtn =
    opts.kind === 'ip'
      ? opts.blocked
        ? `<form method="post" action="/admin/monitoring/unblock-ip"><input type="hidden" name="ip" value="${esc(opts.subject)}"/><button class="text-xs px-3 py-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 text-emerald-300 font-bold">Unblock IP</button></form>`
        : `<form method="post" action="/admin/monitoring/block-ip"><input type="hidden" name="ip" value="${esc(opts.subject)}"/><button class="text-xs px-3 py-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 text-rose-300 font-bold">Block IP</button></form>`
      : `<a href="/admin/users/${esc(opts.subject)}" class="text-xs text-indigo-300 hover:underline">→ Open user record</a>`;

  return `
    <div class="flex items-center gap-4 mb-5">
      <a href="/admin/monitoring" class="text-sm text-zinc-400 hover:text-indigo-300">← Traffic</a>
      <div class="font-bold font-mono">${esc(opts.kind.toUpperCase())}: ${esc(opts.subject)}</div>
      ${opts.blocked ? '<span class="text-[10px] px-2 py-0.5 rounded bg-rose-500/15 text-rose-300 font-bold">BLOCKED</span>' : ''}
      <div class="ml-auto">${blockBtn}</div>
    </div>
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden mb-6">
      <div class="px-4 py-3 font-bold border-b border-zinc-800">Flags</div>
      <table class="w-full text-sm"><tbody>${flagRows}</tbody></table>
    </div>
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <div class="px-4 py-3 font-bold border-b border-zinc-800">Recent requests</div>
      <p class="px-4 pt-2 text-[11px] text-zinc-500">A sample, not every request: successful requests are sampled, and a repeated error is kept up to ${opts.errorLogCap} times per endpoint each minute.</p>
      <table class="w-full text-sm"><tbody>${logRows}</tbody></table>
    </div>
  `;
}

// ─── Audit log ──────────────────────────────────────────────────────────

export function auditBody(
  rows: Array<{
    adminEmail: string;
    action: string;
    target: string | null;
    detail: string | null;
    ip: string | null;
    createdAt: Date;
  }>,
): string {
  const body = rows
    .map(
      (r) => `<tr class="border-b border-zinc-800">
        <td class="px-3 py-2 text-[11px] text-zinc-500 whitespace-nowrap">${esc(istIso(r.createdAt).replace('T', ' ').slice(0, 19))}</td>
        <td class="px-3 py-2">${esc(r.adminEmail)}</td>
        <td class="px-3 py-2"><span class="text-[10px] px-2 py-0.5 rounded-md bg-indigo-500/15 text-indigo-300 font-bold tracking-wider">${esc(r.action)}</span></td>
        <td class="px-3 py-2 font-mono text-[11px] text-zinc-400">${esc(r.target ?? '—')}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-400">${esc(r.detail ?? '')}</td>
        <td class="px-3 py-2 text-[11px] text-zinc-500">${esc(r.ip ?? '')}</td>
      </tr>`,
    )
    .join('');
  return `
    <div class="text-xs text-zinc-500 mb-2">Most recent ${rows.length} privileged actions.</div>
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800"><tr>
          <th class="px-3 py-3 text-left">When (IST)</th>
          <th class="px-3 py-3 text-left">Admin</th>
          <th class="px-3 py-3 text-left">Action</th>
          <th class="px-3 py-3 text-left">Target</th>
          <th class="px-3 py-3 text-left">Detail</th>
          <th class="px-3 py-3 text-left">IP</th>
        </tr></thead>
        <tbody>${body || `<tr><td colspan="6" class="px-3 py-12 text-center text-zinc-500">No admin actions logged yet.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

/** How a page's history names what was done to a room or a tournament. */
const ACTION_LABELS: Record<string, [string, Tone]> = {
  'room.unpublish': ['UNPUBLISHED', 'warn'],
  'room.publish': ['PUBLISHED AGAIN', 'good'],
  'room.delete': ['DELETED', 'bad'],
  'tournament.unpublish': ['UNPUBLISHED', 'warn'],
  'tournament.publish': ['PUBLISHED AGAIN', 'good'],
  'tournament.delete': ['DELETED', 'bad'],
  'tournament.cancel': ['CANCELLED', 'bad'],
  'organizer.page_clear': ['PAGE CHANGED', 'warn'],
  'corporate-action.skip': ['SKIPPED', 'warn'],
  'corporate-action.allow': ['LET GO AHEAD', 'good'],
  'corporate-action.add': ['ADDED', 'good'],
  'challenge.close': ['CLOSE SET', 'warn'],
  'challenge.cancel': ['CALLED OFF', 'bad'],
  'challenge.on': ['TURNED ON', 'good'],
  'challenge.off': ['TURNED OFF', 'bad'],
};

/// The audit log's entries about a page's own subject: who did what, when
/// and why (AdminAuditService.recent).
export function actionHistory(
  rows: Array<{
    adminEmail: string;
    action: string;
    target: string | null;
    detail: string | null;
    createdAt: Date;
  }>,
  text: { title: string; empty: string },
): string {
  const body = rows
    .map((r) => {
      const [label, tone] = ACTION_LABELS[r.action] ?? [r.action, 'idle'];
      return `<tr class="border-t border-zinc-800">
        <td class="px-4 py-2 text-[11px] text-zinc-400 whitespace-nowrap align-top">${esc(istIso(r.createdAt).slice(0, 16).replace('T', ' '))}</td>
        <td class="px-4 py-2 align-top whitespace-nowrap">${pill(label, tone)}</td>
        <td class="px-4 py-2 text-xs text-zinc-300 align-top break-words">${esc(r.detail ?? r.target ?? '')}</td>
        <td class="px-4 py-2 text-[11px] text-zinc-500 align-top">${esc(r.adminEmail)}</td>
      </tr>`;
    })
    .join('');
  return `<section class="mt-8 bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
    <div class="px-5 py-3 border-b border-zinc-800 flex items-center justify-between gap-4">
      <h3 class="font-bold">${esc(text.title)}</h3>
      <span class="text-xs text-zinc-500">Also in the <a href="/admin/audit" class="text-indigo-300 hover:underline">Audit log</a></span>
    </div>
    <table class="w-full text-sm"><tbody>${
      body ||
      `<tr><td class="px-4 py-6 text-center text-zinc-500">${esc(text.empty)}</td></tr>`
    }</tbody></table>
  </section>`;
}

// ─── Learning & achievements (read-only stats) ──────────────────────────

export function learningBody(opts: {
  learn: {
    completions: number;
    learners: number;
    quizAttempts: number;
    quizPassRate: number;
    totalLessons: number;
  };
  achievements: {
    totalUnlocks: number;
    learners: number;
    perBadge: { id: string; name: string; count: number }[];
  };
}): string {
  const { learn, achievements } = opts;
  const stat = (label: string, value: string, sub = ''): string => `
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl px-4 py-4">
      <div class="text-[11px] uppercase tracking-wider text-zinc-500">${esc(label)}</div>
      <div class="text-2xl font-black tracking-tight mt-1">${esc(value)}</div>
      ${sub ? `<div class="text-[11px] text-zinc-500 mt-0.5">${esc(sub)}</div>` : ''}
    </div>`;
  const passPct = `${(learn.quizPassRate * 100).toFixed(0)}%`;
  const maxCount = achievements.perBadge.reduce(
    (m, b) => Math.max(m, b.count),
    0,
  );
  const badgeRows = achievements.perBadge
    .map((b) => {
      const pct = maxCount === 0 ? 0 : Math.round((b.count / maxCount) * 100);
      return `<tr class="border-b border-zinc-800">
        <td class="px-3 py-2">${esc(b.name)}</td>
        <td class="px-3 py-2 font-mono text-[11px] text-zinc-500">${esc(b.id)}</td>
        <td class="px-3 py-2 w-1/2">
          <div class="flex items-center gap-2">
            <div class="flex-1 h-2 rounded-full bg-zinc-800 overflow-hidden"><div class="h-full bg-indigo-500/70" style="width:${pct}%"></div></div>
            <span class="text-sm font-bold tabular-nums w-10 text-right">${b.count}</span>
          </div>
        </td>
      </tr>`;
    })
    .join('');
  return `
    <div class="grid grid-cols-2 md:grid-cols-4 gap-3 mb-5">
      ${stat('Lesson completions', String(learn.completions), `${learn.totalLessons} lessons live`)}
      ${stat('Learners', String(learn.learners), 'distinct users with progress')}
      ${stat('Quiz attempts', String(learn.quizAttempts), `${passPct} perfect-score rate`)}
      ${stat('Badges unlocked', String(achievements.totalUnlocks), `${achievements.learners} earners`)}
    </div>
    <div class="text-xs text-zinc-500 mb-2">Achievement unlocks by badge.</div>
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800"><tr>
          <th class="px-3 py-3 text-left">Badge</th>
          <th class="px-3 py-3 text-left">Id</th>
          <th class="px-3 py-3 text-left">Unlocks</th>
        </tr></thead>
        <tbody>${badgeRows || `<tr><td colspan="3" class="px-3 py-12 text-center text-zinc-500">No badges unlocked yet.</td></tr>`}</tbody>
      </table>
    </div>
  `;
}

// ─── Health ─────────────────────────────────────────────────────────────

export function healthBody(
  blocks: Array<{
    label: string;
    ok: boolean;
    detail: string;
  }>,
): string {
  return `<div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">${blocks
    .map((b) => {
      const tone = b.ok
        ? 'border-emerald-500/40 bg-emerald-500/5'
        : 'border-rose-500/40 bg-rose-500/5';
      const dot = b.ok ? 'bg-emerald-400' : 'bg-rose-400';
      const dotShadow = b.ok ? 'shadow-emerald-400/60' : 'shadow-rose-400/60';
      return `<div class="border ${tone} rounded-2xl p-5">
        <div class="flex items-center gap-2">
          <span class="w-2.5 h-2.5 rounded-full ${dot} shadow ${dotShadow}"></span>
          <h3 class="font-bold">${esc(b.label)}</h3>
          <span class="ml-auto text-[10px] uppercase tracking-wider font-bold ${b.ok ? 'text-emerald-300' : 'text-rose-300'}">${b.ok ? 'Healthy' : 'Degraded'}</span>
        </div>
        <div class="text-xs text-zinc-400 mt-2">${esc(b.detail)}</div>
      </div>`;
    })
    .join('')}</div>`;
}

// ─── Contact messages ───────────────────────────────────────────────────

interface ContactRow {
  id: string;
  name: string;
  email: string;
  subject: string | null;
  message: string;
  status: string;
  createdAt: string;
  repliedAt: string | null;
}

function statusTone(status: string): string {
  switch (status) {
    case 'NEW':
      return 'bg-indigo-500/15 text-indigo-300';
    case 'READ':
      return 'bg-amber-500/15 text-amber-300';
    case 'REPLIED':
      return 'bg-emerald-500/15 text-emerald-300';
    default:
      return 'bg-zinc-600/20 text-zinc-400';
  }
}

export function messagesBody(list: {
  rows: ContactRow[];
  total: number;
  newCount: number;
  page: number;
  pages: number;
  status: string;
}): string {
  const statuses = ['ALL', 'NEW', 'READ', 'REPLIED', 'ARCHIVED'];
  const filters = statuses
    .map((s) => {
      const active = (list.status || 'ALL') === s;
      const cls = active
        ? 'bg-indigo-500 text-white'
        : 'bg-zinc-900 text-zinc-400 hover:text-zinc-200 border border-zinc-800';
      return `<a href="/admin/messages?status=${s}" class="px-3 py-1.5 rounded-lg text-xs font-bold tracking-wider ${cls}">${s}${s === 'NEW' && list.newCount ? ` (${list.newCount})` : ''}</a>`;
    })
    .join('');
  const rows = list.rows.length
    ? list.rows
        .map((m) => {
          const snippet =
            m.message.length > 90 ? m.message.slice(0, 90) + '…' : m.message;
          return `<tr class="border-b border-zinc-800 hover:bg-zinc-900/60">
        <td class="px-3 py-3">
          <a href="/admin/messages/${esc(m.id)}" class="font-medium text-indigo-300 hover:underline">${esc(m.name)}</a>
          <div class="text-[11px] text-zinc-500">${esc(m.email)}</div>
        </td>
        <td class="px-3 py-3 text-zinc-300">${esc(m.subject || '—')}<div class="text-[11px] text-zinc-500">${esc(snippet)}</div></td>
        <td class="px-3 py-3"><span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider ${statusTone(m.status)}">${esc(m.status)}</span></td>
        <td class="px-3 py-3 text-[11px] text-zinc-500 whitespace-nowrap">${esc(istIso(m.createdAt).slice(0, 16).replace('T', ' '))}</td>
        <td class="px-3 py-3 text-right"><a href="/admin/messages/${esc(m.id)}" class="text-xs text-indigo-300 hover:underline">Open →</a></td>
      </tr>`;
        })
        .join('')
    : `<tr><td colspan="5" class="px-3 py-10 text-center text-zinc-500">No messages${list.status !== 'ALL' ? ` with status ${esc(list.status)}` : ''}.</td></tr>`;
  const pager = renderPager(
    list.page,
    list.pages,
    (p) => `/admin/messages?page=${p}&status=${list.status}`,
  );
  return `
    <div class="flex items-center gap-2 mb-4 flex-wrap">${filters}</div>
    <div class="text-xs text-zinc-500 mb-2">${list.total.toLocaleString()} message${list.total === 1 ? '' : 's'}</div>
    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl overflow-hidden">
      <table class="w-full text-sm">
        <thead class="text-[11px] uppercase tracking-wider text-zinc-500 border-b border-zinc-800">
          <tr>
            <th class="px-3 py-3 text-left">From</th>
            <th class="px-3 py-3 text-left">Subject / preview</th>
            <th class="px-3 py-3 text-left">Status</th>
            <th class="px-3 py-3 text-left">Received</th>
            <th class="px-3 py-3"></th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${pager}`;
}

export function messageDetailBody(
  m: ContactRow & { reply: string | null },
): string {
  const statusBtn = (s: string, label: string) =>
    `<button name="status" value="${s}" class="px-3 py-1.5 rounded-lg text-xs font-bold border border-zinc-700 hover:border-indigo-500 hover:text-indigo-300">${label}</button>`;
  return `
    <a href="/admin/messages" class="text-sm text-zinc-400 hover:text-indigo-300">← Back to messages</a>
    <div class="mt-4 grid grid-cols-1 lg:grid-cols-3 gap-6">
      <div class="lg:col-span-2 space-y-6">
        <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
          <div class="flex items-center gap-3 flex-wrap">
            <h2 class="text-lg font-bold">${esc(m.subject || 'No subject')}</h2>
            <span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider ${statusTone(m.status)}">${esc(m.status)}</span>
          </div>
          <div class="text-sm text-zinc-400 mt-1">
            From <span class="text-zinc-200 font-medium">${esc(m.name)}</span>
            &lt;<a href="mailto:${esc(m.email)}" class="text-indigo-300 hover:underline">${esc(m.email)}</a>&gt;
            · ${esc(istIso(m.createdAt).slice(0, 16).replace('T', ' '))} IST
          </div>
          <div class="mt-5 whitespace-pre-wrap text-zinc-200 leading-relaxed">${esc(m.message)}</div>
        </div>
        ${
          m.reply
            ? `<div class="bg-emerald-500/5 border border-emerald-500/30 rounded-2xl p-6">
                <div class="text-xs uppercase tracking-wider text-emerald-300 font-bold mb-2">Your reply${m.repliedAt ? ` · ${esc(istIso(m.repliedAt).slice(0, 16).replace('T', ' '))} IST` : ''}</div>
                <div class="whitespace-pre-wrap text-zinc-200">${esc(m.reply)}</div>
              </div>`
            : ''
        }
        <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
          <h3 class="font-bold mb-3">Reply by email</h3>
          <form method="post" action="/admin/messages/${esc(m.id)}/reply">
            <textarea name="reply" rows="6" required placeholder="Type your reply — it will be emailed to ${esc(m.email)}"
              class="w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500">${esc(m.reply ?? '')}</textarea>
            <button class="mt-3 px-4 py-2 bg-indigo-500 hover:bg-indigo-400 text-white font-bold text-sm rounded-lg">Send reply &amp; mark replied</button>
          </form>
        </div>
      </div>
      <div class="space-y-4">
        <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-5">
          <h3 class="font-bold mb-3 text-sm">Set status</h3>
          <form method="post" action="/admin/messages/${esc(m.id)}/status" class="flex flex-wrap gap-2">
            ${statusBtn('NEW', 'New')}
            ${statusBtn('READ', 'Read')}
            ${statusBtn('REPLIED', 'Replied')}
            ${statusBtn('ARCHIVED', 'Archive')}
          </form>
        </div>
        <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-5 text-sm">
          <a href="mailto:${esc(m.email)}?subject=${encodeURIComponent('Re: ' + (m.subject || 'Your message to StockVirtue'))}"
            class="text-indigo-300 hover:underline">Open in mail client ↗</a>
        </div>
      </div>
    </div>`;
}

// ─── Newsroom: Super Admins of the portal ───────────────────────────────

export function newsroomBody(opts: {
  admins: {
    staffId: string;
    name: string;
    email: string | null;
    status: string;
    lastPortalLoginAt: Date | null;
  }[];
  invitations: {
    id: string;
    email: string;
    expiresAt: Date;
    /// The invitation email's delivery (null: none logged).
    lastEmail?: {
      status: 'queued' | 'sent' | 'failed' | 'dropped';
      attempts: number;
      lastError: string | null;
    } | null;
  }[];
  portalUrl: string;
  /// Result of the last action, echoed back after the redirect.
  notice: { ok: boolean; message: string } | null;
}): string {
  const when = (d: Date) =>
    `${esc(istIso(d).replace('T', ' ').slice(0, 16))} IST`;
  const btn =
    'text-xs px-3 py-1.5 rounded-lg border font-bold transition whitespace-nowrap';
  const notice = opts.notice
    ? `<div class="text-sm px-4 py-3 rounded-xl ${
        opts.notice.ok
          ? 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30'
          : 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
      }">${esc(opts.notice.message)}</div>`
    : '';
  const rows = opts.admins
    .map((a) => {
      const suspended = a.status === 'SUSPENDED';
      const badge = suspended
        ? `<span class="text-[10px] px-2 py-0.5 rounded-md bg-rose-500/15 text-rose-300 font-bold tracking-wider">SUSPENDED</span>`
        : `<span class="text-[10px] px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-300 font-bold tracking-wider">ACTIVE</span>`;
      const base = `/admin/newsroom/super-admins/${esc(a.staffId)}`;
      return `<tr class="border-t border-zinc-800 align-top">
        <td class="px-3 py-3"><div class="font-medium">${esc(a.name)}</div><div class="text-[11px] text-zinc-500">${esc(a.email ?? '—')}</div></td>
        <td class="px-3 py-3">${badge}</td>
        <td class="px-3 py-3 text-xs text-zinc-400">${a.lastPortalLoginAt ? when(a.lastPortalLoginAt) : 'Never'}</td>
        <td class="px-3 py-3">
          <div class="flex flex-wrap justify-end gap-2">
            <form method="post" action="${base}/${suspended ? 'reactivate' : 'suspend'}">
              <button class="${btn} ${
                suspended
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40 hover:bg-emerald-500/25'
                  : 'bg-amber-500/10 text-amber-300 border-amber-500/40 hover:bg-amber-500/20'
              }">${suspended ? 'Restore access' : 'Suspend'}</button>
            </form>
            <form method="post" action="${base}/remove">
              <button class="${btn} bg-rose-500/10 text-rose-300 border-rose-500/40 hover:bg-rose-500/20">Remove Super Admin</button>
            </form>
          </div>
        </td>
      </tr>`;
    })
    .join('');
  const table = opts.admins.length
    ? `<div class="overflow-x-auto"><table class="w-full text-sm">
        <thead><tr class="text-left text-[11px] uppercase tracking-wider text-zinc-500">
          <th class="px-3 py-2 font-semibold">Super Admin</th>
          <th class="px-3 py-2 font-semibold">Status</th>
          <th class="px-3 py-2 font-semibold">Last portal sign-in</th>
          <th class="px-3 py-2"><span class="sr-only">Actions</span></th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table></div>`
    : `<p class="text-sm text-amber-300">The newsroom has no Super Admin yet. Add one below.</p>`;
  // The invitation email's delivery: queued, delivered, or failed (Resend).
  const emailState = (e: (typeof opts.invitations)[number]['lastEmail']) => {
    if (!e) return '';
    if (e.status === 'sent') {
      return ` · <span class="text-emerald-300">Email delivered</span>`;
    }
    if (e.status === 'queued') {
      return ` · <span class="text-amber-300">Email queued${e.attempts > 0 ? `, retrying (try ${e.attempts})` : ''}</span>`;
    }
    return ` · <span class="text-rose-300 font-semibold">Couldn't deliver the email</span>${e.lastError ? `<div class="text-[11px] text-rose-300/80 mt-0.5">${esc(e.lastError)}</div>` : ''}`;
  };
  const anyQueued = opts.invitations.some(
    (i) => i.lastEmail?.status === 'queued',
  );
  const invitations = opts.invitations.length
    ? `<div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Waiting to be accepted</h2>
        <p class="text-xs text-zinc-500 mb-4">Invitations to become a Super Admin. Each link works once, until it expires. Resend sends a new link and cancels the old one.</p>
        <ul class="divide-y divide-zinc-800">${opts.invitations
          .map((i) => {
            const failed =
              i.lastEmail?.status === 'failed' ||
              i.lastEmail?.status === 'dropped';
            return `<li class="flex flex-wrap items-center gap-3 py-3">
              <div class="min-w-0"><div class="font-medium text-sm">${esc(i.email)}</div><div class="text-[11px] text-zinc-500">Expires ${when(i.expiresAt)}${emailState(i.lastEmail)}</div></div>
              <form method="post" action="/admin/newsroom/invitations/${esc(i.id)}/resend" class="ml-auto">
                <button class="${btn} ${
                  failed
                    ? 'bg-indigo-500/15 text-indigo-200 border-indigo-500/50 hover:bg-indigo-500/25'
                    : 'text-zinc-300 border-zinc-700 hover:border-indigo-500/50 hover:text-indigo-200'
                }">Resend</button>
              </form>
              <form method="post" action="/admin/newsroom/invitations/${esc(i.id)}/revoke">
                <button class="${btn} text-zinc-300 border-zinc-700 hover:border-rose-500/50 hover:text-rose-300">Cancel invitation</button>
              </form>
            </li>`;
          })
          .join('')}</ul>
        ${
          anyQueued
            ? `<p class="text-[11px] text-zinc-500 mt-3">This page refreshes by itself until the queued email is delivered or fails.</p>
        <script>(function wait(){setTimeout(function(){var a=document.activeElement;if(document.visibilityState==='visible'&&!(a&&(a.tagName==='INPUT'||a.tagName==='TEXTAREA')))location.replace('/admin/newsroom');else wait();},10000);})();</script>`
            : ''
        }
      </div>`
    : '';
  return `
    <div class="max-w-4xl space-y-6">
      ${notice}
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Newsroom Super Admins</h2>
        <p class="text-xs text-zinc-500 mb-5">Super Admins run the newsroom portal at <a class="text-indigo-300 hover:underline" href="${esc(opts.portalUrl)}" target="_blank" rel="noopener">${esc(opts.portalUrl)}</a> and manage every other staff member there. Super Admins themselves are added, suspended and removed only here.</p>
        ${table}
      </div>
      <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
        <h2 class="font-bold mb-1">Add a Super Admin</h2>
        <p class="text-xs text-zinc-500 mb-5">Someone already in the newsroom becomes a Super Admin at once. Anyone else gets an email invitation: they accept it, choose a password (or use their StockVirtue app password if they have an account), then sign in at the portal.</p>
        <form method="post" action="/admin/newsroom/super-admins" class="flex flex-wrap gap-3">
          <input type="email" name="email" required maxlength="160" autocomplete="off" placeholder="name@example.com"
            class="flex-1 min-w-[240px] bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2.5 text-sm focus:outline-none focus:border-indigo-500" />
          <button type="submit" class="bg-indigo-500 hover:bg-indigo-400 transition text-white font-bold text-sm px-4 py-2.5 rounded-lg">Add Super Admin</button>
        </form>
      </div>
      ${invitations}
      <p class="text-xs text-zinc-500">Super Admins who forget their password reset it themselves from the portal's sign-in page (Forgot password).</p>
    </div>
  `;
}

// ─── App ads (AdMob) ────────────────────────────────────────────────────

export interface AdsPageOpts {
  /** What the form shows: the saved settings, or a refused save's input. */
  settings: AppAdsSettings;
  /** The saved settings, for the status line (defaults to settings). */
  live?: AppAdsSettings;
  version: number;
  updatedAt: Date | null;
  places: readonly AdPlace[];
  noAdScreens: readonly { screens: string; why: string }[];
  ratings: readonly MaxRating[];
  /** Unit ids as typed, when a save was refused. */
  typedUnits?: Record<string, string>;
  problems: FormProblem[];
  /** A save was refused because someone else saved first. */
  stale?: string | null;
  saved: boolean;
  /** Where AdMob sends server-side verification callbacks. */
  ssvUrl: string;
  lastCallback: { at: Date; status: number; result: string } | null;
  tickets: { issued: number; verified: number; paid: number };
  bonuses: {
    earned: number;
    claimed: number;
    paidRupees: number;
    via: Record<string, number>;
  };
}

const FORMAT_LABELS: Record<string, string> = {
  banner: 'Banner',
  native: 'Native advanced',
  off: 'No ad',
};

const RATING_LABELS: Record<MaxRating, string> = {
  G: 'G: everyone',
  PG: 'PG: parental guidance',
  T: 'T: teens',
  MA: 'MA: mature',
};

const INPUT =
  'w-full bg-zinc-950 border border-zinc-800 rounded-lg px-3 py-2 text-sm focus:outline-none focus:border-indigo-500';

export type Tone = 'good' | 'warn' | 'bad' | 'idle';

export function pill(text: string, tone: Tone): string {
  const cls = {
    good: 'bg-emerald-500/15 text-emerald-300',
    warn: 'bg-amber-500/15 text-amber-300',
    bad: 'bg-rose-500/15 text-rose-300',
    idle: 'bg-zinc-700/30 text-zinc-400',
  }[tone];
  return `<span class="text-[10px] px-2 py-0.5 rounded-md font-bold tracking-wider whitespace-nowrap ${cls}">${esc(text)}</span>`;
}

function check(name: string, on: boolean, label: string, help: string): string {
  return `<label class="flex items-start gap-3 py-3 border-b border-zinc-800 last:border-0 cursor-pointer">
    <input type="checkbox" name="${name}" ${on ? 'checked' : ''} class="mt-1 accent-indigo-500 w-4 h-4" />
    <span><span class="font-medium text-sm">${label}</span>
    <span class="block text-xs text-zinc-500 mt-0.5">${help}</span></span>
  </label>`;
}

/// The App ads page: every AdMob setting the app reads, in one form.
export function adsBody(o: AdsPageOpts): string {
  const s = o.settings;
  const problemFields = new Set(o.problems.map((p) => p.field));
  const flag = (field: string) =>
    problemFields.has(field) ? ' border-rose-500/70' : '';
  const unitValue = (
    platform: 'android' | 'ios',
    format: keyof AppAdsSettings['units']['android'],
  ) =>
    o.typedUnits?.[`unit_${platform}_${format}`] ?? s.units[platform][format];

  const notices = [
    o.saved
      ? `<div class="text-sm px-4 py-3 rounded-xl bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">Saved. The app picks the new settings up within a few minutes (on its next start or return to the foreground).</div>`
      : '',
    o.stale
      ? `<div class="text-sm px-4 py-3 rounded-xl bg-rose-500/15 text-rose-300 border border-rose-500/30">${esc(o.stale)}</div>`
      : '',
    o.problems.length
      ? `<div class="text-sm px-4 py-3 rounded-xl bg-rose-500/15 text-rose-300 border border-rose-500/30">
          <div class="font-bold mb-1">Nothing was saved. Please fix:</div>
          <ul class="list-disc pl-5 space-y-0.5">${o.problems.map((p) => `<li>${esc(p.message)}</li>`).join('')}</ul>
        </div>`
      : '',
  ].join('');

  const live = o.live ?? s;
  const status = `<div class="flex flex-wrap items-center gap-2">
    ${live.enabled ? pill('ADS ON', 'good') : pill('ADS OFF', 'idle')}
    ${live.testMode ? pill('TEST ADS', 'warn') : pill('REAL ADS', 'good')}
    ${live.personalised ? pill('PERSONALISED', 'warn') : pill('NON-PERSONALISED', 'idle')}
    ${live.rewards.verify === 'ssv' ? pill('REWARDS: SERVER-VERIFIED', 'good') : pill('REWARDS: APP-CONFIRMED', 'idle')}
    <span class="text-xs text-zinc-500 ml-2">${
      o.updatedAt
        ? `Last saved ${esc(istIso(o.updatedAt).replace('T', ' ').slice(0, 16))} IST · version ${o.version}`
        : 'Never saved: the app is using the defaults below (ads off).'
    }</span>
  </div>`;

  const unitRows = (['banner', 'native', 'rewarded'] as const)
    .map(
      (format) => `<tr class="border-b border-zinc-800 last:border-0">
        <td class="py-2.5 pr-4 text-sm font-medium whitespace-nowrap">${
          { banner: 'Banner', native: 'Native advanced', rewarded: 'Rewarded' }[
            format
          ]
        }</td>
        ${(['android', 'ios'] as const)
          .map(
            (
              platform,
            ) => `<td class="py-2.5 pr-3"><input name="unit_${platform}_${format}" value="${esc(unitValue(platform, format))}"
              placeholder="ca-app-pub-0000000000000000/0000000000" autocomplete="off" spellcheck="false"
              class="${INPUT} font-mono text-xs${flag(`unit_${platform}_${format}`)}" /></td>`,
          )
          .join('')}
      </tr>`,
    )
    .join('');

  const placeRows = o.places
    .map((p) => {
      const current = s.places[p.id] ?? p.default;
      const options = p.formats
        .map(
          (f) =>
            `<option value="${f}" ${f === current ? 'selected' : ''}>${FORMAT_LABELS[f]}</option>`,
        )
        .join('');
      return `<tr class="border-b border-zinc-800 last:border-0">
        <td class="py-2 pr-4 text-sm font-medium whitespace-nowrap">${esc(p.screen)}</td>
        <td class="py-2 pr-4 text-xs text-zinc-400">${esc(p.where)}</td>
        <td class="py-2 w-48"><select name="place_${esc(p.id)}" class="${INPUT}${flag(`place_${p.id}`)}">${options}</select></td>
      </tr>`;
    })
    .join('');

  const noAds = o.noAdScreens
    .map(
      (n) => `<li class="py-2 border-b border-zinc-800 last:border-0">
        <div class="text-sm">${esc(n.screens)}</div>
        <div class="text-xs text-zinc-500 mt-0.5">${esc(n.why)}</div>
      </li>`,
    )
    .join('');

  const last = o.lastCallback;
  const lastLine = last
    ? `${last.status === 200 ? pill('OK', 'good') : pill(String(last.status), 'bad')}
       <span class="text-xs text-zinc-400 ml-2">${esc(istIso(last.at).replace('T', ' ').slice(0, 19))} IST · ${esc(last.result)}</span>`
    : `<span class="text-xs text-zinc-500">No callback since the API last started. In AdMob, use the URL's “Verify” check after pasting it.</span>`;
  const via = Object.entries(o.bonuses.via)
    .map(
      ([k, n]) =>
        `${esc({ ssv: 'server-verified', app: 'app-confirmed', no_ad: 'without an ad' }[k] ?? k)}: ${n}`,
    )
    .join(' · ');

  const ratingOptions = o.ratings
    .map(
      (r) =>
        `<option value="${r}" ${r === s.maxRating ? 'selected' : ''}>${esc(RATING_LABELS[r])}</option>`,
    )
    .join('');

  return `
  <form method="post" action="/admin/ads" class="max-w-5xl space-y-6">
    <input type="hidden" name="version" value="${o.version}" />
    ${notices}
    ${status}

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
      <h2 class="font-bold mb-1">Ads in the app</h2>
      <p class="text-xs text-zinc-500 mb-3">Google AdMob: banner, native advanced and rewarded ads. Switch ads on once the ad units below are filled in.</p>
      ${check('enabled', s.enabled, 'Show ads', 'Master switch. While off, no ad shows anywhere and Academy bonuses are claimed without an ad.')}
      ${check('testMode', s.testMode, 'Test ads', 'Show Google’s demo ads instead of yours (debug builds always do). Never click your own real ads: AdMob suspends accounts for it.')}
      ${check('personalised', s.personalised, 'Personalised ads', 'On: personalised ads for everyone who hasn’t turned them off in the app (Profile › Privacy › Personalised ads). Only app 1.6.0 and later can read the advertising ID; older versions get non-personalised ads either way. Off: non-personalised ads only. Keep the privacy notice and Play’s Data safety form (advertising ID, used for advertising) matching. People in the EEA and UK are asked by Google’s consent form either way.')}
      <div class="flex items-center gap-3 pt-3">
        <label for="maxRating" class="text-sm font-medium">Maximum ad content rating</label>
        <select id="maxRating" name="maxRating" class="${INPUT} w-56${flag('maxRating')}">${ratingOptions}</select>
      </div>
    </div>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
      <h2 class="font-bold mb-1">Ad units</h2>
      <p class="text-xs text-zinc-500 mb-4">Create them in AdMob › Apps › StockVirtue › Ad units, then paste the ids. Leave a box empty and that kind of ad doesn’t show (unless test ads are on). The AdMob app id is different: it is built into the app.</p>
      <table class="w-full">
        <thead><tr class="text-left text-[11px] uppercase tracking-widest text-zinc-500">
          <th class="pb-2 font-semibold">Format</th><th class="pb-2 font-semibold">Android</th><th class="pb-2 font-semibold">iOS</th>
        </tr></thead>
        <tbody>${unitRows}</tbody>
      </table>
    </div>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
      <h2 class="font-bold mb-1">Where ads show</h2>
      <p class="text-xs text-zinc-500 mb-4">In-list places take a banner or a native ad; the others a banner along the bottom. Banners are the standard 320×50 size. “No ad” turns a place off.</p>
      <table class="w-full">
        <thead><tr class="text-left text-[11px] uppercase tracking-widest text-zinc-500">
          <th class="pb-2 font-semibold">Screen</th><th class="pb-2 font-semibold">Place</th><th class="pb-2 font-semibold">Ad</th>
        </tr></thead>
        <tbody>${placeRows}</tbody>
      </table>
      <div class="grid sm:grid-cols-2 gap-4 mt-5">
        <label class="block text-sm">Home news: the ad comes after story
          <input name="newsAfter" value="${esc(s.newsAfter)}" inputmode="numeric" class="${INPUT} mt-1${flag('newsAfter')}" /></label>
        <label class="block text-sm">Orders: the ad comes after order
          <input name="ordersAfter" value="${esc(s.ordersAfter)}" inputmode="numeric" class="${INPUT} mt-1${flag('ordersAfter')}" /></label>
        <label class="block text-sm">News story: an ad after every … paragraphs (${LIMITS.storyEvery.min}–${LIMITS.storyEvery.max})
          <input name="storyEvery" value="${esc(s.storyEvery)}" inputmode="numeric" class="${INPUT} mt-1${flag('storyEvery')}" /></label>
        <label class="block text-sm">News story: at most … ads in a story (${LIMITS.storyMax.min}–${LIMITS.storyMax.max})
          <input name="storyMax" value="${esc(s.storyMax)}" inputmode="numeric" class="${INPUT} mt-1${flag('storyMax')}" /></label>
        <label class="block text-sm">All news: an ad after every … stories (${LIMITS.newsListEvery.min}–${LIMITS.newsListEvery.max})
          <input name="newsListEvery" value="${esc(s.newsListEvery)}" inputmode="numeric" class="${INPUT} mt-1${flag('newsListEvery')}" /></label>
      </div>
      <p class="text-xs text-zinc-500 mt-2">Story ads sit only between paragraphs and headings, never beside a picture, table or market widget, and never at the end of a story. All news ads sit only between stories: never last in the list, and never against the Official updates block.</p>
    </div>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
      <h2 class="font-bold mb-1">Rewarded ads: Trading Academy bonus</h2>
      <p class="text-xs text-zinc-500 mb-3">Pass a lesson’s quick quiz to earn a bonus, once per person per lesson; watch a rewarded ad to claim it. It goes into the cash balance as a bonus, so it never counts towards room or leaderboard returns.</p>
      <label class="block text-sm mb-2">Bonus per lesson (₹, 0 turns bonuses off)
        <input name="lessonBonus" value="${esc(s.rewards.lessonBonus)}" inputmode="numeric" class="${INPUT} mt-1 w-56${flag('lessonBonus')}" /></label>
      ${check('rewardedAds', s.rewards.rewardedAds, 'Claim with a rewarded ad', 'Off: bonuses are claimed with one tap, no ad.')}
      ${check('noAdFallback', s.rewards.noAdFallback, 'No ad available? Pay anyway', 'When no ad can be shown (none to fill, no connection to Google, ad blockers), people can still claim. Off: they try again later.')}
      ${check('retryWithAd', s.rewards.retryWithAd, 'Retry a failed quiz with a rewarded ad', 'Offer “Watch an ad to try again” after a wrong answer. Reading the lesson again always unlocks a retry for free.')}
      <div class="pt-4">
        <div class="text-sm font-medium mb-2">Who confirms the ad was watched</div>
        <label class="flex items-start gap-3 py-1.5 cursor-pointer"><input type="radio" name="verify" value="app" ${s.rewards.verify === 'app' ? 'checked' : ''} class="mt-1 accent-indigo-500" />
          <span class="text-sm">The app <span class="block text-xs text-zinc-500">Pays as soon as the app reports the reward. Works without any AdMob setup.</span></span></label>
        <label class="flex items-start gap-3 py-1.5 cursor-pointer"><input type="radio" name="verify" value="ssv" ${s.rewards.verify === 'ssv' ? 'checked' : ''} class="mt-1 accent-indigo-500" />
          <span class="text-sm">AdMob server-side verification <span class="block text-xs text-zinc-500">Pays only when Google’s signed callback confirms the ad, so a tampered app can’t claim. Needs the callback URL below on the rewarded ad unit.</span></span></label>
      </div>
      <div class="mt-4 rounded-xl border border-zinc-800 bg-zinc-950/60 p-4">
        <div class="text-[11px] uppercase tracking-widest text-zinc-500 font-semibold mb-1">Server-side verification callback URL</div>
        <input readonly value="${esc(o.ssvUrl)}" data-select-on-click class="${INPUT} font-mono text-xs" />
        <p class="text-xs text-zinc-500 mt-2">In AdMob: Apps › StockVirtue › Ad units › your rewarded unit › Advanced settings › Server-side verification. Paste the URL, verify it, save, then pick “AdMob server-side verification” above.</p>
        <div class="mt-3">Last callback: ${lastLine}</div>
        <div class="text-xs text-zinc-500 mt-2">Last 24 hours: ${o.tickets.issued} ads started · ${o.tickets.verified} confirmed by AdMob · ${o.tickets.paid} rewards paid.</div>
      </div>
      <div class="grid sm:grid-cols-3 gap-4 mt-5">
        ${statCard('Bonuses earned', String(o.bonuses.earned))}
        ${statCard('Bonuses claimed', String(o.bonuses.claimed), { sub: via || undefined, tint: 'from-emerald-500/30 to-emerald-500/5' })}
        ${statCard('Paid out', inr(o.bonuses.paidRupees, { compact: true }), { sub: 'virtual cash', tint: 'from-amber-500/30 to-amber-500/5' })}
      </div>
    </div>

    <div class="bg-zinc-900/60 border border-zinc-800 rounded-2xl p-6">
      <h2 class="font-bold mb-1">Screens without ads</h2>
      <p class="text-xs text-zinc-500 mb-2">Kept ad-free to stay within AdMob’s policies.</p>
      <ul>${noAds}</ul>
    </div>

    <div class="sticky bottom-0 py-4 bg-zinc-950/90 backdrop-blur border-t border-zinc-800 flex items-center gap-3">
      <button type="submit" class="bg-indigo-500 hover:bg-indigo-400 transition text-white font-bold text-sm px-5 py-2.5 rounded-lg">Save ad settings</button>
      <span class="text-xs text-zinc-500">Saved settings reach phones within a few minutes.</span>
    </div>
  </form>
  ${PAGE_SCRIPT}`;
}
