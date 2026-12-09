/**
 * The organizer portal's session cookie (stockvirtue.com/organizer). It holds
 * the opaque organizer session token, readable only by this Next.js server
 * (httpOnly), which forwards it to the API; the browser's JavaScript never
 * sees it. SameSite=Strict keeps other sites from riding on it, and in
 * production the __Host- prefix pins it to this exact host over HTTPS.
 * Separate from the newsroom's staff cookie: an organizer is not staff.
 */
const PROD = process.env.NODE_ENV === 'production';

export const ORGANIZER_COOKIE = PROD ? '__Host-sv_org' : 'sv_org';

export function sessionCookieOptions(expires: Date) {
  return {
    httpOnly: true,
    secure: PROD,
    sameSite: 'strict' as const,
    path: '/',
    expires,
  };
}

/** Codes the API sends when an organizer session can't be used any more. */
export const SESSION_END_CODES = [
  'organizer_session_required',
  'organizer_session_expired',
  'organizer_session_idle',
  'organizer_session_revoked',
  'organizer_suspended',
] as const;

export type SessionEndCode = (typeof SESSION_END_CODES)[number];

export function isSessionEnd(code: unknown): code is SessionEndCode {
  return (
    typeof code === 'string' &&
    (SESSION_END_CODES as readonly string[]).includes(code)
  );
}

/** What the sign-in page says after a session ended. */
export const SESSION_END_MESSAGES: Record<SessionEndCode, string> = {
  organizer_session_required: 'Sign in to the organizer portal to continue.',
  organizer_session_expired: 'Your session reached its time limit. Sign in again.',
  organizer_session_idle:
    'You were signed out after a period of inactivity. Sign in again.',
  organizer_session_revoked:
    'Your session was ended (a password change, or signing out elsewhere). Sign in again.',
  organizer_suspended:
    'Your organizer access is suspended. Write to us if you think this is a mistake.',
};

export const ORGANIZER_HOME = '/organizer/admin';

/** Only organizer dashboard paths may be a post-sign-in destination. */
export function safeNext(next: string | null | undefined): string {
  if (
    !next ||
    !next.startsWith(ORGANIZER_HOME) ||
    next.startsWith('//') ||
    next.includes('\\')
  ) {
    return ORGANIZER_HOME;
  }
  return next;
}
