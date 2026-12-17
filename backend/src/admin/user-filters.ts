import { Prisma } from '@prisma/client';
import {
  isRemindable,
  isStageFilter,
  stageSql,
  type StageFilter,
} from '../users/signup-stage';

/** The Users page's reminder filter: everyone, or by reminders had. */
export const REMINDER_FILTERS = ['any', 'never', 'sent'] as const;
export type ReminderFilter = (typeof REMINDER_FILTERS)[number];

export function isReminderFilter(v: unknown): v is ReminderFilter {
  return REMINDER_FILTERS.includes(v as ReminderFilter);
}

/** What the Users page lists: a stage, a search and a reminder filter. */
export interface UserFilter {
  stage: StageFilter;
  /** Name, phone, email, ID or referral code; '' for everyone. */
  q: string;
  /** Applies to the stages a reminder can help only. */
  reminded: ReminderFilter;
}

/** The filter in a request (query string or form), with safe defaults. */
export function userFilterFrom(src: Record<string, unknown>): UserFilter {
  const stage = isStageFilter(src.stage) ? src.stage : 'all';
  const q = typeof src.q === 'string' ? src.q.trim().slice(0, 100) : '';
  const reminded =
    isRemindable(stage) && isReminderFilter(src.reminded)
      ? src.reminded
      : 'any';
  return { stage, q, reminded };
}

/** The Users page's address for a filter (plus page, notice…). */
export function usersQuery(
  f: UserFilter,
  extra: Record<string, string | number> = {},
): string {
  const p = new URLSearchParams();
  if (f.stage !== 'all') p.set('stage', f.stage);
  if (f.q) p.set('q', f.q);
  if (f.reminded !== 'any') p.set('reminded', f.reminded);
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  return p.toString();
}

/** Ticked account ids from a form: one, many, or none; deduplicated. */
export function chosenIds(v: unknown): string[] {
  const raw = Array.isArray(v)
    ? v
    : v && typeof v === 'object'
      ? Object.values(v)
      : v === undefined
        ? []
        : [v];
  const ids = raw.filter(
    (x): x is string =>
      typeof x === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(x),
  );
  return [...new Set(ids)];
}

/** "1 account", "1,204 accounts". */
export function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-IN')} ${word}${n === 1 ? '' : 's'}`;
}

/** `%`, `_` and `\` match themselves in a LIKE pattern. */
export function likeEscape(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** The search box: part of a name, phone or email, or a whole ID or code. */
function searchSql(q: string): Prisma.Sql {
  const like = `%${likeEscape(q)}%`;
  return Prisma.sql`(u."displayName" ILIKE ${like}
    OR u.phone LIKE ${like}
    OR u."emailAlias" ILIKE ${like}
    OR u."referralCode" = ${q.toUpperCase()}
    OR u.id = ${q})`;
}

/** The whole filter as a condition on `users u`. */
export function userFilterSql(f: UserFilter): Prisma.Sql {
  const parts = [stageSql(f.stage)];
  if (f.q) parts.push(searchSql(f.q));
  if (isRemindable(f.stage) && f.reminded !== 'any') {
    const had = Prisma.sql`EXISTS (SELECT 1 FROM signup_reminders r WHERE r."userId" = u.id)`;
    parts.push(f.reminded === 'sent' ? had : Prisma.sql`NOT ${had}`);
  }
  return Prisma.join(parts, ' AND ');
}
