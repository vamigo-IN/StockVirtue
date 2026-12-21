import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, Tournament } from '@prisma/client';
import { paiseToRupees } from '../common/money';
import { uniqueViolationTargets } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { showCertificateCode } from './certificate-rules';
import { OrganizerProfileService } from './organizer-profile.service';
import { TournamentCertificatesService } from './tournament-certificates.service';
import { TournamentNoticesService } from './tournament-notices.service';
import {
  istText,
  parseSettings,
  phaseOf,
  randomTournamentCode,
  rankStandings,
  type EntryStatus,
  type SettingsProblem,
  type TournamentSettings,
} from './tournament-rules';
import { round2, type Standings } from './tournament-view';
import { TournamentsService } from './tournaments.service';

/** A reason the organizer gives (cancelling, removing someone). */
function reasonOf(
  raw: unknown,
  min: number,
  max: number,
  what: string,
): string {
  const reason = typeof raw === 'string' ? raw.trim() : '';
  if (reason.length < min) {
    throw new BadRequestException(`Say why you’re ${what} (people are told).`);
  }
  if (reason.length > max) {
    throw new BadRequestException(`Keep the reason under ${max} characters.`);
  }
  return reason;
}

function settingsError(problems: SettingsProblem[]): BadRequestException {
  return new BadRequestException({ message: problems[0].message, problems });
}

/**
 * An organizer's tournaments, from the organizer portal: create, change,
 * delete before the start, cancel while live, remove or restore
 * participants, and the standings as CSV. The admin console cancels
 * through here too.
 */
@Injectable()
export class OrganizerTournamentsService {
  private readonly logger = new Logger(OrganizerTournamentsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tournaments: TournamentsService,
    private readonly notices: TournamentNoticesService,
    private readonly profile: OrganizerProfileService,
    private readonly certificates: TournamentCertificatesService,
  ) {}

  async list(organizerId: string) {
    const [organizer, rows] = await Promise.all([
      this.approved(organizerId),
      this.prisma.tournament.findMany({
        where: { organizerId },
        orderBy: { startsAt: 'desc' },
        include: {
          _count: { select: { entries: { where: { status: 'ACTIVE' } } } },
        },
      }),
    ]);
    const now = new Date();
    const running = rows.filter(
      (t) => t.status === 'ACTIVE' && t.endsAt > now,
    ).length;
    return {
      limits: {
        maxActiveTournaments: organizer.maxActiveTournaments,
        maxParticipants: organizer.maxParticipants,
        running,
      },
      tournaments: rows.map((t) => ({
        id: t.id,
        code: t.code,
        name: t.name,
        isPublic: t.isPublic,
        unpublished: t.unpublishedAt !== null,
        phase: phaseOf(t, now),
        capital: paiseToRupees(t.capitalP),
        startsAt: t.startsAt.toISOString(),
        endsAt: t.endsAt.toISOString(),
        participants: t._count.entries,
        maxParticipants: t.maxParticipants,
      })),
    };
  }

  async create(organizerId: string, body: Record<string, unknown>) {
    const organizer = await this.approved(organizerId);
    const now = new Date();
    const running = await this.prisma.tournament.count({
      where: { organizerId, status: 'ACTIVE', endsAt: { gt: now } },
    });
    if (running >= organizer.maxActiveTournaments) {
      throw new BadRequestException(
        `Your account can run ${organizer.maxActiveTournaments} tournament${organizer.maxActiveTournaments === 1 ? '' : 's'} at a time. Create the next one when one ends, or write to us for more.`,
      );
    }
    const { settings, problems } = parseSettings(body, {
      now,
      maxParticipantsLimit: organizer.maxParticipants,
    });
    if (problems.length) throw settingsError(problems);
    if (settings.code) await this.assertCodeFree(settings.code);
    for (let attempt = 0; attempt < 5; attempt++) {
      const code = settings.code ?? randomTournamentCode();
      try {
        const t = await this.prisma.tournament.create({
          data: { organizerId, ...this.data(settings), code },
        });
        this.profile.refreshSite('tournament created');
        return this.detail(organizerId, t.id);
      } catch (err) {
        if (!isCodeTaken(err)) throw err;
        if (settings.code) throw codeTaken();
      }
    }
    throw new BadRequestException('Couldn’t make a join code. Try again.');
  }

  /** The tournament, what can still change, and everyone's standing. */
  async detail(organizerId: string, id: string) {
    const t = await this.owned(organizerId, id);
    const standings = await this.tournaments.standings(t);
    return this.view(t, standings);
  }

  /** Any tournament, as its organizer sees it (the admin console). */
  async adminDetail(id: string) {
    const t = /^[0-9a-f-]{36}$/i.test(id)
      ? await this.prisma.tournament.findUnique({
          where: { id },
          include: {
            organizer: {
              select: { id: true, orgName: true, email: true, status: true },
            },
          },
        })
      : null;
    if (!t) return null;
    const { organizer, ...row } = t;
    const standings = await this.tournaments.standings(row);
    return { organizer, ...(await this.view(row, standings)) };
  }

  async update(organizerId: string, id: string, body: Record<string, unknown>) {
    const organizer = await this.approved(organizerId);
    const t = await this.owned(organizerId, id);
    const participants = await this.prisma.tournamentEntry.count({
      where: { tournamentId: id, status: 'ACTIVE' },
    });
    const { settings, problems } = parseSettings(body, {
      now: new Date(),
      maxParticipantsLimit: Math.max(
        organizer.maxParticipants,
        t.maxParticipants,
      ),
      current: { ...settingsOf(t), status: t.status },
      participants,
    });
    if (problems.length) throw settingsError(problems);
    const code = settings.code ?? t.code;
    if (code !== t.code) await this.assertCodeFree(code);
    const capitalChanged = settings.capitalP !== t.capitalP;
    try {
      await this.prisma.$transaction(async (tx) => {
        // Joins take the same lock: one that waits reads the new capital.
        await tx.$executeRaw`SELECT 1 FROM "tournaments" WHERE id = ${id}::uuid FOR UPDATE`;
        await tx.tournament.update({
          where: { id },
          data: { ...this.data(settings), code },
        });
        if (capitalChanged) {
          // Only before the start (parseSettings locks it after), when no
          // account has traded: each holds exactly the capital.
          const accounts = await tx.tournamentEntry.findMany({
            where: { tournamentId: id },
            select: { accountId: true },
          });
          await tx.wallet.updateMany({
            where: { userId: { in: accounts.map((a) => a.accountId) } },
            data: { balanceP: settings.capitalP },
          });
        }
      });
    } catch (err) {
      if (isCodeTaken(err)) throw codeTaken();
      throw err;
    }
    this.tournaments.forget(id);
    this.profile.refreshSite('tournament changed');
    const changes = changeNotes(t, settings);
    if (changes.length) {
      const people = await this.notices.people(id);
      this.notices.tellAll(
        id,
        people,
        `${settings.name} was updated`,
        `The organizer changed it: ${changes.join('; ')}.`,
      );
    }
    return this.detail(organizerId, id);
  }

  /**
   * The organizer deletes a tournament that hasn't started. Once it has
   * started they can only cancel it, so the record stays.
   */
  async remove(organizerId: string, id: string) {
    const t = await this.owned(organizerId, id);
    if (
      new Date() >= t.startsAt ||
      !(await this.deleteTournament(
        t,
        'Its organizer called it off before it started.',
      ))
    ) {
      throw new BadRequestException(
        'It has started, so it can’t be deleted. Cancel it instead.',
      );
    }
    return { ok: true };
  }

  /**
   * Deletes a tournament with everyone's entry and account, and tells the
   * people in it (organizer or admin). Only while there is no result to
   * lose: before it starts, when nobody has traded in it yet, or when
   * nobody ever joined. Otherwise nothing changes and the answer is false.
   */
  async deleteTournament(
    t: Pick<Tournament, 'id' | 'name'>,
    told: string,
  ): Promise<boolean> {
    const people = await this.prisma.$transaction(
      async (tx) => {
        // Joining takes the same lock, so nobody's account is left behind.
        await tx.$executeRaw`SELECT 1 FROM "tournaments" WHERE id = ${t.id}::uuid FOR UPDATE`;
        const now = await tx.tournament.findUnique({
          where: { id: t.id },
          select: {
            startsAt: true,
            entries: {
              select: { userId: true, accountId: true, status: true },
            },
          },
        });
        if (!now) return null;
        if (now.entries.length > 0 && new Date() >= now.startsAt) return null;
        await tx.user.deleteMany({
          where: {
            id: { in: now.entries.map((e) => e.accountId) },
            accountOfId: { not: null },
          },
        });
        await tx.tournament.delete({ where: { id: t.id } });
        return now.entries
          .filter((e) => e.status === 'ACTIVE')
          .map((e) => e.userId);
      },
      // Thousands of accounts, each with its own rows.
      { timeout: 60_000 },
    );
    if (!people) return false;
    this.tournaments.forget(t.id);
    this.profile.refreshSite('tournament deleted');
    this.notices.tellAll(t.id, people, `${t.name} was called off`, told);
    return true;
  }

  /** The organizer calls off their live tournament. */
  async cancel(organizerId: string, id: string, reasonRaw: unknown) {
    const t = await this.owned(organizerId, id);
    const phase = phaseOf(t);
    if (phase === 'upcoming') {
      throw new BadRequestException(
        'It hasn’t started yet: delete it instead (everyone in it is told).',
      );
    }
    if (phase !== 'live') {
      throw new BadRequestException(
        phase === 'cancelled' ? 'It’s already cancelled.' : 'It has ended.',
      );
    }
    const reason = reasonOf(reasonRaw, 5, 500, 'cancelling it');
    await this.cancelTournament(t, reason, 'organizer');
    return this.detail(organizerId, id);
  }

  /**
   * Calls a tournament off (organizer or admin): trading stops, pending
   * orders are cancelled, and everyone in it is told why.
   */
  async cancelTournament(
    t: Pick<Tournament, 'id' | 'name' | 'status'>,
    reason: string,
    by: 'organizer' | 'admin',
  ): Promise<void> {
    if (t.status === 'CANCELLED') return;
    const done = await this.prisma.tournament.updateMany({
      where: { id: t.id, status: 'ACTIVE' },
      data: {
        status: 'CANCELLED',
        cancelledAt: new Date(),
        cancelReason: reason,
      },
    });
    if (done.count === 0) return;
    const entries = await this.prisma.tournamentEntry.findMany({
      where: { tournamentId: t.id },
      select: { userId: true, accountId: true, status: true },
    });
    await this.tournaments.cancelPendingOrders(entries.map((e) => e.accountId));
    this.tournaments.forget(t.id);
    this.profile.refreshSite('tournament cancelled');
    this.notices.tellAll(
      t.id,
      entries.filter((e) => e.status === 'ACTIVE').map((e) => e.userId),
      `${t.name} was cancelled`,
      `${by === 'admin' ? 'StockVirtue' : 'Its organizer'} called it off: ${reason}`,
    );
  }

  /**
   * Removes a participant (with a reason they're told) or lets them back
   * in. After the end bell the final ranks are worked out again.
   */
  async setParticipant(
    organizerId: string,
    id: string,
    entryId: string,
    action: 'remove' | 'restore',
    reasonRaw?: unknown,
  ) {
    const t = await this.owned(organizerId, id);
    if (t.status === 'CANCELLED') {
      throw new BadRequestException('It was cancelled.');
    }
    const entry = await this.prisma.tournamentEntry.findFirst({
      where: { id: entryId, tournamentId: id },
      select: { id: true, userId: true, accountId: true, status: true },
    });
    if (!entry) throw new NotFoundException('That participant isn’t in it.');
    if (action === 'remove') {
      if (entry.status !== 'ACTIVE') {
        throw new BadRequestException('They’re no longer in the race.');
      }
      const reason = reasonOf(reasonRaw, 3, 300, 'removing them');
      await this.prisma.tournamentEntry.update({
        where: { id: entry.id },
        data: { status: 'REMOVED', removedReason: reason },
      });
      await this.tournaments.cancelPendingOrders([entry.accountId]);
      this.notices.tell(id, [
        {
          userId: entry.userId,
          title: `You were removed from ${t.name}`,
          body: `The organizer removed you: ${reason}`,
        },
      ]);
    } else {
      if (entry.status !== 'REMOVED') {
        throw new BadRequestException(
          'Only removed participants can be let back in.',
        );
      }
      await this.prisma.tournamentEntry.update({
        where: { id: entry.id },
        data: { status: 'ACTIVE', removedReason: null },
      });
      this.notices.tell(id, [
        {
          userId: entry.userId,
          title: `You're back in ${t.name}`,
          body: 'The organizer let you back in.',
        },
      ]);
    }
    if (t.finalizedAt) await this.rerankFinal(t);
    this.tournaments.forget(id);
    if (t.showStandings) this.profile.refreshSite('tournament participant');
    return this.detail(organizerId, id);
  }

  /** Everyone's standing as a spreadsheet. */
  async exportCsv(organizerId: string, id: string) {
    const t = await this.owned(organizerId, id);
    const { rows, frozen } = await this.tournaments.standings(t);
    const certificates = frozen
      ? await this.certificates.byEntry(id)
      : new Map<string, never>();
    const header = [
      'Rank',
      'Name',
      t.joinQuestion ?? 'Answer',
      'Status',
      'Return %',
      frozen ? 'Final value (₹)' : 'Value now (₹)',
      'Trades',
      t.minTrades > 0 ? `Made ${t.minTrades} trades` : 'Qualified',
      'Joined (IST)',
      'Removed because',
      ...(frozen ? ['Name on certificate', 'Certificate'] : []),
    ];
    const lines = [
      header,
      ...rows.map((r) => [
        r.rank === null ? '' : String(r.rank),
        r.name,
        r.answer ?? '',
        r.accountClosed ? 'Account closed' : statusText(r.status),
        round2(r.returnPct).toFixed(2),
        paiseToRupees(r.equityP).toFixed(2),
        String(r.trades),
        r.qualified ? 'Yes' : 'No',
        istText(r.joinedAt),
        r.removedReason ?? '',
        ...(frozen ? this.certificateCells(certificates.get(r.entryId)) : []),
      ]),
    ].map((cells) => cells.map(csvCell).join(','));
    const day = new Date().toISOString().slice(0, 10);
    const slug =
      t.name
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'tournament';
    return {
      filename: `${slug}-standings-${day}.csv`,
      // A byte-order mark, so Excel reads ₹ and names in UTF-8.
      csv: `\uFEFF${lines.join('\r\n')}\r\n`,
    };
  }

  // ─── Internals ────────────────────────────────────────────────────

  /** The name on someone's certificate and its link, for the spreadsheet. */
  private certificateCells(
    c: { code: string; holderName: string | null } | undefined,
  ): string[] {
    return c ? [c.holderName ?? '', this.certificates.url(c.code)] : ['', ''];
  }

  /** After a late removal: the stored final ranks, worked out again. */
  private async rerankFinal(t: Tournament): Promise<void> {
    const entries = await this.prisma.tournamentEntry.findMany({
      where: { tournamentId: t.id },
      select: {
        id: true,
        status: true,
        finalEquityP: true,
        finalTrades: true,
        user: { select: { status: true } },
      },
    });
    const ranked = rankStandings(
      entries.map((e) => ({
        entryId: e.id,
        status:
          e.user.status !== 'ACTIVE' && e.status === 'ACTIVE'
            ? 'LEFT'
            : e.status,
        equityP: e.finalEquityP ?? t.capitalP,
        trades: e.finalTrades ?? 0,
      })),
      t.capitalP,
      t.minTrades,
    );
    await this.prisma.$transaction(
      ranked.map((s) =>
        this.prisma.tournamentEntry.update({
          where: { id: s.entryId },
          data: { finalRank: s.rank },
        }),
      ),
    );
  }

  private certificateLink(
    c: { code: string; holderName: string | null } | undefined,
  ) {
    return c
      ? {
          code: showCertificateCode(c.code),
          url: this.certificates.url(c.code),
          name: c.holderName,
        }
      : null;
  }

  private async approved(organizerId: string) {
    const organizer = await this.prisma.organizer.findUnique({
      where: { id: organizerId },
    });
    if (!organizer || organizer.status !== 'APPROVED') {
      throw new ForbiddenException('Your organizer access is suspended.');
    }
    return organizer;
  }

  private async owned(organizerId: string, id: string): Promise<Tournament> {
    const t = await this.prisma.tournament.findUnique({ where: { id } });
    if (!t || t.organizerId !== organizerId) {
      throw new NotFoundException('Tournament not found.');
    }
    return t;
  }

  /** Not another tournament's code, nor a trading room's. */
  private async assertCodeFree(code: string): Promise<void> {
    const [tournament, room] = await Promise.all([
      this.prisma.tournament.findUnique({
        where: { code },
        select: { id: true },
      }),
      this.prisma.room.findUnique({ where: { code }, select: { id: true } }),
    ]);
    if (tournament || room) throw codeTaken();
  }

  private data(s: TournamentSettings) {
    return {
      name: s.name,
      description: s.description,
      rules: s.rules,
      prizes: s.prizes,
      isPublic: s.isPublic,
      capitalP: s.capitalP,
      startsAt: s.startsAt,
      endsAt: s.endsAt,
      joinUntil: s.joinUntil,
      maxParticipants: s.maxParticipants,
      segments: s.segments,
      minTrades: s.minTrades,
      joinQuestion: s.joinQuestion,
      showStandings: s.showStandings,
    } satisfies Prisma.TournamentUncheckedUpdateInput;
  }

  private async view(t: Tournament, standings: Standings) {
    const phase = phaseOf(t);
    const [organizer, certificates] = await Promise.all([
      this.prisma.organizer.findUniqueOrThrow({
        where: { id: t.organizerId },
        select: { id: true, slug: true, orgName: true, status: true },
      }),
      standings.frozen ? this.certificates.byEntry(t.id) : null,
    ]);
    const counts = { active: 0, left: 0, removed: 0 };
    for (const r of standings.rows) {
      if (r.status === 'ACTIVE') counts.active++;
      else if (r.status === 'LEFT') counts.left++;
      else counts.removed++;
    }
    return {
      tournament: {
        id: t.id,
        code: t.code,
        name: t.name,
        description: t.description,
        rules: t.rules,
        prizes: t.prizes,
        isPublic: t.isPublic,
        // Taken off the public list by StockVirtue, and why.
        unpublishedAt: t.unpublishedAt?.toISOString() ?? null,
        unpublishedReason: t.unpublishedReason,
        capital: paiseToRupees(t.capitalP),
        startsAt: t.startsAt.toISOString(),
        endsAt: t.endsAt.toISOString(),
        joinUntil: t.joinUntil.toISOString(),
        maxParticipants: t.maxParticipants,
        segments: t.segments,
        minTrades: t.minTrades,
        joinQuestion: t.joinQuestion,
        showStandings: t.showStandings,
        // Its page on the website (null while cancelled or unpublished).
        webUrl: await this.tournaments.webUrl({ ...t, organizer }),
        status: t.status,
        phase,
        cancelReason: t.cancelReason,
        cancelledAt: t.cancelledAt?.toISOString() ?? null,
        startedAt: t.startedAt?.toISOString() ?? null,
        finalizedAt: t.finalizedAt?.toISOString() ?? null,
        createdAt: t.createdAt.toISOString(),
      },
      canDelete: new Date() < t.startsAt,
      counts,
      standings: {
        frozen: standings.frozen,
        valuedAt: standings.valuedAt?.toISOString() ?? null,
        rows: standings.rows.map((r) => ({
          entryId: r.entryId,
          certificate: this.certificateLink(certificates?.get(r.entryId)),
          rank: r.rank,
          name: r.name,
          answer: r.answer,
          status: r.status,
          accountClosed: r.accountClosed,
          removedReason: r.removedReason,
          joinedAt: r.joinedAt.toISOString(),
          equity: paiseToRupees(r.equityP),
          returnPct: round2(r.returnPct),
          trades: r.trades,
          qualified: r.qualified,
        })),
      },
    };
  }
}

function settingsOf(t: Tournament): TournamentSettings {
  return {
    name: t.name,
    description: t.description,
    rules: t.rules,
    prizes: t.prizes,
    isPublic: t.isPublic,
    code: t.code,
    capitalP: t.capitalP,
    startsAt: t.startsAt,
    endsAt: t.endsAt,
    joinUntil: t.joinUntil,
    maxParticipants: t.maxParticipants,
    segments: t.segments as TournamentSettings['segments'],
    minTrades: t.minTrades,
    joinQuestion: t.joinQuestion,
    showStandings: t.showStandings,
  };
}

/** What participants are told changed: times, money, and what others see. */
function changeNotes(before: Tournament, after: TournamentSettings): string[] {
  const notes: string[] = [];
  if (before.startsAt.getTime() !== after.startsAt.getTime()) {
    notes.push(`it now starts ${istText(after.startsAt)} IST`);
  }
  if (before.endsAt.getTime() !== after.endsAt.getTime()) {
    notes.push(`it now ends ${istText(after.endsAt)} IST`);
  }
  if (before.capitalP !== after.capitalP) {
    notes.push(
      `everyone starts with ₹${paiseToRupees(after.capitalP).toLocaleString('en-IN')}`,
    );
  }
  if (before.rules !== after.rules) notes.push('the rules changed');
  if (after.showStandings && !before.showStandings) {
    notes.push(
      'the standings now show on stockvirtue.com, with first names and initials only',
    );
  }
  return notes;
}

function statusText(status: EntryStatus): string {
  return status === 'ACTIVE' ? 'In' : status === 'LEFT' ? 'Left' : 'Removed';
}

/**
 * One CSV cell: quoted when it must be, and a leading =, +, - or @ made
 * plain text, so a name can't run as a formula in a spreadsheet.
 */
function csvCell(value: string): string {
  let v = value;
  if (/^[=+\-@\t\r]/.test(v) && !/^-?\d+(\.\d+)?$/.test(v)) v = `'${v}`;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function isCodeTaken(err: unknown): boolean {
  const targets = uniqueViolationTargets(err);
  return targets.includes('tournaments_code_key') || targets.includes('code');
}

function codeTaken(): BadRequestException {
  return new BadRequestException({
    message: 'That join code is taken. Choose another.',
    problems: [
      { field: 'code', message: 'That join code is taken. Choose another.' },
    ],
  });
}
