/** What the API's public tournament reads return (GET /v1/site/organizers…
 *  and /v1/site/certificates/…). Never a join code or anyone's account. */

export interface Logo {
  url: string;
  width: number;
  height: number;
}

export type Phase = 'upcoming' | 'live' | 'ended' | 'cancelled';

export interface PublicOrganizer {
  slug: string;
  name: string;
  /** "College or university"; null for "Other". */
  type: string | null;
  city: string | null;
  website: string | null;
  /** What they say about themselves, in the portal. */
  about: string | null;
  logo: Logo | null;
}

export interface OrganizerTournament {
  /** The last part of its address. */
  key: string;
  name: string;
  phase: Phase;
  isPublic: boolean;
  capital: number;
  startsAt: string;
  endsAt: string;
  participants: number;
  showStandings: boolean;
}

export interface OrganizerPageData {
  organizer: PublicOrganizer;
  tournaments: OrganizerTournament[];
}

export interface StandingsRow {
  rank: number | null;
  /** First name and initial ("Aarav S."). */
  name: string;
  returnPct: number;
  trades: number;
}

export interface TournamentPageData {
  organizer: PublicOrganizer;
  tournament: {
    key: string;
    name: string;
    phase: Phase;
    isPublic: boolean;
    /** Null for a private tournament: only its participants see them. */
    description: string | null;
    prizes: string | null;
    capital: number;
    startsAt: string;
    endsAt: string;
    joinUntil: string;
    joinOpen: boolean;
    segments: string[];
    minTrades: number;
    participants: number;
    showStandings: boolean;
  };
  /** Null while the organizer doesn't show them, or before the start. */
  standings: {
    final: boolean;
    valuedAt: string | null;
    ranked: number;
    /** The first 100. */
    rows: StandingsRow[];
  } | null;
}

export type Award = 'first' | 'second' | 'third' | 'participant';

export interface ValidCertificate {
  code: string;
  issuedAt: string;
  valid: true;
  name: string | null;
  award: Award;
  rank: number | null;
  ranked: number;
  /** For the first three only. */
  returnPct: number | null;
  tournament: {
    name: string;
    startsAt: string;
    endsAt: string;
    /** Null when it has no page. */
    key: string | null;
  };
  organizer: { name: string; slug: string | null; logo: Logo | null };
}

export type CertificateData =
  | ValidCertificate
  /** Its holder was taken out of the tournament afterwards. */
  | { code: string; issuedAt: string; valid: false };
