import { generateKeyPairSync, KeyObject, sign } from 'node:crypto';
import { Prisma, RewardedAdTicket } from '@prisma/client';
import {
  AD_PLACES,
  appView,
  defaultSettings,
  parseSettings,
  settingsChanges,
  settingsFromForm,
  ssvCallbackUrl,
} from './app-ads.config';
import {
  AdmobKeysService,
  parseVerifierKeys,
  readSsvParams,
  splitSignedQuery,
  ssvSignatureValid,
} from './admob-ssv';
import { RewardedTicketsService } from './rewarded-tickets.service';

// ─── Settings ─────────────────────────────────────────────────────────────

/** A complete, valid admin form (urlencoded strings). */
function form(over: Record<string, unknown> = {}): Record<string, unknown> {
  const f: Record<string, unknown> = {
    _csrf: 'token',
    version: '3',
    enabled: 'on',
    personalised: 'on',
    maxRating: 'T',
    unit_android_banner: 'ca-app-pub-1234567890123456/1111111111',
    unit_android_native: ' ca-app-pub-1234567890123456/2222222222 ',
    unit_android_rewarded: 'ca-app-pub-1234567890123456/3333333333',
    unit_ios_banner: '',
    unit_ios_native: '',
    unit_ios_rewarded: '',
    newsAfter: '2',
    ordersAfter: '5',
    storyEvery: '4',
    storyMax: '2',
    newsListEvery: '8',
    lessonBonus: '₹25,000',
    rewardedAds: 'on',
    verify: 'ssv',
    retryWithAd: 'on',
  };
  for (const p of AD_PLACES) f[`place_${p.id}`] = p.default;
  f.place_orders_list = 'banner';
  f.place_profile = 'off';
  return { ...f, ...over };
}

describe('ad settings', () => {
  it('reads a missing or broken row as the defaults (ads off, test ads)', () => {
    expect(parseSettings(null)).toEqual(defaultSettings());
    expect(parseSettings('nonsense')).toEqual(defaultSettings());
    const d = defaultSettings();
    expect(d.enabled).toBe(false);
    expect(d.testMode).toBe(true);
    expect(d.personalised).toBe(false);
    expect(Object.keys(d.places)).toEqual(AD_PLACES.map((p) => p.id));
  });

  it('keeps good values and drops bad ones one by one', () => {
    const s = parseSettings({
      enabled: true,
      testMode: 'yes', // not a boolean: default
      maxRating: 'X', // unknown: default
      units: {
        android: {
          banner: 'ca-app-pub-1234567890123456/1111111111',
          native: 'not-an-id',
        },
      },
      places: { home_news: 'native', story: 'native', rooms: 'off' },
      newsAfter: 99, // out of range: default
      ordersAfter: 7,
      storyEvery: 1, // below the minimum: default
      storyMax: 2,
      newsListEvery: 21, // above the maximum: default
      rewards: { lessonBonus: 2.5, verify: 'ssv', noAdFallback: false },
    });
    expect(s.enabled).toBe(true);
    expect(s.testMode).toBe(true);
    expect(s.maxRating).toBe('PG');
    expect(s.units.android).toEqual({
      banner: 'ca-app-pub-1234567890123456/1111111111',
      native: '',
      rewarded: '',
    });
    expect(s.places.home_news).toBe('native');
    // A bottom place can't take a native ad.
    expect(s.places.story).toBe('banner');
    expect(s.places.rooms).toBe('off');
    expect(s.newsAfter).toBe(3);
    expect(s.ordersAfter).toBe(7);
    expect(s.storyEvery).toBe(3);
    expect(s.storyMax).toBe(2);
    expect(s.newsListEvery).toBe(5);
    // A stored row from before the in-story and news-list places gets their
    // defaults.
    expect(s.places.story_inline).toBe('native');
    expect(s.places.news_list).toBe('native');
    expect(s.rewards.lessonBonus).toBe(10_000);
    expect(s.rewards.verify).toBe('ssv');
    expect(s.rewards.noAdFallback).toBe(false);
    expect(s.rewards.rewardedAds).toBe(true);
  });

  it('turns the admin form into settings', () => {
    const { settings, problems } = settingsFromForm(form());
    expect(problems).toEqual([]);
    expect(settings.enabled).toBe(true);
    // Unticked boxes are absent from a form post.
    expect(settings.testMode).toBe(false);
    expect(settings.rewards.noAdFallback).toBe(false);
    expect(settings.personalised).toBe(true);
    expect(settings.maxRating).toBe('T');
    expect(settings.units.android.native).toBe(
      'ca-app-pub-1234567890123456/2222222222',
    );
    expect(settings.units.ios).toEqual({
      banner: '',
      native: '',
      rewarded: '',
    });
    expect(settings.places.orders_list).toBe('banner');
    expect(settings.places.profile).toBe('off');
    expect(settings.newsAfter).toBe(2);
    expect(settings.ordersAfter).toBe(5);
    expect(settings.storyEvery).toBe(4);
    expect(settings.storyMax).toBe(2);
    expect(settings.places.story_inline).toBe('native');
    expect(settings.newsListEvery).toBe(8);
    expect(settings.places.news_list).toBe('native');
    expect(settings.rewards.lessonBonus).toBe(25_000);
    expect(settings.rewards.verify).toBe('ssv');
    // What the form saves reads back the same.
    expect(parseSettings(JSON.parse(JSON.stringify(settings)))).toEqual(
      settings,
    );
  });

  it('names every bad field and saves none of it', () => {
    const { problems, typedUnits } = settingsFromForm(
      form({
        unit_ios_banner: 'ca-app-pub-123/456',
        place_story: 'native',
        place_home_news: 'popup',
        maxRating: 'R',
        verify: 'maybe',
        newsAfter: '0',
        ordersAfter: '4.5',
        storyEvery: '11',
        storyMax: '4',
        newsListEvery: '2',
        lessonBonus: '100001',
      }),
    );
    expect(problems.map((p) => p.field).sort()).toEqual(
      [
        'lessonBonus',
        'maxRating',
        'newsAfter',
        'newsListEvery',
        'ordersAfter',
        'place_home_news',
        'place_story',
        'storyEvery',
        'storyMax',
        'unit_ios_banner',
        'verify',
      ].sort(),
    );
    // The typed id comes back so the person can fix it.
    expect(typedUnits.unit_ios_banner).toBe('ca-app-pub-123/456');
  });

  it('accepts a zero bonus (bonuses off)', () => {
    const { settings, problems } = settingsFromForm(form({ lessonBonus: '0' }));
    expect(problems).toEqual([]);
    expect(settings.rewards.lessonBonus).toBe(0);
  });

  it('tells the app where story ads go', () => {
    const s = settingsFromForm(form()).settings;
    const view = appView(s);
    expect(view.places.story_inline).toBe('native');
    expect(view.storyEvery).toBe(4);
    expect(view.storyMax).toBe(2);
  });

  it('tells the app where All news ads go', () => {
    const view = appView(settingsFromForm(form()).settings);
    expect(view.places.news_list).toBe('native');
    expect(view.newsListEvery).toBe(8);
    expect(appView(defaultSettings()).newsListEvery).toBe(5);
  });

  it('tells the app whether a claim needs an ad', () => {
    const s = settingsFromForm(form()).settings;
    expect(appView(s).rewards).toEqual({
      lessonBonus: 25_000,
      needsAd: true,
      verify: 'ssv',
      noAdFallback: false,
      retryWithAd: true,
    });
    const off = { ...s, enabled: false };
    expect(appView(off).rewards.needsAd).toBe(false);
    expect(appView(off).rewards.retryWithAd).toBe(false);
    const noAds = { ...s, rewards: { ...s.rewards, rewardedAds: false } };
    expect(appView(noAds).rewards.needsAd).toBe(false);
  });

  it('describes a save for the audit log', () => {
    const before = defaultSettings();
    const after = settingsFromForm(form()).settings;
    const text = settingsChanges(before, after);
    expect(text).toContain('enabled: off → on');
    expect(text).toContain(
      'android.banner: (empty) → ca-app-pub-1234567890123456/1111111111',
    );
    expect(text).toContain('place.profile: banner → off');
    expect(text).toContain('storyEvery: 3 → 4');
    expect(text).toContain('storyMax: 3 → 2');
    expect(text).toContain('newsListEvery: 5 → 8');
    expect(text).toContain('lessonBonus: 10000 → 25000');
    expect(settingsChanges(after, after)).toBe('no changes');
  });

  it('builds the callback URL from the public API address', () => {
    expect(ssvCallbackUrl(undefined)).toBe(
      'https://api.stockvirtue.com/api/app/ads/ssv',
    );
    expect(ssvCallbackUrl('https://api.example.com/api/')).toBe(
      'https://api.example.com/api/app/ads/ssv',
    );
  });
});

// ─── AdMob server-side verification ───────────────────────────────────────

const KEY_ID = '3335741209';

function keyPair(): { publicKey: KeyObject; privateKey: KeyObject } {
  return generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
}

function signed(
  privateKey: KeyObject,
  params: [string, string][],
  opts: { keyId?: string; signDecoded?: boolean } = {},
): string {
  const message = params
    .map(([k, v]) => `${k}=${encodeURIComponent(v)}`)
    .join('&');
  const data = opts.signDecoded ? decodeURIComponent(message) : message;
  const sig = sign('sha256', Buffer.from(data, 'utf8'), {
    key: privateKey,
    dsaEncoding: 'der',
  }).toString('base64url');
  return `${message}&signature=${sig}&key_id=${opts.keyId ?? KEY_ID}`;
}

function reward(ticket: string | null, userId = 'user-1'): [string, string][] {
  const p: [string, string][] = [
    ['ad_network', '5450213213286189855'],
    ['ad_unit', '3333333333'],
  ];
  if (ticket !== null) p.push(['custom_data', ticket]);
  p.push(
    ['reward_amount', '1'],
    ['reward_item', 'Bonus'],
    ['timestamp', '1765180000000'],
    ['transaction_id', `tx-${ticket ?? 'none'}`],
    ['user_id', userId],
  );
  return p;
}

describe('AdMob signature checks', () => {
  const { publicKey, privateKey } = keyPair();

  it('splits off the signature and key id', () => {
    const q = signed(privateKey, reward('t1'));
    const s = splitSignedQuery(q)!;
    expect(s.keyId).toBe(KEY_ID);
    expect(s.message.endsWith('user_id=user-1')).toBe(true);
    expect(splitSignedQuery('ad_unit=1&key_id=2')).toBeNull();
    expect(splitSignedQuery('signature=abc&key_id=2')).toBeNull();
  });

  it('accepts AdMob’s signature and nothing altered', () => {
    const q = signed(privateKey, reward('t1'));
    const s = splitSignedQuery(q)!;
    expect(ssvSignatureValid(s.message, s.signature, publicKey)).toBe(true);
    const tampered = s.message.replace('reward_amount=1', 'reward_amount=9');
    expect(ssvSignatureValid(tampered, s.signature, publicKey)).toBe(false);
    const other = keyPair().publicKey;
    expect(ssvSignatureValid(s.message, s.signature, other)).toBe(false);
    expect(ssvSignatureValid(s.message, '', publicKey)).toBe(false);
    expect(ssvSignatureValid(s.message, '!!!', publicKey)).toBe(false);
  });

  it('accepts a signature over the decoded query (Google’s reference form)', () => {
    const params = reward('t1');
    params.push(['reward_item', 'Gold coins & more']);
    const q = signed(privateKey, params, { signDecoded: true });
    const s = splitSignedQuery(q)!;
    expect(s.message).toContain('Gold%20coins%20%26%20more');
    expect(ssvSignatureValid(s.message, s.signature, publicKey)).toBe(true);
  });

  it('reads the reward’s details', () => {
    const p = readSsvParams(signed(privateKey, reward('t1')));
    expect(p.customData).toBe('t1');
    expect(p.userId).toBe('user-1');
    expect(p.rewardAmount).toBe(1);
    expect(p.transactionId).toBe('tx-t1');
    expect(readSsvParams('timestamp=abc').timestamp).toBeNull();
  });

  it('reads the key server’s reply (pem or base64 DER)', () => {
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const der = publicKey.export({ type: 'spki', format: 'der' });
    const keys = parseVerifierKeys({
      keys: [
        { keyId: 1, pem },
        { keyId: 2, base64: der.toString('base64') },
        { keyId: 3, pem: 'broken' },
        { pem },
      ],
    });
    expect([...keys.keys()]).toEqual(['1', '2']);
    expect(parseVerifierKeys(null).size).toBe(0);
    expect(parseVerifierKeys({ keys: 'x' }).size).toBe(0);
  });

  it('fetches keys once for a burst of unknown key ids', async () => {
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const svc = new AdmobKeysService();
    const fetchKeys = jest.fn(() =>
      Promise.resolve({ keys: [{ keyId: Number(KEY_ID), pem }] }),
    );
    svc.fetchKeys = fetchKeys;
    const [a, b] = await Promise.all([svc.key(KEY_ID), svc.key(KEY_ID)]);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(await svc.key('999')).toBeNull();
    expect(await svc.key('999')).toBeNull();
    expect(fetchKeys).toHaveBeenCalledTimes(1);
  });

  it('keeps the keys it has when a refresh fails', async () => {
    const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const svc = new AdmobKeysService();
    svc.fetchKeys = () => Promise.resolve({ keys: [{ keyId: 7, pem }] });
    expect(await svc.key('7')).not.toBeNull();
    svc.fetchKeys = () => Promise.reject(new Error('offline'));
    const now = Date.now();
    const spy = jest.spyOn(Date, 'now').mockReturnValue(now + 25 * 3600_000);
    try {
      expect(await svc.key('7')).not.toBeNull();
    } finally {
      spy.mockRestore();
    }
  });
});

// ─── The callback: tickets ────────────────────────────────────────────────

/** Just enough of Prisma's rewardedAdTicket for the service. */
function fakePrisma() {
  const rows = new Map<string, RewardedAdTicket>();
  const txIds = new Set<string>();
  const matches = (r: RewardedAdTicket, where: Record<string, unknown>) =>
    Object.entries(where).every(([k, v]) => {
      const have = (r as unknown as Record<string, unknown>)[k];
      if (v && typeof v === 'object' && !(v instanceof Date)) {
        const op = v as { lt?: Date; gte?: Date };
        const t = (have as Date | null)?.getTime();
        if (t === undefined) return false;
        if (op.lt && !(t < op.lt.getTime())) return false;
        if (op.gte && !(t >= op.gte.getTime())) return false;
        return true;
      }
      return have === v;
    });
  const rewardedAdTicket = {
    findUnique: jest.fn(({ where }: { where: { id: string } }) =>
      Promise.resolve(rows.get(where.id) ?? null),
    ),
    create: jest.fn(
      ({
        data,
      }: {
        data: Pick<
          RewardedAdTicket,
          'id' | 'userId' | 'purpose' | 'rewardKey' | 'expiresAt'
        >;
      }) => {
        const row: RewardedAdTicket = {
          ...data,
          createdAt: new Date(),
          verifiedAt: null,
          transactionId: null,
          adUnit: null,
          usedAt: null,
        };
        rows.set(row.id, row);
        return Promise.resolve(row);
      },
    ),
    count: jest.fn(({ where }: { where: Record<string, unknown> }) =>
      Promise.resolve(
        [...rows.values()].filter((r) => matches(r, where)).length,
      ),
    ),
    deleteMany: jest.fn(({ where }: { where: Record<string, unknown> }) => {
      let count = 0;
      for (const r of [...rows.values()]) {
        if (matches(r, where)) {
          rows.delete(r.id);
          count++;
        }
      }
      return Promise.resolve({ count });
    }),
    updateMany: jest.fn(
      ({
        where,
        data,
      }: {
        where: Record<string, unknown>;
        data: Partial<RewardedAdTicket>;
      }) => {
        let count = 0;
        for (const r of rows.values()) {
          if (!matches(r, where)) continue;
          if (data.transactionId) {
            if (txIds.has(data.transactionId)) {
              return Promise.reject(
                new Prisma.PrismaClientKnownRequestError('unique', {
                  code: 'P2002',
                  clientVersion: 'test',
                }),
              );
            }
            txIds.add(data.transactionId);
          }
          Object.assign(r, data);
          count++;
        }
        return Promise.resolve({ count });
      },
    ),
  };
  return { rows, prisma: { rewardedAdTicket } };
}

describe('the AdMob callback', () => {
  const { publicKey, privateKey } = keyPair();
  const pem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  function setup() {
    const { rows, prisma } = fakePrisma();
    const keys = new AdmobKeysService();
    keys.fetchKeys = () =>
      Promise.resolve({ keys: [{ keyId: Number(KEY_ID), pem }] });
    const svc = new RewardedTicketsService(prisma as never, keys);
    const paid: string[] = [];
    let fail = false;
    svc.register('lesson_bonus', (t) => {
      if (fail) return Promise.reject(new Error('db down'));
      paid.push(t.id);
      rows.get(t.id)!.usedAt = new Date();
      return Promise.resolve();
    });
    return {
      svc,
      rows,
      paid,
      failNext: (v: boolean) => (fail = v),
    };
  }

  it('pays a confirmed ad once, however often AdMob retries', async () => {
    const { svc, rows, paid } = setup();
    const { ticket } = await svc.issue('user-1', 'lesson_bonus', 'lesson:l1');
    const q = signed(privateKey, reward(ticket));
    expect(await svc.handleCallback(q)).toEqual({
      status: 200,
      result: 'verified and paid',
    });
    expect(await svc.handleCallback(q)).toEqual({
      status: 200,
      result: 'verified, already paid',
    });
    expect(paid).toEqual([ticket]);
    const row = rows.get(ticket)!;
    expect(row.verifiedAt).not.toBeNull();
    expect(row.transactionId).toBe(`tx-${ticket}`);
    expect(row.adUnit).toBe('3333333333');
    expect(svc.lastCallback()?.status).toBe(200);
  });

  it('answers 500 when paying fails, so AdMob tries again', async () => {
    const { svc, paid, failNext } = setup();
    const { ticket } = await svc.issue('user-1', 'lesson_bonus', 'lesson:l1');
    const q = signed(privateKey, reward(ticket));
    failNext(true);
    expect((await svc.handleCallback(q)).status).toBe(500);
    failNext(false);
    expect((await svc.handleCallback(q)).status).toBe(200);
    expect(paid).toEqual([ticket]);
  });

  it('refuses a forged or altered callback', async () => {
    const { svc, paid } = setup();
    const { ticket } = await svc.issue('user-1', 'lesson_bonus', 'lesson:l1');
    const forged = signed(keyPair().privateKey, reward(ticket));
    expect((await svc.handleCallback(forged)).status).toBe(403);
    const q = signed(privateKey, reward(ticket));
    const altered = q.replace('user_id=user-1', 'user_id=user-2');
    expect((await svc.handleCallback(altered)).status).toBe(403);
    expect((await svc.handleCallback('custom_data=x')).status).toBe(400);
    const unknownKey = signed(privateKey, reward(ticket), { keyId: '42' });
    expect((await svc.handleCallback(unknownKey)).status).toBe(400);
    expect(paid).toEqual([]);
  });

  it('answers AdMob’s own test call (no custom data) without paying', async () => {
    const { svc, paid } = setup();
    const q = signed(privateKey, reward(null));
    expect(await svc.handleCallback(q)).toEqual({
      status: 200,
      result: 'verified (no ticket)',
    });
    expect(paid).toEqual([]);
  });

  it('pays nothing for a ticket named for someone else', async () => {
    const { svc, paid } = setup();
    const { ticket } = await svc.issue('user-1', 'lesson_bonus', 'lesson:l1');
    const q = signed(privateKey, reward(ticket, 'user-2'));
    expect((await svc.handleCallback(q)).status).toBe(200);
    expect(paid).toEqual([]);
  });

  it('counts one reward event once, even on two tickets', async () => {
    const { svc, paid } = setup();
    const a = (await svc.issue('user-1', 'lesson_bonus', 'lesson:l1')).ticket;
    const b = (await svc.issue('user-1', 'lesson_bonus', 'lesson:l2')).ticket;
    const params = (t: string) =>
      reward(t).map(([k, v]): [string, string] =>
        k === 'transaction_id' ? [k, 'same-tx'] : [k, v],
      );
    expect(
      (await svc.handleCallback(signed(privateKey, params(a)))).result,
    ).toBe('verified and paid');
    expect(
      (await svc.handleCallback(signed(privateKey, params(b)))).result,
    ).toBe('verified, transaction already counted');
    expect(paid).toEqual([a]);
  });

  it('limits how many ads one person starts in an hour', async () => {
    const { svc } = setup();
    for (let i = 0; i < 30; i++) {
      await svc.issue('user-1', 'lesson_bonus', `lesson:l${i}`);
    }
    await expect(
      svc.issue('user-1', 'lesson_bonus', 'lesson:x'),
    ).rejects.toMatchObject({ status: 429 });
    // Someone else is unaffected.
    await expect(
      svc.issue('user-2', 'lesson_bonus', 'lesson:x'),
    ).resolves.toBeTruthy();
  });

  it('hands a claim only this person’s unused ticket for this reward', async () => {
    const { svc, rows } = setup();
    const { ticket } = await svc.issue('user-1', 'lesson_bonus', 'lesson:l1');
    expect(await svc.forClaim('user-1', ticket, 'lesson:l1')).not.toBeNull();
    expect(await svc.forClaim('user-2', ticket, 'lesson:l1')).toBeNull();
    expect(await svc.forClaim('user-1', ticket, 'lesson:l2')).toBeNull();
    rows.get(ticket)!.usedAt = new Date();
    expect(await svc.forClaim('user-1', ticket, 'lesson:l1')).toBeNull();
  });
});
