import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, TournamentCertificate } from '@prisma/client';
import { AppConfig } from '../config/configuration';
import { PrismaService } from '../prisma/prisma.service';
import {
  awardOf,
  certificateUrl,
  checkHolderName,
  HOLDER_NAME_CHANGES,
  holderNameFrom,
  newCertificateCode,
  showCertificateCode,
} from './certificate-rules';
import { returnPctOf } from './tournament-rules';
import { round2 } from './tournament-view';

/** Rows written at once: a big tournament has thousands of participants. */
const BATCH = 1000;

/** Who gets one: in the tournament at its end, with an open account. */
const EARNED = {
  status: 'ACTIVE',
  user: { status: 'ACTIVE' },
  tournament: { status: 'ACTIVE', finalizedAt: { not: null } },
} satisfies Prisma.TournamentEntryWhereInput;

const MINE = {
  id: true,
  finalEquityP: true,
  finalTrades: true,
  finalRank: true,
  user: { select: { displayName: true } },
  tournament: { select: { id: true, capitalP: true } },
  certificate: true,
} satisfies Prisma.TournamentEntrySelect;

type MineRow = Prisma.TournamentEntryGetPayload<{ select: typeof MINE }>;

/**
 * Certificates of hosted tournaments: one for everyone in the tournament
 * when it ends, issued at the end bell. Issuing again does nothing for those
 * who have one, so whoever the bell missed (a tournament that ended before
 * certificates existed, someone the organizer let back in) gets theirs when
 * they or the organizer next look.
 */
@Injectable()
export class TournamentCertificatesService {
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppConfig, true>,
  ) {
    this.siteUrl = config
      .get('site', { infer: true })
      .publicUrl.replace(/\/+$/, '');
  }

  url(code: string): string {
    return certificateUrl(this.siteUrl, code);
  }

  /** Issues what's missing in a tournament; how many that was. */
  async issue(tournamentId: string): Promise<number> {
    const missing = await this.prisma.tournamentEntry.findMany({
      where: { ...EARNED, tournamentId, certificate: { is: null } },
      select: { id: true, user: { select: { displayName: true } } },
    });
    let issued = 0;
    for (let i = 0; i < missing.length; i += BATCH) {
      const { count } = await this.prisma.tournamentCertificate.createMany({
        data: missing.slice(i, i + BATCH).map((e) => ({
          entryId: e.id,
          code: newCertificateCode(),
          holderName: holderNameFrom(e.user.displayName),
        })),
        skipDuplicates: true,
      });
      issued += count;
    }
    return issued;
  }

  /** Every certificate in a tournament, by entry (the organizer's list). */
  async byEntry(
    tournamentId: string,
  ): Promise<Map<string, TournamentCertificate>> {
    await this.issue(tournamentId);
    const rows = await this.prisma.tournamentCertificate.findMany({
      where: { entry: { ...EARNED, tournamentId } },
    });
    return new Map(rows.map((c) => [c.entryId, c]));
  }

  /** A participant's own certificate, as the app draws it; null for none. */
  async mine(userId: string, tournamentId: string) {
    const entry = await this.entryOf(userId, tournamentId);
    return entry && this.view(entry, await this.certificateOf(entry));
  }

  /**
   * Puts the right name on it. Their name in the app is often a nickname, so
   * they may correct it, a few times: enough for a typo, not for passing one
   * certificate around. The check page shows the latest name only.
   */
  async rename(userId: string, tournamentId: string, raw: unknown) {
    const checked = checkHolderName(raw);
    if ('problem' in checked) throw new BadRequestException(checked.problem);
    const entry = await this.entryOf(userId, tournamentId);
    if (!entry) throw new NotFoundException('You have no certificate for it.');
    const now = await this.certificateOf(entry);
    if (now.holderName === checked.name) return this.view(entry, now);
    // Giving a first name isn't a change.
    const changes = now.holderName === null ? 0 : 1;
    const { count } = await this.prisma.tournamentCertificate.updateMany({
      where: {
        id: now.id,
        holderName: now.holderName,
        nameChanges: { lte: HOLDER_NAME_CHANGES - changes },
      },
      data: {
        holderName: checked.name,
        nameChanges: { increment: changes },
      },
    });
    if (count === 0) {
      throw new BadRequestException(
        `The name was changed ${HOLDER_NAME_CHANGES} times already. Write to us if it’s still wrong.`,
      );
    }
    return this.mine(userId, tournamentId);
  }

  private entryOf(userId: string, tournamentId: string) {
    return this.prisma.tournamentEntry.findFirst({
      where: { ...EARNED, userId, tournamentId },
      select: MINE,
    });
  }

  private async certificateOf(entry: MineRow): Promise<TournamentCertificate> {
    if (entry.certificate) return entry.certificate;
    await this.issue(entry.tournament.id);
    return this.prisma.tournamentCertificate.findUniqueOrThrow({
      where: { entryId: entry.id },
    });
  }

  /** Participants with a rank, for "3rd of 120". */
  ranked(tournamentId: string): Promise<number> {
    return this.prisma.tournamentEntry.count({
      where: { ...EARNED, tournamentId, finalRank: { not: null } },
    });
  }

  private async view(entry: MineRow, c: TournamentCertificate) {
    return {
      code: showCertificateCode(c.code),
      url: this.url(c.code),
      name: c.holderName,
      nameChangesLeft: Math.max(0, HOLDER_NAME_CHANGES - c.nameChanges),
      award: awardOf(entry.finalRank),
      rank: entry.finalRank,
      ranked: await this.ranked(entry.tournament.id),
      returnPct: round2(
        returnPctOf(
          entry.finalEquityP ?? entry.tournament.capitalP,
          entry.tournament.capitalP,
        ),
      ),
      trades: entry.finalTrades ?? 0,
      issuedAt: c.issuedAt.toISOString(),
    };
  }
}
