import { UserStatus } from '@prisma/client';
import {
  EMPTY_ACCOUNT,
  hasRealName,
  isRemindable,
  isStageFilter,
  listInWords,
  missingDetails,
  profileComplete,
  signupStage,
  stageSql,
  STAGE_FILTERS,
  type StageFields,
} from './signup-stage';
import { UsersService } from './users.service';

const base: StageFields = {
  status: UserStatus.ACTIVE,
  displayName: 'Asha Rao',
  emailAlias: 'asha@example.com',
  emailVerified: true,
  passwordHash: 'scrypt$x',
  phone: '+919800000001',
};
const user = (patch: Partial<StageFields>): StageFields => ({
  ...base,
  ...patch,
});

describe('signup stages', () => {
  it('knows the placeholder name from a real one', () => {
    expect(hasRealName('Trader-7QX2')).toBe(false);
    expect(hasRealName('  Trader-7QX2 ')).toBe(false);
    expect(hasRealName('')).toBe(false);
    expect(hasRealName('   ')).toBe(false);
    expect(hasRealName(null)).toBe(false);
    expect(hasRealName('Trader-Joe')).toBe(true);
    expect(hasRealName('trader-7qx2')).toBe(true);
    expect(hasRealName('Asha')).toBe(true);
  });

  it('agrees with UsersService.isProfileComplete (the app’s rule)', () => {
    const users = new UsersService({} as never);
    const cases = [
      user({}),
      user({ displayName: 'Trader-AB12' }),
      user({ phone: null }),
      user({ emailAlias: null }),
      user({ displayName: null }),
      user({ displayName: '  ' }),
    ];
    for (const c of cases) {
      expect(users.isProfileComplete(c)).toBe(profileComplete(c));
    }
    expect(profileComplete(cases[0])).toBe(true);
    expect(cases.slice(1).every((c) => !profileComplete(c))).toBe(true);
  });

  it('classifies every kind of account', () => {
    expect(signupStage(user({}))).toBe('complete');
    // Email sign-up, code never entered.
    expect(
      signupStage(
        user({ emailVerified: false, displayName: 'Trader-AB12', phone: null }),
      ),
    ).toBe('unverified');
    // Verified email, still the placeholder name / no phone.
    expect(signupStage(user({ displayName: 'Trader-AB12' }))).toBe(
      'incomplete',
    );
    expect(signupStage(user({ phone: null }))).toBe('incomplete');
    // Google: verified, no password, no phone yet.
    expect(signupStage(user({ passwordHash: null, phone: null }))).toBe(
      'incomplete',
    );
    // Phone sign-in with an unconfirmed contact email: not "unverified"
    // (that is email sign-ups only, which have a password).
    expect(
      signupStage(
        user({
          passwordHash: null,
          emailVerified: false,
          displayName: 'Trader-AB12',
        }),
      ),
    ).toBe('incomplete');
    // Released alias: nothing left to reach.
    expect(
      signupStage(
        user({ emailAlias: null, phone: null, emailVerified: false }),
      ),
    ).toBe('no-contact');
    // Deleted wins over everything.
    expect(
      signupStage(
        user({ status: UserStatus.DELETED, emailAlias: null, phone: null }),
      ),
    ).toBe('deleted');
    // Blocked accounts keep their stage (reminders skip them separately).
    expect(signupStage(user({ status: UserStatus.BLOCKED, phone: null }))).toBe(
      'incomplete',
    );
  });

  it('says what an unfinished profile needs', () => {
    expect(
      listInWords(
        missingDetails(user({ displayName: 'Trader-AB12', phone: null })),
      ),
    ).toBe('your name and your mobile number');
    expect(listInWords(missingDetails(user({ phone: null })))).toBe(
      'your mobile number',
    );
    expect(
      listInWords(
        missingDetails(
          user({ displayName: null, phone: null, emailAlias: null }),
        ),
      ),
    ).toBe('your name, your mobile number and your email address');
    expect(listInWords([])).toBe('');
  });

  it('narrows request values', () => {
    expect(STAGE_FILTERS.every(isStageFilter)).toBe(true);
    expect(isStageFilter('nope')).toBe(false);
    expect(isStageFilter(undefined)).toBe(false);
    expect(isRemindable('unverified')).toBe(true);
    expect(isRemindable('incomplete')).toBe(true);
    expect(isRemindable('empty')).toBe(false);
    expect(isRemindable('no-contact')).toBe(false);
  });

  it('writes each filter as SQL with no values to bind', () => {
    for (const f of STAGE_FILTERS) {
      const sql = stageSql(f);
      // Prisma 7 exports Sql only as a type; check the shape instead.
      expect(typeof sql.text).toBe('string');
      expect(sql.values).toEqual([]);
    }
    expect(stageSql('all').text).toBe('true');
    expect(stageSql('deleted').text).toContain(`u.status = 'DELETED'`);
    // The placeholder test reaches Postgres with single backslashes.
    expect(stageSql('incomplete').text).toContain(
      `u."displayName" ~ '^\\s*Trader-[A-Z0-9]{4}\\s*$'`,
    );
    const empty = stageSql('empty').text;
    for (const t of [
      'orders',
      'positions',
      'rooms',
      'room_members',
      'wallet_credits',
      'staff_profiles',
      '"referredById"',
      '"firebaseUid" IS NULL',
      '"lastLoginAt" IS NULL',
    ]) {
      expect(empty).toContain(t);
    }
  });

  it('guards the delete with the same rule, typed', () => {
    expect(EMPTY_ACCOUNT).toMatchObject({
      status: { not: UserStatus.DELETED },
      emailAlias: null,
      phone: null,
      firebaseUid: null,
      lastLoginAt: null,
      orders: { none: {} },
      positions: { none: {} },
      ownedRooms: { none: {} },
      roomMemberships: { none: {} },
      walletCredits: { none: {} },
      referrals: { none: {} },
      staffProfile: { is: null },
    });
  });
});
