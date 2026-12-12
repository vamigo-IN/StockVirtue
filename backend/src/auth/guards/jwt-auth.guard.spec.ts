import 'reflect-metadata';
import { ExecutionContext, Logger, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, MODULE_METADATA, PATH_METADATA, VERSION_METADATA } from '@nestjs/common/constants';
import { AppModule } from '../../app.module';
import { NotificationsController } from '../../notifications/notifications.controller';
import { NOTICE_GATE_EXEMPT } from '../../privacy/notice-gate.decorator';
import { PrivacyController } from '../../privacy/privacy.controller';
import { StaffAuthGuard } from '../../staff/staff-auth.guard';
import { JwtAuthGuard } from './jwt-auth.guard';

// firebase-admin/auth pulls in an ESM-only package Jest can't load; the
// inventory only reads metadata (as worker.module.spec.ts does).
jest.mock('../../firebase/firebase-admin.service', () => ({
  FirebaseAdminService: class FirebaseAdminService {},
}));

Logger.overrideLogger(false);

// W7 decision 2, addendum §5.11.1–§5.11.3, §10.1 (jwt-auth.guard.spec.ts).

/** §5.11.3, exactly: the app routes that stay open for a blocked account. */
const OPEN_LIST = [
  'GET auth/me',
  'PATCH auth/me',
  'GET v1/privacy/me',
  'POST v1/privacy/me/consent',
  'PUT v1/privacy/me/analytics',
  'GET v1/privacy/me/export',
  'GET v1/privacy/me/nominee',
  'PUT v1/privacy/me/nominee',
  'DELETE v1/privacy/me/nominee',
  'GET v1/privacy/me/requests',
  'POST v1/privacy/me/requests',
  'POST v1/privacy/me/delete',
  'DELETE notifications/devices/:token',
  'PATCH notifications/preferences',
].sort();

/** Open because they don't use JwtAuthGuard at all (§5.11.3, §5.11.2). */
const NOT_GUARDED = ['POST auth/refresh', 'POST auth/logout', 'GET v1/privacy', 'POST v1/privacy/consents', 'POST v1/privacy/requests/code', 'POST v1/privacy/requests'];

interface Route {
  route: string;
  controller: string;
  guards: unknown[];
  exempt: boolean;
}

function controllersOf(root: unknown, seen = new Set<unknown>(), out = new Set<Function>()): Set<Function> {
  const mod = (root as { module?: unknown })?.module ?? root;
  if (!mod || seen.has(mod)) return out;
  seen.add(mod);
  for (const c of (Reflect.getMetadata(MODULE_METADATA.CONTROLLERS, mod as object) as Function[] | undefined) ?? []) out.add(c);
  for (const child of (Reflect.getMetadata(MODULE_METADATA.IMPORTS, mod as object) as unknown[] | undefined) ?? []) controllersOf(child, seen, out);
  return out;
}

const join = (...parts: (string | undefined)[]) =>
  parts
    .flatMap((p) => (p ?? '').split('/'))
    .filter(Boolean)
    .join('/');

function inventory(): Route[] {
  const routes: Route[] = [];
  for (const ctrl of controllersOf(AppModule)) {
    const base = Reflect.getMetadata(PATH_METADATA, ctrl) as string | string[] | undefined;
    const version = Reflect.getMetadata(VERSION_METADATA, ctrl) as string | undefined;
    const classGuards = (Reflect.getMetadata(GUARDS_METADATA, ctrl) as unknown[] | undefined) ?? [];
    const classExempt = Reflect.getMetadata(NOTICE_GATE_EXEMPT, ctrl) === true;
    for (const name of Object.getOwnPropertyNames(ctrl.prototype)) {
      if (name === 'constructor') continue;
      const handler = (ctrl.prototype as Record<string, unknown>)[name];
      if (typeof handler !== 'function') continue;
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      const method = Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod | undefined;
      if (path === undefined || method === undefined) continue;
      const handlerVersion = (Reflect.getMetadata(VERSION_METADATA, handler) as string | undefined) ?? version;
      for (const b of Array.isArray(base) ? base : [base]) {
        for (const p of Array.isArray(path) ? path : [path]) {
          routes.push({
            route: `${RequestMethod[method]} ${join(handlerVersion ? `v${handlerVersion}` : '', b, p)}`,
            controller: ctrl.name,
            guards: [...classGuards, ...((Reflect.getMetadata(GUARDS_METADATA, handler) as unknown[] | undefined) ?? [])],
            exempt: classExempt || Reflect.getMetadata(NOTICE_GATE_EXEMPT, handler) === true,
          });
        }
      }
    }
  }
  return routes;
}

describe('JwtAuthGuard and the app notice gate: the route inventory (§5.11)', () => {
  const routes = inventory();
  const guarded = routes.filter((r) => r.guards.includes(JwtAuthGuard));

  it('finds the app routes (16 controllers use JwtAuthGuard; the 15th: app ads, 8 Dec 2026; the 16th: announcements, 9 Dec 2026)', () => {
    expect(new Set(guarded.map((r) => r.controller)).size).toBe(16);
    expect(guarded.length).toBeGreaterThan(60);
    // The Home banner is gated like the rest of the app.
    const banner = routes.find((r) => r.route === 'GET app/announcements');
    expect(banner?.guards).toContain(JwtAuthGuard);
    expect(banner?.exempt).toBe(false);
  });

  it('the exempt list equals §5.11.3 exactly (everything else guarded by JwtAuthGuard is gated)', () => {
    expect(guarded.filter((r) => r.exempt).map((r) => r.route).sort()).toEqual(OPEN_LIST);
    // No route is exempt without being an app route.
    expect(routes.filter((r) => r.exempt && !r.guards.includes(JwtAuthGuard))).toEqual([]);
  });

  it('no staff, ops-console, website (site key) or public route uses JwtAuthGuard', () => {
    for (const r of guarded) {
      expect(r.guards).not.toContain(StaffAuthGuard);
      expect(r.route).not.toMatch(/^[A-Z]+ (v1\/)?(staff|admin)(\/|$)/);
      expect((r.guards as { name?: string }[]).map((g) => g?.name)).not.toContain('AdminGuard');
    }
    for (const route of NOT_GUARDED) {
      const r = routes.find((x) => x.route === route);
      expect(r).toBeDefined();
      expect(r!.guards).not.toContain(JwtAuthGuard);
    }
    // Every staff route signs in with the staff session, never the app's token.
    const staff = routes.filter((r) => /^[A-Z]+ (v1\/)?staff\//.test(r.route));
    expect(staff.length).toBeGreaterThan(20);
    expect(staff.filter((r) => r.guards.includes(JwtAuthGuard))).toEqual([]);
  });
});

describe('JwtAuthGuard behaviour (§5.11.1)', () => {
  const parent = Object.getPrototypeOf(JwtAuthGuard.prototype) as { canActivate: (ctx: ExecutionContext) => unknown };
  const user = { id: 'u1', noticeVersion: '2026-11', adultConfirmedAt: new Date() };
  const ctx = (handler: () => void, cls: Function) =>
    ({
      getHandler: () => handler,
      getClass: () => cls,
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as unknown as ExecutionContext;
  const { Reflector } = jest.requireActual('@nestjs/core') as typeof import('@nestjs/core');
  afterEach(() => jest.restoreAllMocks());

  it('a bad token is still 401 before the gate runs', async () => {
    jest.spyOn(parent, 'canActivate').mockRejectedValue(new UnauthorizedException());
    const gate = { assertOpen: jest.fn() };
    const guard = new JwtAuthGuard(new Reflector(), gate as never);
    await expect(guard.canActivate(ctx(PrivacyController.prototype.export, PrivacyController))).rejects.toBeInstanceOf(UnauthorizedException);
    expect(gate.assertOpen).not.toHaveBeenCalled();
  });

  it('gates a route without @NoticeGateExempt(), not one with it', async () => {
    jest.spyOn(parent, 'canActivate').mockResolvedValue(true);
    const refusal = Object.assign(new Error('notice_required'), { status: 403 });
    const gate = { assertOpen: jest.fn(() => { throw refusal; }) };
    const guard = new JwtAuthGuard(new Reflector(), gate as never);
    // An exempt route: the gate isn't asked.
    await expect(guard.canActivate(ctx(PrivacyController.prototype.export, PrivacyController))).resolves.toBe(true);
    expect(gate.assertOpen).not.toHaveBeenCalled();
    // A gated route (the inbox): refused.
    await expect(guard.canActivate(ctx(NotificationsController.prototype.inbox, NotificationsController))).rejects.toBe(refusal);
    expect(gate.assertOpen).toHaveBeenCalledWith(user);
  });
});

describe('the withdraw-only open routes (§5.11.3)', () => {
  const blockedGate = {
    assertOpen: jest.fn(() => {
      throw Object.assign(new Error('notice_required'), { status: 403 });
    }),
  };
  const user = { id: 'u1', noticeVersion: '2026-11', adultConfirmedAt: new Date() } as never;

  it('PUT me/analytics: enabled true while blocked → 403, false → 200', async () => {
    const consent = { setAnalytics: jest.fn(async () => user) };
    const privacy = { status: jest.fn(async () => ({ ok: true })) };
    const ctrl = new PrivacyController(privacy as never, consent as never, {} as never, {} as never, {} as never, blockedGate as never);
    await expect(ctrl.analytics(user, { enabled: true })).rejects.toMatchObject({ status: 403 });
    expect(consent.setAnalytics).not.toHaveBeenCalled();
    await expect(ctrl.analytics(user, { enabled: false })).resolves.toEqual({ ok: true });
    expect(consent.setAnalytics).toHaveBeenCalledWith('u1', false, 'app.settings');
  });

  it('PATCH notifications/preferences: tradeEmails true while blocked → 403, false → 200', async () => {
    const prisma = { user: { update: jest.fn(async () => ({ tradeEmailsOptIn: false })) } };
    const ctrl = new NotificationsController(prisma as never, {} as never, {} as never, {} as never, blockedGate as never);
    await expect(ctrl.setPreferences(user, { tradeEmails: true })).rejects.toMatchObject({ status: 403 });
    expect(prisma.user.update).not.toHaveBeenCalled();
    await expect(ctrl.setPreferences(user, { tradeEmails: false })).resolves.toEqual({ tradeEmails: false });
  });
});
