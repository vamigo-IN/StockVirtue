/** The signed-in organizer (GET organizer/auth/me). */
export interface OrganizerMe {
  id: string;
  email: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  orgName: string;
  orgType: string;
  contactName: string;
  contactRole: string | null;
  phone: string | null;
  website: string | null;
  city: string | null;
  maxActiveTournaments: number;
  maxParticipants: number;
  lastLoginAt: string | null;
}

/** GET organizer/profile: their page on the website (and every change). */
export interface OrganizerProfile {
  orgName: string;
  orgType: string | null;
  city: string | null;
  website: string | null;
  about: string | null;
  aboutMax: number;
  logo: { url: string; width: number; height: number } | null;
  pageUrl: string;
}

export type Phase = 'upcoming' | 'live' | 'ended' | 'cancelled';

export const SEGMENTS = ['EQUITY', 'FNO', 'COMMODITY', 'CURRENCY'] as const;
export type Segment = (typeof SEGMENTS)[number];

export const SEGMENT_LABELS: Record<Segment, string> = {
  EQUITY: 'Stocks (NSE, BSE)',
  FNO: 'Futures & options',
  COMMODITY: 'Commodities (MCX)',
  CURRENCY: 'Currency (CDS)',
};

/** One row of GET organizer/tournaments. */
export interface TournamentListItem {
  id: string;
  code: string;
  name: string;
  isPublic: boolean;
  /** StockVirtue took it off the public list. An older API doesn't send it. */
  unpublished?: boolean;
  phase: Phase;
  capital: number;
  startsAt: string;
  endsAt: string;
  participants: number;
  maxParticipants: number;
}

export interface TournamentList {
  limits: {
    maxActiveTournaments: number;
    maxParticipants: number;
    running: number;
  };
  tournaments: TournamentListItem[];
}

export interface StandingRow {
  entryId: string;
  rank: number | null;
  name: string;
  answer: string | null;
  status: 'ACTIVE' | 'LEFT' | 'REMOVED';
  accountClosed: boolean;
  removedReason: string | null;
  joinedAt: string;
  equity: number;
  returnPct: number;
  trades: number;
  qualified: boolean;
  /** Their certificate, once it has ended. An older API doesn't send it. */
  certificate?: { code: string; url: string; name: string | null } | null;
}

/** GET organizer/tournaments/:id (and what every change returns). */
export interface TournamentDetail {
  tournament: {
    id: string;
    code: string;
    name: string;
    description: string | null;
    rules: string;
    prizes: string | null;
    isPublic: boolean;
    /** When StockVirtue took it off the public list, and why. An older API
     *  doesn't send them. */
    unpublishedAt?: string | null;
    unpublishedReason?: string | null;
    capital: number;
    startsAt: string;
    endsAt: string;
    joinUntil: string;
    maxParticipants: number;
    segments: Segment[];
    minTrades: number;
    joinQuestion: string | null;
    /** The website shows the standings. An older API doesn't send it, or
     *  the page's address (null while it has none). */
    showStandings?: boolean;
    webUrl?: string | null;
    status: 'ACTIVE' | 'CANCELLED';
    phase: Phase;
    cancelReason: string | null;
    cancelledAt: string | null;
    startedAt: string | null;
    finalizedAt: string | null;
    createdAt: string;
  };
  canDelete: boolean;
  counts: { active: number; left: number; removed: number };
  standings: {
    frozen: boolean;
    valuedAt: string | null;
    rows: StandingRow[];
  };
}

/** What the tournament form sends (create and update). */
export interface TournamentInput {
  name: string;
  description: string;
  rules: string;
  prizes: string;
  isPublic: boolean;
  code: string;
  capital: number | string;
  startsAt: string;
  endsAt: string;
  joinUntil: string;
  maxParticipants: number | string;
  segments: Segment[];
  minTrades: number | string;
  joinQuestion: string;
  showStandings: boolean;
}
