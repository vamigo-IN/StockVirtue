import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { MarketCalendarEntry, Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import {
  addDays,
  CalendarEntryKind,
  calendarView,
  hhmm,
  istDate,
  isValidYmd,
  MARKET_SEGMENTS,
  MarketSegment,
  NSE_HOLIDAYS_PAGE,
  parseHhmm,
  SEGMENT_INFO,
} from '../common/market-calendar';
import { nseHolidayMasterUrl } from '../market/exchange-calendar';
import {
  HolidaysService,
  missingYear,
  SyncResult,
} from '../market/holidays.service';
import { PrismaService } from '../prisma/prisma.service';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import { CalendarEntryDto } from './market-calendar.dto';
import { MarketCache } from './market-cache';
import { MarketClock } from './market-clock';

/** An entry as the portal sends it, checked and tidied. */
export interface EntryData {
  date: string;
  kind: CalendarEntryKind;
  segments: MarketSegment[];
  name: string;
  note: string | null;
  opensAt: number | null;
  closesAt: number | null;
  source: string | null;
  sourceUrl: string | null;
}

const KIND_LABEL: Record<CalendarEntryKind, string> = {
  SPECIAL_SESSION: 'special session',
  HOLIDAY: 'holiday',
  TRADING_DAY: 'trading day',
};

/** NSE's sync may be asked for at most this often from the portal. */
const SYNC_GAP_MS = 60_000;

const bad = (message: string) => new BadRequestException(message);

/**
 * Checks an entry: a real date from a year back to two years ahead, a name,
 * one or more markets, and times only on a special session (both or neither:
 * none means the timings are still to be announced).
 */
export function normaliseEntry(dto: CalendarEntryDto, today: string): EntryData {
  if (!isValidYmd(dto.date)) throw bad('That date doesn’t exist.');
  if (dto.date < addDays(today, -366) || dto.date > addDays(today, 731)) {
    throw bad('Choose a date from a year back to two years ahead.');
  }
  const name = dto.name.trim().replace(/\s+/g, ' ');
  if (!name) throw bad('Give the entry a name, such as "Muhurat trading".');
  const segments = MARKET_SEGMENTS.filter((s) => dto.segments.includes(s));
  if (segments.length === 0) throw bad('Choose at least one market.');
  const opensAt = dto.opensAt ? parseHhmm(dto.opensAt) : null;
  const closesAt = dto.closesAt ? parseHhmm(dto.closesAt) : null;
  if (dto.kind === 'SPECIAL_SESSION') {
    if ((opensAt === null) !== (closesAt === null)) {
      throw bad(
        'Give both the opening and the closing time, or neither while the timings are still to be announced.',
      );
    }
    if (opensAt !== null && closesAt !== null && closesAt <= opensAt) {
      throw bad('The session has to close after it opens.');
    }
  } else if (opensAt !== null || closesAt !== null) {
    throw bad(
      'Only a special session has times. A holiday is closed all day, and a trading day keeps the regular hours.',
    );
  }
  const text = (v?: string | null) => v?.trim().replace(/\s+/g, ' ') || null;
  return {
    date: dto.date,
    kind: dto.kind,
    segments,
    name,
    note: text(dto.note),
    opensAt,
    closesAt,
    source: text(dto.source),
    sourceUrl: dto.sourceUrl?.trim() || null,
  };
}

/** A stored entry for the portal (times as "HH:MM", IST). */
export function entryView(row: MarketCalendarEntry) {
  return {
    id: row.id,
    date: row.date.toISOString().slice(0, 10),
    kind: row.kind,
    segments: row.segments,
    name: row.name,
    note: row.note,
    opensAt: row.opensAt === null ? null : hhmm(row.opensAt),
    closesAt: row.closesAt === null ? null : hhmm(row.closesAt),
    timingsTba: row.kind === 'SPECIAL_SESSION' && row.opensAt === null,
    source: row.source,
    sourceUrl: row.sourceUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const dbDate = (ymd: string) => new Date(`${ymd}T00:00:00Z`);

/**
 * The portal's Market calendar (market.configure): the exchanges' synced
 * holidays with their source, and the special sessions and overrides the
 * owner keeps. Every change is audited, reloads the calendar at once and
 * refreshes the website's market pages.
 */
@Injectable()
export class MarketCalendarService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly holidays: HolidaysService,
    private readonly cache: MarketCache,
    private readonly clock: MarketClock,
  ) {}

  async overview() {
    const now = this.clock.now();
    const today = istDate(now);
    const year = Number(today.slice(0, 4));
    const { exchange } = this.holidays.inputs();
    const missing = missingYear(exchange, now);
    const view = calendarView(this.holidays.calendar(), now, 12);
    const rows = await this.prisma.marketCalendarEntry.findMany({
      where: { date: { gte: dbDate(addDays(today, -90)) } },
      orderBy: [{ date: 'asc' }, { createdAt: 'asc' }],
    });
    return {
      today,
      synced: {
        source: exchange.source,
        fetchedAt: exchange.fetchedAt,
        checkedAt: exchange.checkedAt,
        url: NSE_HOLIDAYS_PAGE,
        /** NSE's JSON for the missing year (else this year), for saving from
         * a browser and importing here. */
        dataUrl: nseHolidayMasterUrl(missing ?? year),
        /** Why the last fetch failed; null after a good one. */
        lastError: exchange.lastError,
        /** The years NSE's list has been read for. */
        years: exchange.nseYears,
        /** The year the API will fetch NSE's list for, or null if none is due. */
        missingYear: missing,
        holidays: exchange.holidays
          .filter((h) => {
            const y = Number(h.date.slice(0, 4));
            return y === year || y === year + 1;
          })
          .map((h) => ({
            date: h.date,
            segment: h.segment,
            name: h.name,
            ...(h.segment === 'MCX'
              ? { morning: !!h.morning, evening: !!h.evening }
              : {}),
          })),
        specials: exchange.specials
          .filter((s) => s.date >= addDays(today, -90))
          .map((s) => ({
            date: s.date,
            segments: s.segments,
            name: s.name,
            note: s.note,
            source: s.source,
            sourceUrl: s.sourceUrl,
          })),
      },
      entries: rows.map(entryView),
      regular: view.segments,
      upcoming: view.events,
    };
  }

  async create(actor: StaffPrincipal, dto: CalendarEntryDto, client: ClientInfo) {
    const data = normaliseEntry(dto, istDate(this.clock.now()));
    await this.assertNoClash(data);
    const row = await this.prisma.$transaction(async (tx) => {
      // The staff profile's id (a UUID), like every other portal table: the
      // user id is a cuid, which the UUID columns refuse.
      const created = await tx.marketCalendarEntry.create({
        data: {
          ...data,
          date: dbDate(data.date),
          createdById: actor.staffId,
          updatedById: actor.staffId,
        },
      });
      await this.log(tx, actor, 'market.calendar.create', created.id, client, undefined, logged(created));
      return created;
    });
    await this.changed('market calendar entry added');
    return entryView(row);
  }

  async update(
    actor: StaffPrincipal,
    id: string,
    dto: CalendarEntryDto,
    client: ClientInfo,
  ) {
    const before = await this.find(id);
    const data = normaliseEntry(dto, istDate(this.clock.now()));
    await this.assertNoClash(data, id);
    const row = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.marketCalendarEntry.update({
        where: { id },
        data: { ...data, date: dbDate(data.date), updatedById: actor.staffId },
      });
      await this.log(tx, actor, 'market.calendar.update', id, client, logged(before), logged(updated));
      return updated;
    });
    await this.changed('market calendar entry changed');
    return entryView(row);
  }

  async remove(actor: StaffPrincipal, id: string, client: ClientInfo) {
    const before = await this.find(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.marketCalendarEntry.delete({ where: { id } });
      await this.log(tx, actor, 'market.calendar.delete', id, client, logged(before));
    });
    await this.changed('market calendar entry removed');
  }

  /** Re-pulls NSE's holiday list now (at most once a minute). */
  async sync(actor: StaffPrincipal, client: ClientInfo): Promise<SyncResult> {
    const { exchange } = this.holidays.inputs();
    const last = exchange.checkedAt ? Date.parse(exchange.checkedAt) : 0;
    if (Date.now() - last < SYNC_GAP_MS) {
      return {
        ok: exchange.source === 'nse',
        source: exchange.source,
        fetchedAt: exchange.fetchedAt,
        checkedAt: exchange.checkedAt,
        holidays: exchange.holidays.length,
        message: 'The list was checked less than a minute ago. Try again shortly.',
      };
    }
    const result = await this.holidays.syncExchange();
    await this.audit.record({
      actor: { userId: actor.userId, email: actor.email },
      action: 'market.calendar.sync',
      entityType: 'MarketCalendarEntry',
      after: { ok: result.ok, source: result.source, holidays: result.holidays },
      ...client,
    });
    if (result.ok) await this.cache.invalidate('market holidays synced');
    return result;
  }

  /// NSE's holiday list as the owner saved it from NSE's site, for when NSE
  /// refuses the server's own request. Checked and saved like a fetch.
  async importList(
    actor: StaffPrincipal,
    list: unknown,
    client: ClientInfo,
  ): Promise<SyncResult> {
    const result = await this.holidays.importNseList(list);
    await this.audit.record({
      actor: { userId: actor.userId, email: actor.email },
      action: 'market.calendar.import',
      entityType: 'MarketCalendarEntry',
      after: {
        ok: result.ok,
        source: result.source,
        holidays: result.holidays,
      },
      ...client,
    });
    if (result.ok) await this.cache.invalidate('market holidays imported');
    return result;
  }

  private async find(id: string) {
    const row = await this.prisma.marketCalendarEntry.findUnique({ where: { id } });
    if (!row) throw new NotFoundException('That calendar entry no longer exists.');
    return row;
  }

  /// A holiday or a trading day decides the whole day for its markets, so it
  /// can't share a date and a market with any other entry; special sessions
  /// may (two windows on one day).
  private async assertNoClash(data: EntryData, exceptId?: string) {
    const others = await this.prisma.marketCalendarEntry.findMany({
      where: {
        date: dbDate(data.date),
        ...(exceptId ? { id: { not: exceptId } } : {}),
      },
    });
    for (const o of others) {
      const shared = o.segments.filter((s) => data.segments.includes(s));
      if (shared.length === 0) continue;
      if (data.kind === 'SPECIAL_SESSION' && o.kind === 'SPECIAL_SESSION') continue;
      throw new ConflictException(
        `“${o.name}” (a ${KIND_LABEL[o.kind]}) already covers ${shared
          .map((s) => SEGMENT_INFO[s].name)
          .join(', ')} on ${data.date}. Edit that entry instead.`,
      );
    }
  }

  private async changed(reason: string) {
    await this.holidays.reloadEntries();
    await this.cache.invalidate(reason);
  }

  private log(
    tx: Prisma.TransactionClient,
    actor: StaffPrincipal,
    action: string,
    entityId: string,
    client: ClientInfo,
    before?: Prisma.InputJsonValue,
    after?: Prisma.InputJsonValue,
  ) {
    return this.audit.record(
      {
        actor: { userId: actor.userId, email: actor.email },
        action,
        entityType: 'MarketCalendarEntry',
        entityId,
        ...(before ? { before } : {}),
        ...(after ? { after } : {}),
        ...client,
      },
      tx,
    );
  }
}

function logged(row: MarketCalendarEntry): Prisma.InputJsonValue {
  const v = entryView(row);
  return {
    date: v.date,
    kind: v.kind,
    segments: v.segments,
    name: v.name,
    note: v.note,
    opensAt: v.opensAt,
    closesAt: v.closesAt,
    source: v.source,
    sourceUrl: v.sourceUrl,
  };
}
