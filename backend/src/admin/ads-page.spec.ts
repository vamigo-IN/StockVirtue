import type { Request, Response } from 'express';

// firebase-admin is ESM-only under Jest; the controller never touches it here.
jest.mock('../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

import {
  AD_PLACES,
  AppAdsSettings,
  defaultSettings,
} from '../app-ads/app-ads.config';
import { StaleAdsSettings } from '../app-ads/app-ads.service';
import { AdminController } from './admin.controller';

function form(over: Record<string, unknown> = {}): Record<string, unknown> {
  const f: Record<string, unknown> = {
    _csrf: 'token',
    version: '2',
    enabled: 'on',
    testMode: 'on',
    maxRating: 'PG',
    unit_android_banner: 'ca-app-pub-1234567890123456/1111111111',
    newsAfter: '3',
    ordersAfter: '4',
    storyEvery: '3',
    storyMax: '3',
    newsListEvery: '5',
    lessonBonus: '10000',
    rewardedAds: 'on',
    noAdFallback: 'on',
    retryWithAd: 'on',
    verify: 'app',
  };
  for (const p of AD_PLACES) f[`place_${p.id}`] = p.default;
  return { ...f, ...over };
}

function setup(opts: { stale?: boolean } = {}) {
  let saved: AppAdsSettings = defaultSettings();
  let version = 2;
  const auth = {
    verifySessionCookie: jest.fn(() => ({ aid: 'a1' })),
    findAdmin: jest.fn(() => Promise.resolve({ email: 'owner@example.com' })),
  };
  const audit = {
    log: jest.fn<Promise<void>, [entry: Record<string, unknown>]>(() =>
      Promise.resolve(),
    ),
  };
  const appAds = {
    current: jest.fn(() =>
      Promise.resolve({
        settings: saved,
        version,
        updatedAt: new Date('2026-12-08T06:00:00Z'),
      }),
    ),
    save: jest.fn((next: AppAdsSettings, v: number) => {
      if (opts.stale || v !== version) {
        // Someone else's save landed first.
        saved = { ...saved, newsAfter: 9 };
        version += 1;
        return Promise.reject(new StaleAdsSettings());
      }
      saved = next;
      version += 1;
      return Promise.resolve(version);
    }),
  };
  const rewardedTickets = {
    stats: () => Promise.resolve({ issued: 5, verified: 4, paid: 3 }),
    lastCallback: () => ({
      at: new Date('2026-12-08T06:30:00Z'),
      status: 200,
      result: 'verified and paid',
    }),
  };
  const learningRewards = {
    adminStats: () =>
      Promise.resolve({
        earned: 12,
        claimed: 7,
        paidRupees: 70_000,
        via: { ssv: 4, no_ad: 3 },
      }),
  };
  const none = {} as never;
  const ctrl = new AdminController(
    auth as never,
    none,
    none,
    none,
    none,
    audit as never,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    none,
    appAds as never,
    rewardedTickets as never,
    learningRewards as never,
  );
  const req = {
    headers: { cookie: 'sv_admin=t' },
    ip: '127.0.0.1',
    adminId: 'a1',
  } as unknown as Request;
  const mocks = {
    redirect: jest.fn<void, [url: string]>(),
    status: jest.fn().mockReturnThis(),
    type: jest.fn().mockReturnThis(),
    send: jest.fn<void, [body: string]>(),
  };
  const res = mocks as unknown as Response & typeof mocks;
  const html = () => {
    expect(mocks.send).toHaveBeenCalledTimes(1);
    return mocks.send.mock.calls[0][0];
  };
  return { ctrl, req, res, mocks, html, appAds, audit, saved: () => saved };
}

describe('admin App ads page', () => {
  const env = process.env.API_PUBLIC_URL;
  afterEach(() => {
    if (env === undefined) delete process.env.API_PUBLIC_URL;
    else process.env.API_PUBLIC_URL = env;
  });

  it('shows the settings, the callback URL and the bonus figures', async () => {
    delete process.env.API_PUBLIC_URL;
    const s = setup();
    await s.ctrl.adsPage(s.req, s.res, undefined);
    const page = s.html();
    expect(page).toContain('action="/admin/ads"');
    expect(page).toContain('name="version" value="2"');
    expect(page).toContain('https://api.stockvirtue.com/api/app/ads/ssv');
    expect(page).toContain('ADS OFF');
    expect(page).toContain('verified and paid');
    expect(page).toContain('5 ads started');
    expect(page).toContain('server-verified: 4');
    for (const p of AD_PLACES) expect(page).toContain(`name="place_${p.id}"`);
    // In-story ads: the place, and how far apart they go.
    expect(page).toContain('Between the story’s paragraphs');
    expect(page).toContain('name="storyEvery" value="3"');
    expect(page).toContain('name="storyMax" value="3"');
    // All news ads between the stories, and their spacing.
    expect(page).toContain('Between the stories in the list');
    expect(page).toContain('name="newsListEvery" value="5"');
    expect(page).not.toContain('Saved.');
  });

  it('saves a good form, logs what changed, and says so', async () => {
    const s = setup();
    await s.ctrl.saveAds(s.req, form(), s.res);
    expect(s.appAds.save).toHaveBeenCalledWith(expect.anything(), 2);
    expect(s.saved().enabled).toBe(true);
    expect(s.saved().units.android.banner).toBe(
      'ca-app-pub-1234567890123456/1111111111',
    );
    expect(s.mocks.redirect).toHaveBeenCalledWith('/admin/ads?saved=1');
    const entry = s.audit.log.mock.calls[0][0];
    expect(entry.action).toBe('app.ads.update');
    expect(entry.target).toBe('app.ads');
    expect(String(entry.detail)).toContain('enabled: off → on');
    expect(String(entry.detail)).toContain('android.banner: (empty) →');
  });

  it('shows the saved notice after the redirect', async () => {
    const s = setup();
    await s.ctrl.adsPage(s.req, s.res, '1');
    expect(s.html()).toContain('Saved.');
  });

  it('refuses a form with mistakes and keeps what was typed', async () => {
    const s = setup();
    await s.ctrl.saveAds(
      s.req,
      form({ unit_ios_native: 'ca-app-pub-oops', newsAfter: '50' }),
      s.res,
    );
    expect(s.appAds.save).not.toHaveBeenCalled();
    expect(s.audit.log).not.toHaveBeenCalled();
    expect(s.mocks.status).toHaveBeenCalledWith(400);
    const page = s.html();
    expect(page).toContain('Nothing was saved');
    expect(page).toContain('value="ca-app-pub-oops"');
    // The status line still shows what is live: ads off.
    expect(page).toContain('ADS OFF');
    expect(page).toContain('name="version" value="2"');
  });

  it('refuses a save that lost the race, showing the other one', async () => {
    const s = setup({ stale: true });
    await s.ctrl.saveAds(s.req, form(), s.res);
    expect(s.mocks.status).toHaveBeenCalledWith(409);
    expect(s.audit.log).not.toHaveBeenCalled();
    const page = s.html();
    expect(page).toContain('Someone else saved the ad settings');
    // The form now carries the newer version, and the other person's value.
    expect(page).toContain('name="version" value="3"');
    expect(page).toContain('name="newsAfter" value="9"');
  });

  it('treats a missing or odd version as stale', async () => {
    const s = setup();
    await s.ctrl.saveAds(s.req, form({ version: 'x' }), s.res);
    expect(s.appAds.save).toHaveBeenCalledWith(expect.anything(), -1);
    expect(s.mocks.status).toHaveBeenCalledWith(409);
  });
});
