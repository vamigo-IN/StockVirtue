import {
  CAPITAL_MAX,
  CODE_RE,
  joinOpen,
  normalizeCode,
  parseSettings,
  phaseOf,
  randomTournamentCode,
  rankStandings,
  RANDOM_CODE_LENGTH,
  returnPctOf,
  segmentOfExchange,
  segmentsText,
  tradingClosedReason,
  type SettingsContext,
  type StandingInput,
  type TournamentSettings,
} from './tournament-rules';

const NOW = new Date('2026-12-09T06:00:00Z');
const HOUR = 3_600_000;

const timed = (over: Partial<{ status: 'ACTIVE' | 'CANCELLED' }> = {}) => ({
  name: 'TPL',
  status: over.status ?? ('ACTIVE' as const),
  startsAt: new Date(NOW.getTime() - HOUR),
  endsAt: new Date(NOW.getTime() + HOUR),
  joinUntil: new Date(NOW.getTime() + HOUR / 2),
});

describe('segments', () => {
  it('maps exchanges to segments', () => {
    expect(segmentOfExchange('nse')).toBe('EQUITY');
    expect(segmentOfExchange('BFO')).toBe('FNO');
    expect(segmentOfExchange('MCX')).toBe('COMMODITY');
    expect(segmentOfExchange('CDS')).toBe('CURRENCY');
    expect(segmentOfExchange('XYZ')).toBeNull();
  });

  it('names them for messages', () => {
    expect(segmentsText(['EQUITY'])).toBe('Stocks (NSE, BSE)');
    expect(segmentsText(['EQUITY', 'FNO', 'CURRENCY'])).toBe(
      'Stocks (NSE, BSE), Futures & options and Currency (CDS)',
    );
    expect(segmentsText([])).toBe('nothing');
  });
});

describe('codes', () => {
  it('normalizes what people type', () => {
    expect(normalizeCode(' tpl-2026 ')).toBe('TPL2026');
    expect(normalizeCode(42)).toBe('');
  });

  it('makes codes that pass its own check', () => {
    for (let i = 0; i < 50; i++) {
      const code = randomTournamentCode();
      expect(code).toHaveLength(RANDOM_CODE_LENGTH);
      expect(CODE_RE.test(code)).toBe(true);
    }
  });
});

describe('phase and trading', () => {
  it('follows the clock and cancellation', () => {
    const t = timed();
    expect(phaseOf(t, NOW)).toBe('live');
    expect(phaseOf(t, new Date(NOW.getTime() - 2 * HOUR))).toBe('upcoming');
    expect(phaseOf(t, new Date(NOW.getTime() + 2 * HOUR))).toBe('ended');
    expect(phaseOf(timed({ status: 'CANCELLED' }), NOW)).toBe('cancelled');
  });

  it('closes joining at joinUntil', () => {
    const t = timed();
    expect(joinOpen(t, NOW)).toBe(true);
    expect(joinOpen(t, new Date(NOW.getTime() + HOUR / 2 + 1))).toBe(false);
    expect(joinOpen(timed({ status: 'CANCELLED' }), NOW)).toBe(false);
  });

  it('lets only active participants of a live tournament trade', () => {
    const t = timed();
    expect(tradingClosedReason(t, { status: 'ACTIVE' }, NOW)).toBeNull();
    expect(tradingClosedReason(t, { status: 'LEFT' }, NOW)).toMatch(/left/);
    expect(tradingClosedReason(t, { status: 'REMOVED' }, NOW)).toMatch(
      /removed/,
    );
    expect(
      tradingClosedReason(
        t,
        { status: 'ACTIVE' },
        new Date(NOW.getTime() - 2 * HOUR),
      ),
    ).toMatch(/hasn't started/);
    expect(
      tradingClosedReason(
        t,
        { status: 'ACTIVE' },
        new Date(NOW.getTime() + 2 * HOUR),
      ),
    ).toMatch(/ended/);
  });
});

describe('ranking by return', () => {
  const capitalP = 10_00_000_00n; // ₹10 lakh in paise
  const row = (
    entryId: string,
    rupees: number,
    trades = 5,
    status: StandingInput['status'] = 'ACTIVE',
  ): StandingInput => ({
    entryId,
    status,
    equityP: BigInt(rupees) * 100n,
    trades,
  });

  it('works out the return on the capital', () => {
    expect(returnPctOf(11_00_000_00n, capitalP)).toBeCloseTo(10);
    expect(returnPctOf(9_50_000_00n, capitalP)).toBeCloseTo(-5);
    expect(returnPctOf(1n, 0n)).toBe(0);
  });

  it('shares ranks on equal equity (1, 2, 2, 4)', () => {
    const out = rankStandings(
      [
        row('c', 10_20_000),
        row('a', 11_00_000),
        row('b', 10_20_000),
        row('d', 9_00_000),
      ],
      capitalP,
      0,
    );
    expect(out.map((s) => [s.entryId, s.rank])).toEqual([
      ['a', 1],
      ['c', 2],
      ['b', 2],
      ['d', 4],
    ]);
    expect(out[0].returnPct).toBeCloseTo(10);
  });

  it('ranks only active participants with enough trades', () => {
    const out = rankStandings(
      [
        row('few', 12_00_000, 1),
        row('ok', 10_10_000, 3),
        row('left', 13_00_000, 9, 'LEFT'),
        row('removed', 14_00_000, 9, 'REMOVED'),
        row('ok2', 10_50_000, 4),
      ],
      capitalP,
      3,
    );
    expect(out.map((s) => s.entryId)).toEqual([
      'ok2',
      'ok',
      'few',
      'removed',
      'left',
    ]);
    expect(out.map((s) => s.rank)).toEqual([1, 2, null, null, null]);
    expect(out.find((s) => s.entryId === 'few')?.qualified).toBe(false);
  });
});

describe('the organizer form', () => {
  const body = {
    name: 'Trading Premier League',
    rules: 'Trade fairly. One account per student.',
    capital: 10_00_000,
    startsAt: '2026-12-10T03:45:00Z',
    endsAt: '2026-12-20T10:00:00Z',
    maxParticipants: 200,
    segments: ['EQUITY', 'FNO', 'NOT_A_SEGMENT'],
    isPublic: false,
    code: 'tpl 2026',
    minTrades: 3,
    joinQuestion: 'Your roll number',
  };
  const ctx: SettingsContext = { now: NOW, maxParticipantsLimit: 500 };
  const fields = (b: unknown, c: SettingsContext = ctx) =>
    parseSettings(b, c).problems.map((p) => p.field);

  it('accepts a good tournament', () => {
    const { settings, problems } = parseSettings(body, ctx);
    expect(problems).toEqual([]);
    expect(settings.capitalP).toBe(10_00_000_00n);
    expect(settings.code).toBe('TPL2026');
    expect(settings.segments).toEqual(['EQUITY', 'FNO']);
    // Joining stays open until the start when no time is given.
    expect(settings.joinUntil.toISOString()).toBe('2026-12-10T03:45:00.000Z');
  });

  it('refuses capital outside the range', () => {
    expect(fields({ ...body, capital: 500 })).toContain('capital');
    expect(fields({ ...body, capital: CAPITAL_MAX + 1 })).toContain('capital');
    expect(fields({ ...body, capital: 1000.5 })).toContain('capital');
  });

  it('checks the dates, the limit and the markets', () => {
    expect(fields({ ...body, endsAt: '2026-12-10T04:00:00Z' })).toContain(
      'endsAt',
    );
    expect(fields({ ...body, joinUntil: '2026-12-21T00:00:00Z' })).toContain(
      'joinUntil',
    );
    expect(fields({ ...body, startsAt: '2026-12-01T03:45:00Z' })).toContain(
      'startsAt',
    );
    expect(fields({ ...body, maxParticipants: 501 })).toContain(
      'maxParticipants',
    );
    expect(fields({ ...body, segments: [] })).toContain('segments');
    expect(fields({ ...body, code: 'AB' })).toContain('code');
  });

  it('keeps what people signed up for once it is live', () => {
    const current: TournamentSettings & { status: 'ACTIVE' } = {
      ...parseSettings(body, ctx).settings,
      startsAt: new Date(NOW.getTime() - HOUR),
      status: 'ACTIVE',
    };
    const { settings, problems } = parseSettings(
      {
        ...body,
        startsAt: current.startsAt.toISOString(),
        capital: 5_00_000,
        segments: ['EQUITY'],
        name: 'TPL 2026',
      },
      { ...ctx, current, participants: 40 },
    );
    expect(problems.map((p) => p.field).sort()).toEqual([
      'capital',
      'segments',
    ]);
    expect(settings.capitalP).toBe(current.capitalP);
    expect(settings.segments).toEqual(current.segments);
    expect(settings.name).toBe('TPL 2026');
  });

  it('does not let the limit drop below who has joined', () => {
    const current: TournamentSettings & { status: 'ACTIVE' } = {
      ...parseSettings(body, ctx).settings,
      status: 'ACTIVE',
    };
    expect(
      fields(
        { ...body, maxParticipants: 30 },
        { ...ctx, current, participants: 40 },
      ),
    ).toContain('maxParticipants');
  });
});
