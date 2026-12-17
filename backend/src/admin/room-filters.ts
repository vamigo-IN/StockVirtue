import { Prisma } from '@prisma/client';
import { likeEscape } from './user-filters';

/** The Rooms page's tabs. They overlap: a room can be in several. */
export const ROOM_TABS = [
  'all',
  'public',
  'private',
  'empty',
  'upcoming',
  'live',
  'ended',
  'unpublished',
] as const;
export type RoomTab = (typeof ROOM_TABS)[number];

/** What the Rooms page lists: a tab and a search. */
export interface RoomFilter {
  tab: RoomTab;
  /** Name, invite code, host or room ID; '' for every room. */
  q: string;
}

/** "Delete all" leaves rooms younger than this: people may still join. */
export const ABANDONED_DAYS = 7;

/** The filter in a request (query string or form), with safe defaults. */
export function roomFilterFrom(src: Record<string, unknown>): RoomFilter {
  const tab = ROOM_TABS.includes(src.tab as RoomTab)
    ? (src.tab as RoomTab)
    : 'all';
  const q = typeof src.q === 'string' ? src.q.trim().slice(0, 100) : '';
  return { tab, q };
}

/** The Rooms page's address for a filter (plus page, notice…). */
export function roomsQuery(
  f: RoomFilter,
  extra: Record<string, string | number> = {},
): string {
  const p = new URLSearchParams();
  if (f.tab !== 'all') p.set('tab', f.tab);
  if (f.q) p.set('q', f.q);
  for (const [k, v] of Object.entries(extra)) p.set(k, String(v));
  return p.toString();
}

/** Nobody is in the room but its host, as a condition on `rooms r`. */
export const ONLY_HOST = Prisma.sql`NOT EXISTS (
  SELECT 1 FROM room_members m
  WHERE m."roomId" = r.id AND m."userId" <> r."ownerId")`;

/** One tab as a condition on `rooms r`. */
export function roomTabSql(tab: RoomTab, now: Date): Prisma.Sql {
  switch (tab) {
    case 'all':
      return Prisma.sql`TRUE`;
    case 'public':
      // What the app's public list shows (see RoomsService.listPublic).
      return Prisma.sql`(r."isPublic" AND r."unpublishedAt" IS NULL AND (NOT r."isTournament" OR r."endsAt" > ${now}))`;
    case 'private':
      return Prisma.sql`NOT r."isPublic"`;
    case 'empty':
      return ONLY_HOST;
    case 'upcoming':
      return Prisma.sql`(r."isTournament" AND r."startsAt" > ${now})`;
    case 'live':
      return Prisma.sql`(r."isTournament" AND r."startsAt" <= ${now} AND r."endsAt" > ${now})`;
    case 'ended':
      return Prisma.sql`(r."isTournament" AND r."endsAt" <= ${now})`;
    case 'unpublished':
      return Prisma.sql`r."unpublishedAt" IS NOT NULL`;
  }
}

/** The whole filter, as a condition on `rooms r` joined to its host `h`. */
export function roomFilterSql(f: RoomFilter, now: Date): Prisma.Sql {
  const tab = roomTabSql(f.tab, now);
  if (!f.q) return tab;
  const like = `%${likeEscape(f.q)}%`;
  return Prisma.sql`${tab} AND (r.name ILIKE ${like}
    OR r.code = ${f.q.toUpperCase()}
    OR r.id = ${f.q}
    OR h.id = ${f.q}
    OR h."displayName" ILIKE ${like}
    OR h."emailAlias" ILIKE ${like}
    OR h.phone LIKE ${like})`;
}

/**
 * Rooms nobody joined that are likely given up on, as a condition on
 * `rooms r`: over a week old, and not a tournament that is still to start
 * (people can join it until then).
 */
export function abandonedSql(now: Date): Prisma.Sql {
  const before = new Date(now.getTime() - ABANDONED_DAYS * 86_400_000);
  return Prisma.sql`(${ONLY_HOST}
    AND r."createdAt" < ${before}
    AND NOT (r."isTournament" AND r."startsAt" > ${now}))`;
}
