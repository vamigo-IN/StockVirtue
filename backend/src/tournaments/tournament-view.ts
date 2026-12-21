import { Prisma } from '@prisma/client';
import { isListed } from '../common/listing';
import { paiseToRupees } from '../common/money';
import type { LogoView } from './organizer-profile.service';
import {
  joinOpen,
  phaseOf,
  SEGMENT_LABELS,
  isSegment,
  type Standing,
} from './tournament-rules';

/** The tournament fields every view needs. */
export const TOURNAMENT_SELECT = {
  id: true,
  organizerId: true,
  code: true,
  name: true,
  description: true,
  rules: true,
  prizes: true,
  isPublic: true,
  unpublishedAt: true,
  capitalP: true,
  startsAt: true,
  endsAt: true,
  joinUntil: true,
  maxParticipants: true,
  segments: true,
  minTrades: true,
  joinQuestion: true,
  showStandings: true,
  status: true,
  cancelledAt: true,
  cancelReason: true,
  startedAt: true,
  finalizedAt: true,
  createdAt: true,
  organizer: {
    select: {
      id: true,
      status: true,
      slug: true,
      orgName: true,
      orgType: true,
      website: true,
      city: true,
      logoKey: true,
      logoWidth: true,
      logoHeight: true,
    },
  },
  _count: { select: { entries: { where: { status: 'ACTIVE' } } } },
} satisfies Prisma.TournamentSelect;

export type TournamentRow = Prisma.TournamentGetPayload<{
  select: typeof TOURNAMENT_SELECT;
}>;

/** One participant's place, with who they are. */
export interface StandingRow extends Standing {
  userId: string;
  accountId: string;
  /** Their display name in the app ("Trader" without one). */
  name: string;
  answer: string | null;
  joinedAt: Date;
  removedReason: string | null;
  /** The person's own account was deleted or blocked: not listed. */
  accountClosed: boolean;
}

export interface Standings {
  rows: StandingRow[];
  /** Final standings stored at the end bell: they no longer move. */
  frozen: boolean;
  /** When the figures were worked out (null: nothing valued yet). */
  valuedAt: Date | null;
}

/** A tournament as the app lists it. */
export function summaryView(
  t: TournamentRow,
  opts: {
    joined: boolean;
    showCode: boolean;
    logo: LogoView | null;
    now?: Date;
  },
) {
  const now = opts.now ?? new Date();
  return {
    id: t.id,
    code: opts.showCode ? t.code : null,
    name: t.name,
    description: t.description,
    organizer: {
      name: t.organizer.orgName,
      type: t.organizer.orgType,
      city: t.organizer.city,
      website: t.organizer.website,
      logo: opts.logo,
    },
    isPublic: isListed(t),
    capital: paiseToRupees(t.capitalP),
    startsAt: t.startsAt.toISOString(),
    endsAt: t.endsAt.toISOString(),
    joinUntil: t.joinUntil.toISOString(),
    phase: phaseOf(t, now),
    joinOpen: joinOpen(t, now),
    participants: t._count.entries,
    maxParticipants: t.maxParticipants,
    segments: t.segments,
    segmentLabels: t.segments.filter(isSegment).map((s) => SEGMENT_LABELS[s]),
    minTrades: t.minTrades,
    prizes: t.prizes,
    // The website shows the standings: people are told before they join.
    showStandings: t.showStandings,
    // The result is in, and with it everyone's certificate.
    finalized: t.finalizedAt !== null,
    cancelReason: t.status === 'CANCELLED' ? t.cancelReason : null,
    joined: opts.joined,
  };
}

/** A participant's row as the app's leaderboard shows it. */
export function leaderboardRow(row: StandingRow, youId: string) {
  return {
    rank: row.rank,
    name: row.name,
    returnPct: round2(row.returnPct),
    equity: paiseToRupees(row.equityP),
    trades: row.trades,
    qualified: row.qualified,
    isYou: row.userId === youId,
  };
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
