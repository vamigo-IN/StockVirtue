import { Prisma, UserStatus } from '@prisma/client';

/**
 * How far someone got with signing up. Worked out from the account each
 * time, never stored. The admin console's Users page filters by it, emails
 * reminders for it and deletes empty accounts with it:
 *
 * - `unverified`: started an email sign-up and never entered the emailed
 *   code. The app signs nobody in before the code, so they never have.
 * - `incomplete`: signs in (a confirmed email, a phone number or Google), but
 *   the profile still lacks a real name, an email or a mobile number: what
 *   the app's "Complete your profile" screen asks for.
 * - `no-contact`: no email and no phone number. Almost always an email
 *   sign-up that was never confirmed, whose address was later released to
 *   its rightful owner (UsersService.releaseUnverifiedAlias): nobody can
 *   sign in to it any more.
 * - `complete`: a real name, an email and a mobile number.
 * - `deleted`: deleted at the person's request or for inactivity (DPDP
 *   Act): a locked copy kept for a year, then erased on its own.
 *
 * "empty" is a filter, not a stage: no-contact accounts that hold nothing
 * else either (never signed in, no Google or phone identity, no trades,
 * rooms, referrals or credits, not staff). They are the only accounts the
 * console deletes outright.
 */
export const SIGNUP_STAGES = [
  'unverified',
  'incomplete',
  'no-contact',
  'complete',
  'deleted',
] as const;
export type SignupStage = (typeof SIGNUP_STAGES)[number];

/** The Users page's filters, in its order. */
export const STAGE_FILTERS = [
  'all',
  'unverified',
  'incomplete',
  'no-contact',
  'empty',
  'deleted',
] as const;
export type StageFilter = (typeof STAGE_FILTERS)[number];

/** The stages a reminder email can help: the person can finish in the app. */
export const REMINDABLE_STAGES = ['unverified', 'incomplete'] as const;
export type RemindableStage = (typeof REMINDABLE_STAGES)[number];

/** Narrowing for request values ("?stage=…"). */
export function isStageFilter(v: unknown): v is StageFilter {
  return STAGE_FILTERS.includes(v as StageFilter);
}
export function isRemindable(v: unknown): v is RemindableStage {
  return REMINDABLE_STAGES.includes(v as RemindableStage);
}

/** The name every account gets until its owner sets one ("Trader-7QX2"). */
export const PLACEHOLDER_NAME = /^Trader-[A-Z0-9]{4}$/;

/** A name the person chose (not empty, not the placeholder). */
export function hasRealName(displayName: string | null | undefined): boolean {
  const name = displayName?.trim() ?? '';
  return name.length > 0 && !PLACEHOLDER_NAME.test(name);
}

/** The fields a profile needs before the app stops asking for more. */
export interface ProfileFields {
  displayName: string | null;
  emailAlias: string | null;
  phone: string | null;
}

/** A real name, an email and a mobile number (UsersService.isProfileComplete). */
export function profileComplete(u: ProfileFields): boolean {
  return hasRealName(u.displayName) && !!u.emailAlias && !!u.phone;
}

export interface StageFields extends ProfileFields {
  status: UserStatus;
  emailVerified: boolean;
  passwordHash: string | null;
}

/** Where this account stands (see SIGNUP_STAGES). Mirrors stageSql(). */
export function signupStage(u: StageFields): SignupStage {
  if (u.status === UserStatus.DELETED) return 'deleted';
  if (!u.emailAlias && !u.phone) return 'no-contact';
  if (u.emailAlias && !u.emailVerified && u.passwordHash) return 'unverified';
  return profileComplete(u) ? 'complete' : 'incomplete';
}

/** What an unfinished profile still needs, in the person's words. */
export function missingDetails(u: ProfileFields): string[] {
  const missing: string[] = [];
  if (!hasRealName(u.displayName)) missing.push('your name');
  if (!u.phone) missing.push('your mobile number');
  if (!u.emailAlias) missing.push('your email address');
  return missing;
}

/** "your name and your mobile number". */
export function listInWords(items: string[]): string {
  if (items.length <= 1) return items[0] ?? '';
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

// ── The same rules in SQL, on `users u` ────────────────────────────────

/** The placeholder test of hasRealName(), negated: no name of their own. */
const NO_REAL_NAME = Prisma.sql`(u."displayName" IS NULL OR u."displayName" ~ '^\\s*$' OR u."displayName" ~ '^\\s*Trader-[A-Z0-9]{4}\\s*$')`;
const NOT_DELETED = Prisma.sql`u.status <> 'DELETED'`;
const NO_CONTACT = Prisma.sql`(u."emailAlias" IS NULL AND u.phone IS NULL)`;
const UNVERIFIED = Prisma.sql`(u."emailAlias" IS NOT NULL AND u."emailVerified" = false AND u."passwordHash" IS NOT NULL)`;
const COMPLETE = Prisma.sql`(u."emailAlias" IS NOT NULL AND u.phone IS NOT NULL AND NOT ${NO_REAL_NAME})`;

/**
 * Nothing but the row: never signed in, no identity left and nothing that
 * belongs to it elsewhere. Mirrors EMPTY_ACCOUNT (the delete's own check).
 */
const EMPTY = Prisma.sql`(${NO_CONTACT}
  AND u."firebaseUid" IS NULL
  AND u."lastLoginAt" IS NULL
  AND NOT EXISTS (SELECT 1 FROM orders o WHERE o."userId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM positions p WHERE p."userId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM rooms r WHERE r."ownerId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM room_members m WHERE m."userId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM wallet_credits c WHERE c."userId" = u.id)
  AND NOT EXISTS (SELECT 1 FROM users x WHERE x."referredById" = u.id)
  AND NOT EXISTS (SELECT 1 FROM staff_profiles s WHERE s."userId" = u.id))`;

/** The filter as a condition on `users u` (true for "all"). */
/**
 * Accounts at a stage. People only: a hosted tournament's trading accounts
 * (users rows with "accountOfId" set) are never listed, counted, reminded or
 * deleted from the Users page.
 */
export function stageSql(filter: StageFilter): Prisma.Sql {
  return Prisma.sql`(u."accountOfId" IS NULL AND ${stageOnlySql(filter)})`;
}

function stageOnlySql(filter: StageFilter): Prisma.Sql {
  switch (filter) {
    case 'all':
      return Prisma.sql`true`;
    case 'deleted':
      return Prisma.sql`u.status = 'DELETED'`;
    case 'no-contact':
      return Prisma.sql`(${NOT_DELETED} AND ${NO_CONTACT})`;
    case 'empty':
      return Prisma.sql`(${NOT_DELETED} AND ${EMPTY})`;
    case 'unverified':
      return Prisma.sql`(${NOT_DELETED} AND ${UNVERIFIED})`;
    case 'incomplete':
      return Prisma.sql`(${NOT_DELETED} AND NOT ${NO_CONTACT} AND NOT ${UNVERIFIED} AND NOT ${COMPLETE})`;
  }
}

/**
 * The delete's own check, in the same statement as the delete: an account
 * that gained anything since the page was shown is left alone.
 */
export const EMPTY_ACCOUNT: Prisma.UserWhereInput = {
  status: { not: UserStatus.DELETED },
  accountOfId: null,
  tournamentEntries: { none: {} },
  emailAlias: null,
  phone: null,
  firebaseUid: null,
  lastLoginAt: null,
  orders: { none: {} },
  positions: { none: {} },
  ownedRooms: { none: {} },
  roomMemberships: { none: {} },
  walletCredits: { none: {} },
  referrals: { none: {} },
  staffProfile: { is: null },
};
