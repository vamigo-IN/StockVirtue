import { randomInt } from 'node:crypto';

/**
 * The rules of a hosted tournament that don't need the database: what may be
 * traded, codes, phases, the organizer's form, and the ranking. Shared by the
 * app's API, the organizer portal, the admin console and the end bell.
 */

// ─── What may be traded ───────────────────────────────────────────────

export const SEGMENTS = ['EQUITY', 'FNO', 'COMMODITY', 'CURRENCY'] as const;
export type Segment = (typeof SEGMENTS)[number];

export const SEGMENT_LABELS: Record<Segment, string> = {
  EQUITY: 'Stocks (NSE, BSE)',
  FNO: 'Futures & options',
  COMMODITY: 'Commodities (MCX)',
  CURRENCY: 'Currency (CDS)',
};

const SEGMENT_OF_EXCHANGE: Record<string, Segment> = {
  NSE: 'EQUITY',
  BSE: 'EQUITY',
  NFO: 'FNO',
  BFO: 'FNO',
  MCX: 'COMMODITY',
  NCO: 'COMMODITY',
  CDS: 'CURRENCY',
};

export function segmentOfExchange(exchange: string): Segment | null {
  return SEGMENT_OF_EXCHANGE[exchange.toUpperCase()] ?? null;
}

export function isSegment(value: unknown): value is Segment {
  return (
    typeof value === 'string' && (SEGMENTS as readonly string[]).includes(value)
  );
}

/** "Stocks (NSE, BSE) and Futures & options", for messages. */
export function segmentsText(segments: readonly string[]): string {
  const labels = segments.filter(isSegment).map((s) => SEGMENT_LABELS[s]);
  if (labels.length <= 1) return labels[0] ?? 'nothing';
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}`;
}

// ─── Limits ───────────────────────────────────────────────────────────

/** Starting capital, in rupees. */
export const CAPITAL_MIN = 10_000;
export const CAPITAL_MAX = 10_00_00_000; // ₹10 crore
export const DEFAULT_CAPITAL = 10_00_000; // ₹10 lakh, as every app account
export const MIN_DURATION_MS = 60 * 60_000;
export const MAX_DURATION_MS = 366 * 24 * 3_600_000;
export const MAX_MIN_TRADES = 1000;
/** Clock skew allowed on "must be in the future" checks. */
const SKEW_MS = 60_000;
/** A live tournament's end can't be moved closer than this. */
const END_NOTICE_MS = 5 * 60_000;

// ─── Codes ────────────────────────────────────────────────────────────

/** Random codes avoid 0/O and 1/I/L, so they survive being read aloud. */
const RANDOM_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const RANDOM_CODE_LENGTH = 8;
/** An organizer's own code: 6–12 letters and digits ("TPL2027"). */
export const CODE_RE = /^[A-Z0-9]{6,12}$/;

export function randomTournamentCode(): string {
  let out = '';
  for (let i = 0; i < RANDOM_CODE_LENGTH; i++) {
    out += RANDOM_ALPHABET[randomInt(0, RANDOM_ALPHABET.length)];
  }
  return out;
}

/** As typed: case, spaces and dashes don't matter. */
export function normalizeCode(raw: unknown): string {
  return typeof raw === 'string'
    ? raw.toUpperCase().replace(/[\s-]+/g, '')
    : '';
}

// ─── Phases ───────────────────────────────────────────────────────────

export type TournamentPhase = 'upcoming' | 'live' | 'ended' | 'cancelled';

export interface TimedTournament {
  status: 'ACTIVE' | 'CANCELLED';
  startsAt: Date;
  endsAt: Date;
  joinUntil: Date;
}

export function phaseOf(
  t: Pick<TimedTournament, 'status' | 'startsAt' | 'endsAt'>,
  now = new Date(),
): TournamentPhase {
  if (t.status === 'CANCELLED') return 'cancelled';
  if (now < t.startsAt) return 'upcoming';
  if (now < t.endsAt) return 'live';
  return 'ended';
}

/** Whether people may join now. */
export function joinOpen(t: TimedTournament, now = new Date()): boolean {
  return t.status === 'ACTIVE' && now < t.joinUntil && now < t.endsAt;
}

/**
 * Why a participant can't trade now, or null when they can: the tournament
 * must be live and they still in it.
 */
export function tradingClosedReason(
  t: Pick<TimedTournament, 'status' | 'startsAt' | 'endsAt'> & {
    name: string;
  },
  entry: { status: 'ACTIVE' | 'LEFT' | 'REMOVED' },
  now = new Date(),
): string | null {
  if (entry.status === 'REMOVED') {
    return `The organizer removed you from ${t.name}, so you can't trade in it.`;
  }
  if (entry.status === 'LEFT') {
    return `You left ${t.name}, so you can't trade in it any more.`;
  }
  switch (phaseOf(t, now)) {
    case 'cancelled':
      return `${t.name} was cancelled, so trading in it has stopped.`;
    case 'upcoming':
      return `${t.name} hasn't started yet. Trading opens at ${istText(t.startsAt)} IST.`;
    case 'ended':
      return `${t.name} has ended. Your result is final.`;
    case 'live':
      return null;
  }
}

/** "9 Dec 2026, 9:15 am" in India time. */
export function istText(d: Date): string {
  return d.toLocaleString('en-IN', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'Asia/Kolkata',
  });
}

// ─── The organizer's form ─────────────────────────────────────────────

/** A tournament's settings, as the organizer portal saves them. */
export interface TournamentSettings {
  name: string;
  description: string | null;
  rules: string;
  prizes: string | null;
  isPublic: boolean;
  /** The organizer's own code; null: keep the code (or make one). */
  code: string | null;
  capitalP: bigint;
  startsAt: Date;
  endsAt: Date;
  joinUntil: Date;
  maxParticipants: number;
  segments: Segment[];
  minTrades: number;
  joinQuestion: string | null;
  /** The website shows the standings, by first name and initial. */
  showStandings: boolean;
}

export interface SettingsProblem {
  field: keyof TournamentSettings | 'capital';
  message: string;
}

/** What the form is checked against. */
export interface SettingsContext {
  now: Date;
  /** The organizer's limit for one tournament. */
  maxParticipantsLimit: number;
  /** The saved tournament, when editing. */
  current?: TournamentSettings & { status: 'ACTIVE' | 'CANCELLED' };
  /** Participants in it now (editing). */
  participants?: number;
}

/** Which settings can still change, by phase. */
const EDITABLE: Record<
  TournamentPhase,
  ReadonlySet<keyof TournamentSettings>
> = {
  upcoming: new Set<keyof TournamentSettings>([
    'name',
    'description',
    'rules',
    'prizes',
    'isPublic',
    'code',
    'capitalP',
    'startsAt',
    'endsAt',
    'joinUntil',
    'maxParticipants',
    'segments',
    'minTrades',
    'joinQuestion',
    'showStandings',
  ]),
  // Once trading has begun, what people signed up for stays: the capital,
  // the start, what can be traded, the trades needed and the question.
  live: new Set<keyof TournamentSettings>([
    'name',
    'description',
    'rules',
    'prizes',
    'isPublic',
    'code',
    'endsAt',
    'joinUntil',
    'maxParticipants',
    'showStandings',
  ]),
  ended: new Set<keyof TournamentSettings>([
    'name',
    'description',
    'prizes',
    'showStandings',
  ]),
  cancelled: new Set<keyof TournamentSettings>([
    'name',
    'description',
    'prizes',
  ]),
};

const LOCKED_MESSAGE: Partial<Record<keyof TournamentSettings, string>> = {
  capitalP:
    "The starting capital can't change once the tournament has started.",
  startsAt: "The start can't move once the tournament has started.",
  segments: "What can be traded can't change once the tournament has started.",
  minTrades:
    "The trades needed to be ranked can't change once the tournament has started.",
  joinQuestion:
    "The join question can't change once the tournament has started.",
};

/** The organizer's form as sent (JSON) → settings, and what's wrong with it. */
export function parseSettings(
  body: unknown,
  ctx: SettingsContext,
): { settings: TournamentSettings; problems: SettingsProblem[] } {
  const b = (body && typeof body === 'object' ? body : {}) as Record<
    string,
    unknown
  >;
  const problems: SettingsProblem[] = [];
  const add = (field: SettingsProblem['field'], message: string) =>
    problems.push({ field, message });

  const name = text(b.name);
  if (name.length < 3 || name.length > 80) {
    add('name', 'Give the tournament a name of 3–80 characters.');
  }
  const description = text(b.description);
  if (description.length > 1000) {
    add('description', 'Keep the description under 1,000 characters.');
  }
  const rules = text(b.rules);
  if (rules.length < 10) {
    add('rules', 'Write the rules everyone accepts when they join.');
  } else if (rules.length > 5000) {
    add('rules', 'Keep the rules under 5,000 characters.');
  }
  const prizes = text(b.prizes);
  if (prizes.length > 1000) {
    add('prizes', 'Keep the prizes under 1,000 characters.');
  }

  const codeRaw = normalizeCode(b.code);
  const code = codeRaw || null;
  if (code && !CODE_RE.test(code)) {
    add('code', 'Use 6–12 letters and digits for the join code.');
  }

  const capital = numberOf(b.capital);
  let capitalP = BigInt(DEFAULT_CAPITAL) * 100n;
  if (capital === null || !Number.isInteger(capital)) {
    add('capital', 'Enter the starting capital in whole rupees.');
  } else if (capital < CAPITAL_MIN || capital > CAPITAL_MAX) {
    add(
      'capital',
      `The starting capital can be ₹${CAPITAL_MIN.toLocaleString('en-IN')} to ₹${CAPITAL_MAX.toLocaleString('en-IN')}.`,
    );
  } else {
    capitalP = BigInt(capital) * 100n;
  }

  const startsAt = dateOf(b.startsAt);
  const endsAt = dateOf(b.endsAt);
  const joinUntilRaw = text(b.joinUntil) ? dateOf(b.joinUntil) : undefined;
  if (!startsAt) add('startsAt', 'Choose when the tournament starts.');
  if (!endsAt) add('endsAt', 'Choose when the tournament ends.');
  if (joinUntilRaw === null) {
    add('joinUntil', "That isn't a valid date and time.");
  }
  const now = ctx.now.getTime();
  const fallback = new Date(now);
  const s = startsAt ?? fallback;
  const e = endsAt ?? fallback;
  const joinUntil = joinUntilRaw ?? s;
  if (startsAt && endsAt) {
    const length = e.getTime() - s.getTime();
    if (length < MIN_DURATION_MS) {
      add('endsAt', 'Make the tournament at least an hour long.');
    } else if (length > MAX_DURATION_MS) {
      add('endsAt', 'A tournament can run for a year at most.');
    }
    if (joinUntil > e) {
      add('joinUntil', 'Joining has to close by the end of the tournament.');
    }
  }

  const maxParticipants = numberOf(b.maxParticipants);
  if (
    maxParticipants === null ||
    !Number.isInteger(maxParticipants) ||
    maxParticipants < 2
  ) {
    add('maxParticipants', 'Allow at least 2 participants.');
  } else if (maxParticipants > ctx.maxParticipantsLimit) {
    add(
      'maxParticipants',
      `Your account can host up to ${ctx.maxParticipantsLimit.toLocaleString('en-IN')} participants per tournament. Write to us for more.`,
    );
  } else if (
    ctx.participants !== undefined &&
    maxParticipants < ctx.participants
  ) {
    add(
      'maxParticipants',
      `${ctx.participants} people have already joined, so the limit can't be lower.`,
    );
  }

  const rawSegments = Array.isArray(b.segments) ? b.segments : [];
  const segments = SEGMENTS.filter((s) => rawSegments.includes(s));
  if (segments.length === 0) {
    add('segments', 'Choose at least one thing participants can trade.');
  }

  const minTrades = numberOf(b.minTrades ?? 0);
  if (
    minTrades === null ||
    !Number.isInteger(minTrades) ||
    minTrades < 0 ||
    minTrades > MAX_MIN_TRADES
  ) {
    add('minTrades', `Enter 0 to ${MAX_MIN_TRADES} trades.`);
  }

  const joinQuestion = text(b.joinQuestion);
  if (joinQuestion.length > 80) {
    add('joinQuestion', 'Keep the join question under 80 characters.');
  }

  const settings: TournamentSettings = {
    name,
    description: description || null,
    rules,
    prizes: prizes || null,
    isPublic: b.isPublic === true || b.isPublic === 'true',
    code,
    capitalP,
    startsAt: s,
    endsAt: e,
    joinUntil,
    maxParticipants:
      maxParticipants !== null && Number.isInteger(maxParticipants)
        ? maxParticipants
        : 0,
    segments: [...segments],
    minTrades:
      minTrades !== null && Number.isInteger(minTrades) ? minTrades : 0,
    joinQuestion: joinQuestion || null,
    // A portal page opened before this switch existed leaves it as it is.
    showStandings:
      b.showStandings === undefined
        ? (ctx.current?.showStandings ?? false)
        : b.showStandings === true || b.showStandings === 'true',
  };

  const current = ctx.current;
  if (!current) {
    // A new tournament.
    if (startsAt && s.getTime() < now - SKEW_MS) {
      add('startsAt', 'Choose a start in the future.');
    }
    if (startsAt && endsAt && joinUntil.getTime() <= now) {
      add('joinUntil', 'Joining would already be closed. Choose a later time.');
    }
    return { settings, problems };
  }

  // Editing: what can no longer change keeps its saved value.
  const phase = phaseOf(current, ctx.now);
  const editable = EDITABLE[phase];
  for (const key of Object.keys(settings) as (keyof TournamentSettings)[]) {
    if (editable.has(key)) continue;
    if (key === 'code' && settings.code === null) continue;
    if (!sameValue(settings[key], current[key])) {
      const message =
        phase === 'ended' || phase === 'cancelled'
          ? `Only the name, description${phase === 'ended' ? ', prizes and the standings on the website' : ' and prizes'} can change now.`
          : (LOCKED_MESSAGE[key] ??
            "This can't change once the tournament has started.");
      add(key === 'capitalP' ? 'capital' : key, message);
    }
    (settings as unknown as Record<string, unknown>)[key] = current[key];
  }
  if (phase === 'upcoming') {
    if (
      startsAt &&
      s.getTime() !== current.startsAt.getTime() &&
      s.getTime() < now - SKEW_MS
    ) {
      add('startsAt', 'Choose a start in the future.');
    }
  } else if (phase === 'live') {
    if (
      endsAt &&
      e.getTime() !== current.endsAt.getTime() &&
      e.getTime() < now + END_NOTICE_MS
    ) {
      add(
        'endsAt',
        'A live tournament can end 5 minutes from now at the earliest. To stop it at once, cancel it.',
      );
    }
  }
  return { settings, problems };
}

function sameValue(a: unknown, b: unknown): boolean {
  if (a instanceof Date && b instanceof Date)
    return a.getTime() === b.getTime();
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}

function text(v: unknown): string {
  return typeof v === 'string' ? v.trim() : '';
}

function numberOf(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v.replace(/[,\s₹]/g, ''));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** An ISO date-time with its offset; null when it doesn't parse. */
function dateOf(v: unknown): Date | null {
  if (typeof v !== 'string' || !v.trim()) return null;
  const d = new Date(v.trim());
  return Number.isNaN(d.getTime()) ? null : d;
}

// ─── The ranking ──────────────────────────────────────────────────────

export type EntryStatus = 'ACTIVE' | 'LEFT' | 'REMOVED';

export interface StandingInput {
  entryId: string;
  status: EntryStatus;
  equityP: bigint;
  /** Their own filled orders (automatic square-offs don't count). */
  trades: number;
}

export interface Standing extends StandingInput {
  returnPct: number;
  /** Made the trades needed (always true when none are). */
  qualified: boolean;
  /** 1 = first. Null: not ranked (left, removed, or too few trades). */
  rank: number | null;
}

export function returnPctOf(equityP: bigint, capitalP: bigint): number {
  if (capitalP <= 0n) return 0;
  return (Number(equityP - capitalP) / Number(capitalP)) * 100;
}

/**
 * Ranks by return on the starting capital. Everyone starts with the same
 * capital, so the return orders exactly as equity does, and equal equity
 * shares a rank (1, 2, 2, 4). Only participants still in the race with
 * enough trades are ranked; the list is ranked rows first, then those
 * short of trades (best first), then those who left or were removed.
 */
export function rankStandings(
  rows: StandingInput[],
  capitalP: bigint,
  minTrades: number,
): Standing[] {
  const all = rows.map<Standing>((r) => ({
    ...r,
    returnPct: returnPctOf(r.equityP, capitalP),
    qualified: r.trades >= minTrades,
    rank: null,
  }));
  const byEquity = (a: Standing, b: Standing) =>
    a.equityP === b.equityP ? 0 : a.equityP > b.equityP ? -1 : 1;
  const ranked = all
    .filter((s) => s.status === 'ACTIVE' && s.qualified)
    .sort(byEquity);
  ranked.forEach((s, i) => {
    const prev = ranked[i - 1];
    s.rank = prev && prev.equityP === s.equityP ? prev.rank : i + 1;
  });
  const short = all
    .filter((s) => s.status === 'ACTIVE' && !s.qualified)
    .sort(byEquity);
  const out = all.filter((s) => s.status !== 'ACTIVE').sort(byEquity);
  return [...ranked, ...short, ...out];
}
