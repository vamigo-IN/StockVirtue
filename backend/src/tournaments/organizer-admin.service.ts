import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Organizer, OrganizerStatus, Prisma } from '@prisma/client';
import { LISTED } from '../common/listing';
import { AppConfig } from '../config/configuration';
import { escapeHtml, MailService } from '../mail/mail.service';
import { PrismaService } from '../prisma/prisma.service';
import { OrganizerAuthService } from './organizer-auth.service';
import {
  type LogoView,
  OrganizerProfileService,
} from './organizer-profile.service';
import { OrganizerTournamentsService } from './organizer-tournaments.service';
import { phaseOf, type TournamentPhase } from './tournament-rules';

/** What the platform admin may grant an organizer. */
export const ORGANIZER_LIMITS = {
  activeTournaments: { min: 1, max: 50 },
  participants: { min: 2, max: 10_000 },
  /** Shown to the organizer (why rejected or suspended). */
  decisionNote: 500,
  /** The admins' own note. */
  adminNote: 1000,
  /** Why a tournament was unpublished or deleted (the organizer is told). */
  listingNote: 300,
} as const;

export const ORGANIZER_STATUSES: OrganizerStatus[] = [
  'PENDING',
  'APPROVED',
  'REJECTED',
  'SUSPENDED',
];

/** Something the admin asked for that can't be done; the page says why. */
export class OrganizerActionError extends Error {}

export interface OrganizerLimitsInput {
  maxActiveTournaments: number;
  maxParticipants: number;
}

export interface OrganizerListRow {
  organizer: Organizer;
  tournaments: number;
  live: number;
}

export interface HostedTournamentRow {
  id: string;
  code: string;
  name: string;
  /** The organizer's own choice. */
  isPublic: boolean;
  /** Taken off the app's public list by an admin. */
  unpublished: boolean;
  capitalP: bigint;
  startsAt: Date;
  endsAt: Date;
  phase: TournamentPhase;
  participants: number;
  maxParticipants: number;
  organizer: { id: string; orgName: string };
}

/** A phase, or: nobody ever joined, unpublished by an admin, all of them. */
export type TournamentFilter =
  TournamentPhase | 'empty' | 'unpublished' | 'all';

/** A tournament an admin's action changed, for the audit log. */
export interface TournamentChanged {
  id: string;
  code: string;
  name: string;
  orgName: string;
  /** People in it now. */
  participants: number;
}

const CHANGED = {
  id: true,
  code: true,
  name: true,
  organizer: { select: { email: true, orgName: true, contactName: true } },
  _count: { select: { entries: { where: { status: 'ACTIVE' } } } },
} satisfies Prisma.TournamentSelect;

type ChangedRow = Prisma.TournamentGetPayload<{ select: typeof CHANGED }>;

/**
 * The admin console's side of organizers: reviewing applications
 * (approve with limits, or reject with a reason they're emailed),
 * suspending and restoring access, new password links, and the hosted
 * tournaments: taking one off the public list, calling one off, and deleting
 * one that has no results. The controller writes each to the audit log.
 */
@Injectable()
export class OrganizerAdminService {
  private readonly logger = new Logger(OrganizerAdminService.name);
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auth: OrganizerAuthService,
    private readonly hosted: OrganizerTournamentsService,
    private readonly profile: OrganizerProfileService,
    private readonly mail: MailService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.siteUrl = config
      .get('site', { infer: true })
      .publicUrl.replace(/\/+$/, '');
  }

  // ── Organizers ──────────────────────────────────────────────────────

  async counts(): Promise<Record<OrganizerStatus, number>> {
    const rows = await this.prisma.organizer.groupBy({
      by: ['status'],
      _count: { _all: true },
    });
    const out: Record<OrganizerStatus, number> = {
      PENDING: 0,
      APPROVED: 0,
      REJECTED: 0,
      SUSPENDED: 0,
    };
    for (const r of rows) out[r.status] = r._count._all;
    return out;
  }

  /** Waiting applications first (oldest first), then the rest by name. */
  async list(
    status: OrganizerStatus | null,
    q: string,
  ): Promise<OrganizerListRow[]> {
    const text = q.trim();
    const where: Prisma.OrganizerWhereInput = {
      ...(status ? { status } : {}),
      ...(text
        ? {
            OR: [
              { orgName: { contains: text, mode: 'insensitive' } },
              { email: { contains: text, mode: 'insensitive' } },
              { contactName: { contains: text, mode: 'insensitive' } },
              { city: { contains: text, mode: 'insensitive' } },
            ],
          }
        : {}),
    };
    const organizers = await this.prisma.organizer.findMany({
      where,
      orderBy:
        status === 'PENDING'
          ? [{ appliedAt: 'asc' }]
          : [{ status: 'asc' }, { orgName: 'asc' }],
      take: 500,
    });
    const ids = organizers.map((o) => o.id);
    const now = new Date();
    const [all, live] = ids.length
      ? await Promise.all([
          this.prisma.tournament.groupBy({
            by: ['organizerId'],
            where: { organizerId: { in: ids } },
            _count: { _all: true },
          }),
          this.prisma.tournament.groupBy({
            by: ['organizerId'],
            where: {
              organizerId: { in: ids },
              status: 'ACTIVE',
              endsAt: { gt: now },
            },
            _count: { _all: true },
          }),
        ])
      : [[], []];
    const allOf = new Map(all.map((r) => [r.organizerId, r._count._all]));
    const liveOf = new Map(live.map((r) => [r.organizerId, r._count._all]));
    return organizers.map((o) => ({
      organizer: o,
      tournaments: allOf.get(o.id) ?? 0,
      live: liveOf.get(o.id) ?? 0,
    }));
  }

  async find(id: string): Promise<{
    organizer: Organizer;
    tournaments: HostedTournamentRow[];
    logo: LogoView | null;
    /** Their page on the website (approved organizers only). */
    pageUrl: string | null;
  } | null> {
    if (!isUuid(id)) return null;
    const organizer = await this.prisma.organizer.findUnique({
      where: { id },
    });
    if (!organizer) return null;
    const tournaments = await this.tournamentRows({ organizerId: id }, 200);
    return {
      organizer,
      tournaments,
      logo: this.profile.logoOf(organizer),
      pageUrl:
        organizer.status === 'APPROVED'
          ? this.profile.pageUrl(await this.profile.slugOf(organizer))
          : null,
    };
  }

  /**
   * Takes an organizer's logo and/or the words about them off their page
   * (and the logo off certificates). They're emailed why, and can put up
   * others.
   */
  async clearPage(
    id: string,
    what: { logo: boolean; about: boolean },
    reason: string,
  ): Promise<Organizer> {
    const o = await this.must(id);
    const logo = what.logo && o.logoKey !== null;
    const about = what.about && o.publicAbout !== null;
    if (!logo && !about) {
      throw new OrganizerActionError('There’s nothing there to take away.');
    }
    await this.profile.clear(id, { logo, about });
    const gone =
      logo && about
        ? 'your logo and the words about you'
        : logo
          ? 'your logo'
          : 'the words about you';
    this.tell(
      o,
      'We changed your page on StockVirtue',
      'Your page was changed',
      [
        `We took ${gone} off your page on our website${logo ? ' and off certificates' : ''}.`,
        `<b>Why:</b> ${escapeHtml(reason)}`,
        'You can add new ones in the organizer portal. Reply to this email if you have questions.',
      ],
      `We took ${gone} off your page on our website${logo ? ' and off certificates' : ''}. Why: ${reason}. You can add new ones in the organizer portal: ${this.siteUrl}/organizer/admin/profile`,
      {
        label: 'Open your page',
        url: `${this.siteUrl}/organizer/admin/profile`,
      },
    );
    return o;
  }

  /**
   * Approves an application (or one rejected earlier) with its limits.
   * Without a password yet, they're emailed the link to choose one.
   */
  async approve(
    id: string,
    limits: OrganizerLimitsInput,
    adminEmail: string,
  ): Promise<Organizer> {
    const o = await this.must(id);
    if (o.status !== 'PENDING' && o.status !== 'REJECTED') {
      throw new OrganizerActionError(
        o.status === 'APPROVED'
          ? 'They’re already approved.'
          : 'They’re suspended: restore them instead.',
      );
    }
    const claimed = await this.prisma.organizer.updateMany({
      where: { id, status: o.status },
      data: {
        status: 'APPROVED',
        maxActiveTournaments: limits.maxActiveTournaments,
        maxParticipants: limits.maxParticipants,
        decisionNote: null,
        reviewedAt: new Date(),
        reviewedBy: adminEmail,
      },
    });
    if (claimed.count === 0) {
      throw new OrganizerActionError(
        'Someone else changed them meanwhile. Look again.',
      );
    }
    const saved = await this.must(id);
    await this.sendAccess(saved);
    return saved;
  }

  async reject(
    id: string,
    reason: string,
    adminEmail: string,
  ): Promise<Organizer> {
    const o = await this.must(id);
    if (o.status !== 'PENDING') {
      throw new OrganizerActionError(
        'Only an application waiting for review can be turned down.',
      );
    }
    const saved = await this.prisma.organizer.update({
      where: { id },
      data: {
        status: 'REJECTED',
        decisionNote: reason,
        reviewedAt: new Date(),
        reviewedBy: adminEmail,
      },
    });
    this.tell(
      saved,
      'Your StockVirtue organizer application',
      'About your application',
      [
        `Thank you for applying to host trading tournaments for <b>${escapeHtml(saved.orgName)}</b>. We can’t approve it at the moment.`,
        `<b>Why:</b> ${escapeHtml(reason)}`,
        'You’re welcome to apply again with more details at any time.',
      ],
      `Thank you for applying to host trading tournaments for ${saved.orgName}. We can't approve it at the moment. Why: ${reason}. You're welcome to apply again: ${this.siteUrl}/organizer/apply`,
      { label: 'Apply again', url: `${this.siteUrl}/organizer/apply` },
    );
    return saved;
  }

  /**
   * Stops an organizer signing in (signed out everywhere, any password link
   * stops working). Their tournaments keep running for the participants;
   * cancel one from its page if it must stop.
   */
  async suspend(
    id: string,
    reason: string,
    adminEmail: string,
  ): Promise<Organizer> {
    const o = await this.must(id);
    if (o.status !== 'APPROVED') {
      throw new OrganizerActionError(
        'Only an approved organizer can be suspended.',
      );
    }
    const saved = await this.prisma.organizer.update({
      where: { id },
      data: {
        status: 'SUSPENDED',
        decisionNote: reason,
        passwordTokenHash: null,
        passwordTokenExpiresAt: null,
        reviewedAt: new Date(),
        reviewedBy: adminEmail,
      },
    });
    await this.auth.revokeAll(id, 'suspended');
    this.profile.refreshSite('organizer suspended');
    this.tell(
      saved,
      'Your StockVirtue organizer access is suspended',
      'Organizer access suspended',
      [
        `We’ve suspended the organizer portal access of <b>${escapeHtml(saved.orgName)}</b>.`,
        `<b>Why:</b> ${escapeHtml(reason)}`,
        'Tournaments already running carry on for their participants. Reply to this email if you think this is a mistake.',
      ],
      `We've suspended the organizer portal access of ${saved.orgName}. Why: ${reason}. Tournaments already running carry on. Reply to this email if you think this is a mistake.`,
    );
    return saved;
  }

  async restore(id: string, adminEmail: string): Promise<Organizer> {
    const o = await this.must(id);
    if (o.status !== 'SUSPENDED') {
      throw new OrganizerActionError(
        'Only a suspended organizer can be restored.',
      );
    }
    const saved = await this.prisma.organizer.update({
      where: { id },
      data: {
        status: 'APPROVED',
        decisionNote: null,
        reviewedAt: new Date(),
        reviewedBy: adminEmail,
      },
    });
    this.profile.refreshSite('organizer restored');
    await this.sendAccess(saved, true);
    return saved;
  }

  /** A new password link for an approved organizer (the old one stops). */
  async sendPasswordLink(id: string): Promise<Organizer> {
    const o = await this.must(id);
    if (o.status !== 'APPROVED') {
      throw new OrganizerActionError(
        'Only an approved organizer can be sent a password link.',
      );
    }
    const link = await this.auth.issuePasswordLink(id);
    await this.mail.sendOrganizerPasswordLink(o.email, {
      orgName: o.orgName,
      url: link.url,
      expiresAt: link.expiresAt,
      purpose: o.passwordHash ? 'reset' : 'approved',
    });
    return o;
  }

  async saveSettings(
    id: string,
    input: OrganizerLimitsInput & { adminNote: string | null },
  ): Promise<Organizer> {
    await this.must(id);
    return this.prisma.organizer.update({
      where: { id },
      data: {
        maxActiveTournaments: input.maxActiveTournaments,
        maxParticipants: input.maxParticipants,
        adminNote: input.adminNote,
      },
    });
  }

  // ── Hosted tournaments ──────────────────────────────────────────────

  async tournamentCounts(): Promise<Record<TournamentFilter, number>> {
    const now = new Date();
    const [upcoming, live, ended, cancelled, empty, unpublished] =
      await Promise.all([
        this.prisma.tournament.count({
          where: { status: 'ACTIVE', startsAt: { gt: now } },
        }),
        this.prisma.tournament.count({
          where: {
            status: 'ACTIVE',
            startsAt: { lte: now },
            endsAt: { gt: now },
          },
        }),
        this.prisma.tournament.count({
          where: { status: 'ACTIVE', endsAt: { lte: now } },
        }),
        this.prisma.tournament.count({ where: { status: 'CANCELLED' } }),
        this.prisma.tournament.count({ where: { entries: { none: {} } } }),
        this.prisma.tournament.count({
          where: { unpublishedAt: { not: null } },
        }),
      ]);
    return {
      upcoming,
      live,
      ended,
      cancelled,
      empty,
      unpublished,
      all: upcoming + live + ended + cancelled,
    };
  }

  async tournaments(
    filter: TournamentFilter,
    q: string,
  ): Promise<HostedTournamentRow[]> {
    const now = new Date();
    const phase: Prisma.TournamentWhereInput =
      filter === 'upcoming'
        ? { status: 'ACTIVE', startsAt: { gt: now } }
        : filter === 'live'
          ? { status: 'ACTIVE', startsAt: { lte: now }, endsAt: { gt: now } }
          : filter === 'ended'
            ? { status: 'ACTIVE', endsAt: { lte: now } }
            : filter === 'cancelled'
              ? { status: 'CANCELLED' }
              : filter === 'empty'
                ? { entries: { none: {} } }
                : filter === 'unpublished'
                  ? { unpublishedAt: { not: null } }
                  : {};
    const text = q.trim();
    return this.tournamentRows(
      {
        ...phase,
        ...(text
          ? {
              OR: [
                { name: { contains: text, mode: 'insensitive' } },
                { code: { equals: text.toUpperCase() } },
                {
                  organizer: {
                    orgName: { contains: text, mode: 'insensitive' },
                  },
                },
              ],
            }
          : {}),
      },
      300,
    );
  }

  tournament(id: string) {
    return this.hosted.adminDetail(id);
  }

  /** Calls a tournament off; everyone in it, and its organizer, is told. */
  async cancelTournament(id: string, reason: string): Promise<string> {
    const t = isUuid(id)
      ? await this.prisma.tournament.findUnique({
          where: { id },
          include: {
            organizer: {
              select: { email: true, orgName: true, contactName: true },
            },
          },
        })
      : null;
    if (!t) throw new OrganizerActionError('That tournament doesn’t exist.');
    const phase = phaseOf(t);
    if (phase === 'cancelled') {
      throw new OrganizerActionError('It’s already cancelled.');
    }
    if (phase === 'ended') {
      throw new OrganizerActionError(
        'It has ended: its results are final and can’t be cancelled.',
      );
    }
    await this.hosted.cancelTournament(t, reason, 'admin');
    void this.mail
      .notify(
        t.organizer.email,
        `Cancelled: ${t.name}`,
        'A tournament was cancelled',
        [
          this.mail.para(
            `StockVirtue cancelled <b>${escapeHtml(t.name)}</b> (code ${escapeHtml(t.code)}). Its participants were told, and trading in it has stopped.`,
          ),
          this.mail.para(`<b>Why:</b> ${escapeHtml(reason)}`),
          this.mail.para('Reply to this email if you have questions.'),
        ].join(''),
        `StockVirtue cancelled ${t.name} (code ${t.code}). Why: ${reason}. Reply to this email if you have questions.`,
        { kind: 'organizer-application' },
      )
      .catch((err: Error) =>
        this.logger.warn(`Tournament cancel email failed: ${err.message}`),
      );
    return t.name;
  }

  /**
   * Takes the public ones among these off the app's public list. Each then
   * works like a private one: participants carry on, and people still join
   * with its code. The organizer is emailed why; their own "List it in the
   * app" switch can't undo it.
   */
  async unpublishTournaments(
    ids: string[],
    reason: string,
    by: string,
  ): Promise<TournamentChanged[]> {
    const rows = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.tournament.updateManyAndReturn({
        where: { id: { in: ids.filter(isUuid) }, ...LISTED },
        data: {
          unpublishedAt: new Date(),
          unpublishedReason: reason || null,
          unpublishedBy: by,
        },
        select: { id: true },
      });
      return tx.tournament.findMany({
        where: { id: { in: changed.map((t) => t.id) } },
        select: CHANGED,
      });
    });
    if (rows.length) this.profile.refreshSite('tournaments unpublished');
    this.tellOrganizers(rows, reason, (what, many) => ({
      subject: `Off the public list: ${what}`,
      heading: `Taken off the app’s public list`,
      text: `StockVirtue took ${what} off the app’s public list and your page on the website. The people in ${many ? 'them keep them, and they' : 'it keep it, and it'} can still be joined with ${many ? 'their join codes' : 'its join code'} while joining is open.`,
    }));
    return rows.map(changedOf);
  }

  /** Lists tournaments again that an admin had taken off the public list. */
  async publishTournaments(ids: string[]): Promise<TournamentChanged[]> {
    const rows = await this.prisma.$transaction(async (tx) => {
      const changed = await tx.tournament.updateManyAndReturn({
        where: { id: { in: ids.filter(isUuid) }, unpublishedAt: { not: null } },
        data: {
          unpublishedAt: null,
          unpublishedReason: null,
          unpublishedBy: null,
        },
        select: { id: true },
      });
      return tx.tournament.findMany({
        where: { id: { in: changed.map((t) => t.id) } },
        select: CHANGED,
      });
    });
    if (rows.length) this.profile.refreshSite('tournaments published');
    this.tellOrganizers(rows, '', (what, many) => ({
      subject: `Back on the public list: ${what}`,
      heading: 'Back on the app’s public list',
      text: `StockVirtue put ${what} back on the app’s public list and your page on the website. Your own “List it in the app” switch decides again whether ${many ? 'they’re' : 'it’s'} shown.`,
    }));
    return rows.map(changedOf);
  }

  /**
   * Deletes a tournament for good, with its participants' entries and
   * accounts: before it starts, or when nobody ever joined. One that people
   * have traded in keeps its record, so it can be cancelled or unpublished
   * instead. Participants (in the app) and the organizer (by email) are
   * told why.
   */
  async deleteTournament(
    id: string,
    reason: string,
  ): Promise<TournamentChanged> {
    const t = isUuid(id)
      ? await this.prisma.tournament.findUnique({
          where: { id },
          select: CHANGED,
        })
      : null;
    if (!t) throw new OrganizerActionError('That tournament doesn’t exist.');
    const gone = await this.hosted.deleteTournament(
      t,
      `StockVirtue called it off: ${reason}`,
    );
    if (!gone) {
      throw new OrganizerActionError(
        'It has started with people in it, so its record stays. Cancel or unpublish it instead.',
      );
    }
    this.tellDeleted([t], reason);
    return changedOf(t);
  }

  /**
   * Deletes those of these tournaments nobody ever joined. One with people
   * in it is deleted from its own page, with a reason they're told.
   */
  async deleteEmptyTournaments(
    ids: string[],
    reason: string,
  ): Promise<TournamentChanged[]> {
    const rows = await this.prisma.tournament.findMany({
      where: { id: { in: ids.filter(isUuid) }, entries: { none: {} } },
      select: CHANGED,
    });
    const gone: ChangedRow[] = [];
    for (const t of rows) {
      // Someone who joined since the line above is told, if it goes.
      const done = await this.hosted.deleteTournament(
        t,
        `StockVirtue called it off${reason ? `: ${reason}` : '.'}`,
      );
      if (done) gone.push(t);
    }
    this.tellDeleted(gone, reason);
    return gone.map(changedOf);
  }

  // ── Internals ───────────────────────────────────────────────────────

  private tellDeleted(rows: ChangedRow[], reason: string): void {
    this.tellOrganizers(rows, reason, (what, many) => ({
      subject: `Deleted: ${what}`,
      heading: many ? 'Tournaments deleted' : 'A tournament was deleted',
      text: `StockVirtue deleted ${what}. ${many ? 'Their join codes no longer work' : 'Its join code no longer works'}.`,
    }));
  }

  /** One email per organizer, however many of their tournaments changed. */
  private tellOrganizers(
    rows: ChangedRow[],
    reason: string,
    write: (
      what: string,
      many: boolean,
    ) => { subject: string; heading: string; text: string },
  ): void {
    const byEmail = new Map<string, ChangedRow[]>();
    for (const t of rows) {
      const list = byEmail.get(t.organizer.email);
      if (list) list.push(t);
      else byEmail.set(t.organizer.email, [t]);
    }
    for (const [email, theirs] of byEmail) {
      const many = theirs.length > 1;
      const subject = write(
        many ? `${theirs.length} tournaments` : theirs[0].name,
        many,
      ).subject;
      const { heading, text } = write(
        theirs.map((t) => `${t.name} (code ${t.code})`).join(', '),
        many,
      );
      const why = reason ? `Why: ${reason}` : '';
      void this.mail
        .notify(
          email,
          subject,
          heading,
          [
            this.mail.para(
              `Hello ${escapeHtml(theirs[0].organizer.contactName)},`,
            ),
            this.mail.para(escapeHtml(text)),
            why ? this.mail.para(escapeHtml(why)) : '',
            this.mail.para('Reply to this email if you have questions.'),
          ].join(''),
          `Hello ${theirs[0].organizer.contactName}, ${text}${why ? ` ${why}` : ''} Reply to this email if you have questions.`,
          { kind: 'organizer-application' },
        )
        .catch((err: Error) =>
          this.logger.warn(`Tournament email failed: ${err.message}`),
        );
    }
  }

  private async must(id: string): Promise<Organizer> {
    const o = isUuid(id)
      ? await this.prisma.organizer.findUnique({ where: { id } })
      : null;
    if (!o) throw new OrganizerActionError('That organizer doesn’t exist.');
    return o;
  }

  /**
   * After approval or restoring: the link to choose a password when they
   * have none yet, otherwise a note that they can sign in again.
   */
  private async sendAccess(o: Organizer, restored = false): Promise<void> {
    if (!o.passwordHash) {
      const link = await this.auth.issuePasswordLink(o.id);
      await this.mail.sendOrganizerPasswordLink(o.email, {
        orgName: o.orgName,
        url: link.url,
        expiresAt: link.expiresAt,
        purpose: 'approved',
      });
      return;
    }
    const url = `${this.siteUrl}/organizer/login`;
    this.tell(
      o,
      restored
        ? 'Your StockVirtue organizer access is back'
        : 'Approved: host tournaments on StockVirtue',
      restored ? 'Organizer access restored' : 'You’re approved',
      [
        restored
          ? `The organizer portal access of <b>${escapeHtml(o.orgName)}</b> is restored.`
          : `<b>${escapeHtml(o.orgName)}</b> is approved to host trading tournaments on StockVirtue.`,
        'Sign in with your email and password; we’ll also email you a one-time code.',
      ],
      `${restored ? `The organizer portal access of ${o.orgName} is restored.` : `${o.orgName} is approved to host trading tournaments on StockVirtue.`} Sign in: ${url}`,
      { label: 'Sign in', url },
    );
  }

  /** An email about their access (bulk lane; a failure is logged). */
  private tell(
    o: Organizer,
    subject: string,
    heading: string,
    paragraphs: string[],
    text: string,
    button?: { label: string; url: string },
  ): void {
    const html = [
      this.mail.para(`Hello ${escapeHtml(o.contactName)},`),
      ...paragraphs.map((p) => this.mail.para(p)),
      button ? this.mail.button(button.label, button.url) : '',
    ].join('');
    void this.mail
      .notify(
        o.email,
        subject,
        heading,
        html,
        `Hello ${o.contactName}, ${text}`,
        {
          kind: 'organizer-application',
        },
      )
      .catch((err: Error) =>
        this.logger.warn(`Organizer email failed: ${err.message}`),
      );
  }

  private async tournamentRows(
    where: Prisma.TournamentWhereInput,
    take: number,
  ): Promise<HostedTournamentRow[]> {
    const rows = await this.prisma.tournament.findMany({
      where,
      orderBy: { startsAt: 'desc' },
      take,
      select: {
        id: true,
        code: true,
        name: true,
        isPublic: true,
        unpublishedAt: true,
        capitalP: true,
        startsAt: true,
        endsAt: true,
        status: true,
        maxParticipants: true,
        organizer: { select: { id: true, orgName: true } },
        _count: { select: { entries: { where: { status: 'ACTIVE' } } } },
      },
    });
    const now = new Date();
    return rows.map((t) => ({
      id: t.id,
      code: t.code,
      name: t.name,
      isPublic: t.isPublic,
      unpublished: t.unpublishedAt !== null,
      capitalP: t.capitalP,
      startsAt: t.startsAt,
      endsAt: t.endsAt,
      phase: phaseOf(t, now),
      participants: t._count.entries,
      maxParticipants: t.maxParticipants,
      organizer: t.organizer,
    }));
  }
}

function changedOf(t: ChangedRow): TournamentChanged {
  return {
    id: t.id,
    code: t.code,
    name: t.name,
    orgName: t.organizer.orgName,
    participants: t._count.entries,
  };
}

function isUuid(id: string): boolean {
  return /^[0-9a-f-]{36}$/i.test(id);
}
