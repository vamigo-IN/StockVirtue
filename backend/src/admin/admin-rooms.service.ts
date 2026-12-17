import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, UserStatus } from '@prisma/client';
import { isListed } from '../common/listing';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  type RoomPhase,
  roomPhase,
  RoomsService,
} from '../rooms/rooms.service';
import {
  abandonedSql,
  ONLY_HOST,
  ROOM_TABS,
  type RoomFilter,
  roomFilterSql,
  type RoomTab,
  roomTabSql,
} from './room-filters';

const PAGE_SIZE = 50;
/** Most rooms "delete all" removes in one go; press again for more. */
export const MAX_DELETE_ROOMS = 2000;
/** Notices sent at once (each may also push to phones). */
const TELL_AT_ONCE = 8;
/** Rooms a combined notice names before "and 4 more". */
const NAMES_IN_NOTICE = 5;

/** One row of the Rooms page. */
export interface RoomRow {
  id: string;
  code: string;
  name: string;
  description: string | null;
  /** The host's own choice. */
  isPublic: boolean;
  /** Taken off the public list by an admin. */
  unpublished: boolean;
  isTournament: boolean;
  phase: RoomPhase;
  members: number;
  /** Members besides the host. */
  others: number;
  maxMembers: number;
  host: { id: string; name: string };
  startsAt: string | null;
  endsAt: string | null;
  createdAt: string;
}

/** A room an action changed, as the audit log and the notices name it. */
export interface RoomChanged {
  id: string;
  code: string;
  name: string;
  hostId: string;
  hostName: string;
  /** People in it, the host included. */
  members: number;
}

const CHANGED = {
  id: true,
  code: true,
  name: true,
  isTournament: true,
  startsAt: true,
  ownerId: true,
  owner: { select: { displayName: true, status: true } },
  _count: { select: { members: true } },
} satisfies Prisma.RoomSelect;

type ChangedRow = Prisma.RoomGetPayload<{ select: typeof CHANGED }>;

interface Notice {
  userId: string;
  title: string;
  body: string;
  /** Also to the phone; otherwise the app's inbox only. */
  push: boolean;
}

/**
 * The admin console's Rooms page: every trading room and room tournament
 * people made in the app, with the actions on them.
 *
 * - Unpublish takes a room off the app's public list. It then works like a
 *   private room: its members keep it, and its code still lets people in.
 *   Publish undoes that; a room its host made private stays private.
 * - Delete removes the room for everyone in it. Rooms hold no money: each
 *   member trades their own wallet, so no balance, holding or order changes.
 *   Several at once only goes for rooms with nobody in them but the host;
 *   one that others are in is deleted from its own page, with a reason
 *   they're told.
 */
@Injectable()
export class AdminRoomsService {
  private readonly logger = new Logger(AdminRoomsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly rooms: RoomsService,
    private readonly notifications: NotificationsService,
  ) {}

  // ─── Looking ──────────────────────────────────────────────────────

  async list(filter: RoomFilter, pageAsked: number, now = new Date()) {
    const where = roomFilterSql(filter, now);
    const from = Prisma.sql`rooms r JOIN users h ON h.id = r."ownerId"`;
    const [[sums], counts] = await Promise.all([
      this.prisma.$queryRaw<{ total: number; abandoned: number }[]>`
        SELECT count(*)::int AS total,
          (count(*) FILTER (WHERE ${abandonedSql(now)}))::int AS abandoned
        FROM ${from} WHERE ${where}`,
      this.counts(now),
    ]);
    const total = sums?.total ?? 0;
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const page = Math.min(Math.max(1, pageAsked || 1), pages);
    const found = await this.prisma.$queryRaw<{ id: string; others: number }[]>`
      SELECT r.id, (
        SELECT count(*) FROM room_members m
        WHERE m."roomId" = r.id AND m."userId" <> r."ownerId")::int AS others
      FROM ${from} WHERE ${where}
      ORDER BY r."createdAt" DESC, r.id DESC
      LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`;
    const rooms = await this.prisma.room.findMany({
      where: { id: { in: found.map((f) => f.id) } },
      include: {
        owner: { select: { displayName: true } },
        _count: { select: { members: true } },
      },
    });
    const byId = new Map(rooms.map((r) => [r.id, r]));
    const rows: RoomRow[] = [];
    for (const { id, others } of found) {
      const r = byId.get(id);
      if (!r) continue; // deleted between the two reads
      rows.push({
        id,
        code: r.code,
        name: r.name,
        description: r.description,
        isPublic: r.isPublic,
        unpublished: r.unpublishedAt !== null,
        isTournament: r.isTournament,
        phase: roomPhase(r, now),
        members: r._count.members,
        others,
        maxMembers: r.maxMembers,
        host: { id: r.ownerId, name: nameOf(r.owner.displayName) },
        startsAt: r.startsAt?.toISOString() ?? null,
        endsAt: r.endsAt?.toISOString() ?? null,
        createdAt: r.createdAt.toISOString(),
      });
    }
    return {
      ...filter,
      page,
      pages,
      total,
      /** How many of these "delete all" would remove. */
      abandoned: sums?.abandoned ?? 0,
      counts,
      rows,
    };
  }

  /** How many rooms each tab has (without the search). */
  async counts(now = new Date()): Promise<Record<RoomTab, number>> {
    const columns = ROOM_TABS.map(
      (t) =>
        Prisma.sql`(count(*) FILTER (WHERE ${roomTabSql(t, now)}))::int AS ${Prisma.raw(`"${t}"`)}`,
    );
    const [row] = await this.prisma.$queryRaw<Record<RoomTab, number>[]>`
      SELECT ${Prisma.join(columns, ', ')} FROM rooms r`;
    return row;
  }

  /** One room with everyone in it and where they stand; null: no such room. */
  async find(id: string) {
    const room = await this.prisma.room.findUnique({
      where: { id },
      include: {
        owner: {
          select: {
            id: true,
            displayName: true,
            emailAlias: true,
            status: true,
          },
        },
        members: {
          include: { user: { select: { displayName: true } } },
          orderBy: { joinedAt: 'asc' },
        },
      },
    });
    if (!room) return null;
    // The page must open even while the members' holdings can't be priced.
    const standings = await this.rooms
      .standings(room, null)
      .catch((err: Error) => {
        this.logger.warn(`Standings of room ${id} unavailable: ${err.message}`);
        return null;
      });
    return {
      room: {
        id: room.id,
        code: room.code,
        name: room.name,
        description: room.description,
        isPublic: room.isPublic,
        listed: isListed(room),
        unpublishedAt: room.unpublishedAt?.toISOString() ?? null,
        unpublishedReason: room.unpublishedReason,
        unpublishedBy: room.unpublishedBy,
        isTournament: room.isTournament,
        phase: roomPhase(room, new Date()),
        startsAt: room.startsAt?.toISOString() ?? null,
        endsAt: room.endsAt?.toISOString() ?? null,
        maxMembers: room.maxMembers,
        createdAt: room.createdAt.toISOString(),
      },
      host: {
        id: room.owner.id,
        name: nameOf(room.owner.displayName),
        email: room.owner.emailAlias,
        status: room.owner.status,
      },
      others: room.members.filter((m) => m.userId !== room.ownerId).length,
      frozen: standings?.frozen ?? false,
      members:
        standings?.leaderboard.map((m) => ({
          userId: m.userId,
          name: m.displayName,
          isHost: m.isOwner,
          rank: m.rank,
          returnPct: m.returnPct,
          current: m.current,
          joinedAt: m.joinedAt,
        })) ??
        room.members.map((m) => ({
          userId: m.userId,
          name: nameOf(m.user.displayName),
          isHost: m.userId === room.ownerId,
          rank: null,
          returnPct: null,
          current: null,
          joinedAt: m.joinedAt.toISOString(),
        })),
    };
  }

  // ─── The public list ──────────────────────────────────────────────

  /**
   * Takes the public ones among these rooms off the app's public list and
   * tells their hosts. Returns the rooms it changed.
   */
  async unpublish(
    ids: string[],
    reason: string,
    by: string,
  ): Promise<RoomChanged[]> {
    const at = new Date();
    const rows = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.room.updateManyAndReturn({
        where: { id: { in: ids }, isPublic: true, unpublishedAt: null },
        data: {
          unpublishedAt: at,
          unpublishedReason: reason || null,
          unpublishedBy: by,
        },
        select: { id: true },
      });
      return tx.room.findMany({
        where: { id: { in: changed.map((r) => r.id) } },
        select: CHANGED,
      });
    });
    this.tellHosts(rows, (names, one) => {
      const codes = rows.some((r) => joinable(r, at))
        ? one
          ? ` People can still join with the code ${one.code}.`
          : ' People can still join with their codes.'
        : '';
      const why = reason ? `: ${lowerFirst(sentence(reason))}` : '.';
      return one
        ? {
            title: `“${one.name}” was taken off the public list`,
            body: `StockVirtue took your room off the app’s public list${why} It stays as it is for you and everyone in it.${codes}`,
          }
        : {
            title: `${names.count} of your rooms were taken off the public list`,
            body: `StockVirtue took ${names.text} off the app’s public list${why} They stay as they are for you and everyone in them.${codes}`,
          };
    });
    return rows.map(changedOf);
  }

  /**
   * Lists rooms again that an admin took off the public list, and tells
   * their hosts. One the host made private is never listed.
   */
  async publish(ids: string[]): Promise<RoomChanged[]> {
    const rows = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.room.updateManyAndReturn({
        where: { id: { in: ids }, unpublishedAt: { not: null } },
        data: {
          unpublishedAt: null,
          unpublishedReason: null,
          unpublishedBy: null,
        },
        select: { id: true },
      });
      return tx.room.findMany({
        where: { id: { in: changed.map((r) => r.id) } },
        select: CHANGED,
      });
    });
    this.tellHosts(rows, (names, one) =>
      one
        ? {
            title: `“${one.name}” is back on the public list`,
            body: 'StockVirtue put your room back on the app’s public list.',
          }
        : {
            title: `${names.count} of your rooms are back on the public list`,
            body: `StockVirtue put ${names.text} back on the app’s public list.`,
          },
    );
    return rows.map(changedOf);
  }

  // ─── Deleting ─────────────────────────────────────────────────────

  /** Deletes one room, whoever is in it, and tells them all why. */
  async remove(id: string, reason: string): Promise<RoomChanged> {
    const room = await this.prisma.$transaction(async (tx) => {
      // Joining takes the same lock, so nobody is missed below.
      await tx.$queryRaw`SELECT id FROM rooms WHERE id = ${id} FOR UPDATE`;
      const row = await tx.room.findUnique({
        where: { id },
        select: {
          ...CHANGED,
          members: {
            select: { userId: true, user: { select: { status: true } } },
          },
        },
      });
      if (row) await tx.room.delete({ where: { id } });
      return row;
    });
    if (!room) throw new NotFoundException('That room no longer exists.');
    const why = lowerFirst(sentence(reason));
    const others = room.members.some((m) => m.userId !== room.ownerId);
    this.tell(
      room.members
        .filter((m) => m.user.status === UserStatus.ACTIVE)
        .map((m) => ({
          userId: m.userId,
          title: `“${room.name}” was deleted`,
          body: `StockVirtue deleted ${m.userId === room.ownerId ? 'your room' : 'this room'}: ${why} Your wallet, holdings and orders aren’t affected.`,
          push: others,
        })),
    );
    return changedOf(room);
  }

  /**
   * Deletes those of these rooms that have nobody in them but the host, and
   * tells the hosts. Returns the rooms it deleted: one somebody has joined
   * stays.
   */
  async removeEmpty(ids: string[], reason = ''): Promise<RoomChanged[]> {
    if (ids.length === 0) return [];
    const list = Prisma.join(ids);
    const rows = await this.prisma.$transaction(
      async (tx) => {
        // Joining takes the same lock. Looked at again after it, so a person
        // who got in meanwhile keeps their room.
        await tx.$queryRaw`
          SELECT id FROM rooms WHERE id IN (${list}) ORDER BY id FOR UPDATE`;
        const empty = await tx.$queryRaw<{ id: string }[]>`
          SELECT r.id FROM rooms r WHERE r.id IN (${list}) AND ${ONLY_HOST}`;
        const where = { id: { in: empty.map((r) => r.id) } };
        const doomed = await tx.room.findMany({ where, select: CHANGED });
        await tx.room.deleteMany({ where });
        return doomed;
      },
      { timeout: 60_000 },
    );
    this.tellHosts(rows, (names, one) => {
      const why = reason
        ? lowerFirst(sentence(reason))
        : `nobody had joined ${one ? 'it' : 'them'}.`;
      const safe = 'Your wallet, holdings and orders aren’t affected.';
      return one
        ? {
            title: `“${one.name}” was deleted`,
            body: `StockVirtue deleted your room: ${why} ${safe}`,
          }
        : {
            title: `${names.count} of your rooms were deleted`,
            body: `StockVirtue deleted ${names.text}: ${why} ${safe}`,
          };
    });
    return rows.map(changedOf);
  }

  /**
   * Deletes every room the filter matches that nobody joined in its first
   * week (abandonedSql), oldest first, at most MAX_DELETE_ROOMS.
   */
  async removeAbandoned(
    filter: RoomFilter,
    reason = '',
    now = new Date(),
  ): Promise<RoomChanged[]> {
    const found = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT r.id FROM rooms r JOIN users h ON h.id = r."ownerId"
      WHERE ${roomFilterSql(filter, now)} AND ${abandonedSql(now)}
      ORDER BY r."createdAt" ASC
      LIMIT ${MAX_DELETE_ROOMS}`;
    return this.removeEmpty(
      found.map((r) => r.id),
      reason,
    );
  }

  // ─── Telling people ───────────────────────────────────────────────

  /**
   * One notice per host, however many of their rooms changed. It reaches
   * the phone only when other people are in one of them: an empty room
   * isn't worth a buzz.
   */
  private tellHosts(
    rows: ChangedRow[],
    write: (
      names: { count: number; text: string },
      one: ChangedRow | null,
    ) => { title: string; body: string },
  ): void {
    const byHost = new Map<string, ChangedRow[]>();
    for (const r of rows) {
      if (r.owner.status !== UserStatus.ACTIVE) continue;
      const list = byHost.get(r.ownerId);
      if (list) list.push(r);
      else byHost.set(r.ownerId, [r]);
    }
    this.tell(
      [...byHost].map(([userId, theirs]) => ({
        userId,
        ...write(
          {
            count: theirs.length,
            text: listNames(theirs.map((r) => r.name)),
          },
          theirs.length === 1 ? theirs[0] : null,
        ),
        push: theirs.some((r) => r._count.members > 1),
      })),
    );
  }

  /** In the background, a few at a time; one that fails is logged. */
  private tell(notices: Notice[]): void {
    let next = 0;
    const worker = async () => {
      while (next < notices.length) {
        const { userId, ...n } = notices[next++];
        try {
          await this.notifications.create(userId, { kind: 'room', ...n });
        } catch (err) {
          this.logger.warn(
            `Room notice to ${userId} failed: ${(err as Error).message}`,
          );
        }
      }
    };
    for (let i = 0; i < Math.min(TELL_AT_ONCE, notices.length); i++) {
      void worker();
    }
  }
}

function changedOf(r: ChangedRow): RoomChanged {
  return {
    id: r.id,
    code: r.code,
    name: r.name,
    hostId: r.ownerId,
    hostName: nameOf(r.owner.displayName),
    members: r._count.members,
  };
}

function nameOf(displayName: string | null): string {
  return displayName?.trim() || 'Trader';
}

/** Whether its code still lets people in (a tournament's stops at the start). */
function joinable(
  r: { isTournament: boolean; startsAt: Date | null },
  now: Date,
): boolean {
  return !r.isTournament || !r.startsAt || now < r.startsAt;
}

/** “A”, “B” and “C”; more than a few end in "and 4 more". */
export function listNames(names: string[]): string {
  const quoted = names.map((n) => `“${n}”`);
  if (quoted.length > NAMES_IN_NOTICE + 1) {
    return `${quoted.slice(0, NAMES_IN_NOTICE).join(', ')} and ${quoted.length - NAMES_IN_NOTICE} more`;
  }
  return quoted.length < 2
    ? (quoted[0] ?? '')
    : `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)}`;
}

/** A typed reason as the end of a sentence. */
function sentence(text: string): string {
  const t = text.trim();
  return /[.!?…]$/.test(t) ? t : `${t}.`;
}

/** "Nobody joined" after a colon; "IPO…" and "I…" keep their capital. */
function lowerFirst(text: string): string {
  return /^[A-Z][a-z]/.test(text)
    ? text[0].toLowerCase() + text.slice(1)
    : text;
}
