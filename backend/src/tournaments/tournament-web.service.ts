import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { paiseToRupees } from '../common/money';
import { PrismaService } from '../prisma/prisma.service';
import {
  awardOf,
  parseCertificateCode,
  publicName,
  showCertificateCode,
} from './certificate-rules';
import { ORG_TYPE_LABELS } from './organizer.dto';
import { OrganizerProfileService } from './organizer-profile.service';
import { TournamentCertificatesService } from './tournament-certificates.service';
import {
  isSegment,
  joinOpen,
  phaseOf,
  returnPctOf,
  SEGMENT_LABELS,
  type TournamentPhase,
} from './tournament-rules';
import { round2 } from './tournament-view';
import { idStartOf, tournamentKey } from './tournament-web';
import { TournamentsService } from './tournaments.service';

/** Standings rows a tournament's page shows. */
const STANDINGS_ROWS = 100;
/** Tournaments on an organizer's page, newest first. */
const PAGE_TOURNAMENTS = 100;

/** What an organizer's page needs of them. */
const ORGANIZER = {
  id: true,
  slug: true,
  orgName: true,
  orgType: true,
  city: true,
  website: true,
  publicAbout: true,
  status: true,
  logoKey: true,
  logoWidth: true,
  logoHeight: true,
} satisfies Prisma.OrganizerSelect;

type OrganizerRow = Prisma.OrganizerGetPayload<{ select: typeof ORGANIZER }>;

/** In the race now, with an open account. */
const IN_IT = {
  status: 'ACTIVE',
  user: { status: 'ACTIVE' },
} satisfies Prisma.TournamentEntryWhereInput;

/**
 * What the website shows of hosted tournaments, to anyone: an organizer's
 * page with every tournament of theirs (public and private, never a join
 * code), a tournament's page with its standings when the organizer shows
 * them, and the check of a certificate. Participants appear by first name
 * and initial; a certificate's holder by the name on it, to whoever has its
 * code. Null: no such page.
 */
@Injectable()
export class TournamentWebService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tournaments: TournamentsService,
    private readonly profile: OrganizerProfileService,
    private readonly certificates: TournamentCertificatesService,
  ) {}

  async organizerPage(slug: string) {
    const o = await this.organizer(slug);
    if (!o) return null;
    const rows = await this.prisma.tournament.findMany({
      where: { organizerId: o.id, status: 'ACTIVE', unpublishedAt: null },
      orderBy: { startsAt: 'desc' },
      take: PAGE_TOURNAMENTS,
      select: {
        id: true,
        name: true,
        isPublic: true,
        capitalP: true,
        startsAt: true,
        endsAt: true,
        status: true,
        showStandings: true,
        _count: { select: { entries: { where: IN_IT } } },
      },
    });
    const now = new Date();
    const order: Record<TournamentPhase, number> = {
      live: 0,
      upcoming: 1,
      ended: 2,
      cancelled: 3,
    };
    return {
      organizer: this.organizerView(o),
      tournaments: rows
        .map((t) => ({
          key: tournamentKey(t),
          name: t.name,
          phase: phaseOf(t, now),
          isPublic: t.isPublic,
          capital: paiseToRupees(t.capitalP),
          startsAt: t.startsAt.toISOString(),
          endsAt: t.endsAt.toISOString(),
          participants: t._count.entries,
          showStandings: t.showStandings,
        }))
        .sort(
          (a, b) =>
            order[a.phase] - order[b.phase] ||
            // What comes next first, then what ended last.
            (a.phase === 'upcoming'
              ? a.startsAt.localeCompare(b.startsAt)
              : b.startsAt.localeCompare(a.startsAt)),
        ),
    };
  }

  async tournamentPage(slug: string, key: string) {
    const start = idStartOf(key);
    const o = start ? await this.organizer(slug) : null;
    if (!o || !start) return null;
    const t = await this.prisma.tournament.findFirst({
      where: {
        organizerId: o.id,
        unpublishedAt: null,
        id: {
          gte: `${start}-0000-0000-0000-000000000000`,
          lte: `${start}-ffff-ffff-ffff-ffffffffffff`,
        },
      },
    });
    if (!t) return null;
    const now = new Date();
    const phase = phaseOf(t, now);
    const shown =
      t.showStandings && (phase === 'live' || phase === 'ended')
        ? await this.tournaments.standings(t)
        : null;
    const rows = shown?.rows.filter(
      (r) => r.status === 'ACTIVE' && !r.accountClosed,
    );
    return {
      organizer: this.organizerView(o),
      tournament: {
        key: tournamentKey(t),
        name: t.name,
        phase,
        isPublic: t.isPublic,
        // A private tournament's words are for its participants.
        description: t.isPublic ? t.description : null,
        prizes: t.isPublic ? t.prizes : null,
        capital: paiseToRupees(t.capitalP),
        startsAt: t.startsAt.toISOString(),
        endsAt: t.endsAt.toISOString(),
        joinUntil: t.joinUntil.toISOString(),
        joinOpen: joinOpen(t, now),
        segments: t.segments.filter(isSegment).map((s) => SEGMENT_LABELS[s]),
        minTrades: t.minTrades,
        participants: rows
          ? rows.length
          : await this.prisma.tournamentEntry.count({
              where: { ...IN_IT, tournamentId: t.id },
            }),
        showStandings: t.showStandings,
      },
      standings:
        shown && rows
          ? {
              final: shown.frozen,
              valuedAt: shown.valuedAt?.toISOString() ?? null,
              ranked: rows.filter((r) => r.rank !== null).length,
              rows: rows.slice(0, STANDINGS_ROWS).map((r) => ({
                rank: r.rank,
                name: publicName(r.name),
                returnPct: round2(r.returnPct),
                trades: r.trades,
              })),
            }
          : null,
    };
  }

  /**
   * What a certificate says, for whoever has its code. One whose holder was
   * removed afterwards is still found, but no longer valid; one whose holder
   * closed their account is gone, like their other data.
   */
  async certificate(raw: string) {
    const code = parseCertificateCode(raw);
    if (!code) return null;
    const c = await this.prisma.tournamentCertificate.findUnique({
      where: { code },
      select: {
        code: true,
        holderName: true,
        issuedAt: true,
        entry: {
          select: {
            status: true,
            finalRank: true,
            finalEquityP: true,
            user: { select: { status: true } },
            tournament: {
              select: {
                id: true,
                name: true,
                capitalP: true,
                startsAt: true,
                endsAt: true,
                status: true,
                finalizedAt: true,
                unpublishedAt: true,
                organizer: { select: ORGANIZER },
              },
            },
          },
        },
      },
    });
    if (!c || c.entry.user.status !== 'ACTIVE') return null;
    const { tournament: t, finalRank } = c.entry;
    const shownCode = showCertificateCode(c.code);
    const base = { code: shownCode, issuedAt: c.issuedAt.toISOString() };
    if (
      c.entry.status !== 'ACTIVE' ||
      t.status !== 'ACTIVE' ||
      !t.finalizedAt
    ) {
      return { ...base, valid: false as const };
    }
    const award = awardOf(finalRank);
    const o = t.organizer;
    const listed = o.status === 'APPROVED';
    return {
      ...base,
      valid: true as const,
      name: c.holderName,
      award,
      rank: finalRank,
      ranked: await this.certificates.ranked(t.id),
      // On the winners' certificates only, as printed.
      returnPct:
        award === 'participant'
          ? null
          : round2(returnPctOf(c.entry.finalEquityP ?? t.capitalP, t.capitalP)),
      tournament: {
        name: t.name,
        startsAt: t.startsAt.toISOString(),
        endsAt: t.endsAt.toISOString(),
        /** Its page, when it has one. */
        key: listed && !t.unpublishedAt ? tournamentKey(t) : null,
      },
      organizer: {
        name: o.orgName,
        slug: listed ? await this.profile.slugOf(o) : null,
        logo: this.profile.logoOf(o),
      },
    };
  }

  /** Only approved organizers have a page. */
  private async organizer(slug: string): Promise<OrganizerRow | null> {
    if (!/^[a-z0-9-]{1,80}$/.test(slug)) return null;
    const o = await this.prisma.organizer.findUnique({
      where: { slug },
      select: ORGANIZER,
    });
    return o?.status === 'APPROVED' ? o : null;
  }

  private organizerView(o: OrganizerRow) {
    return {
      slug: o.slug,
      name: o.orgName,
      type:
        o.orgType === 'other'
          ? null
          : (ORG_TYPE_LABELS[o.orgType as keyof typeof ORG_TYPE_LABELS] ??
            null),
      city: o.city,
      website: o.website,
      about: o.publicAbout,
      logo: this.profile.logoOf(o),
    };
  }
}
