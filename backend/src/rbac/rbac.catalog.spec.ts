import {
  ALL_PERMISSION_KEYS,
  customRoleKey,
  PERMISSIONS,
  SUPER_ADMIN,
  SYSTEM_ROLE_KEYS,
  SYSTEM_ROLES,
} from './rbac.catalog';

const role = (key: string) => {
  const r = SYSTEM_ROLES.find((x) => x.key === key);
  if (!r) throw new Error(`no role ${key}`);
  return new Set<string>(r.permissions);
};

describe('newsroom permission catalogue', () => {
  it('has unique, well-formed permission keys', () => {
    const keys = PERMISSIONS.map((p) => p.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const k of keys) expect(k).toMatch(/^[a-z]+\.[a-z_]+$/);
  });

  it('ships the ten default roles from the spec, each granting only known permissions', () => {
    expect(SYSTEM_ROLES.map((r) => r.key).sort()).toEqual(
      [
        'ADMIN',
        'CONTENT_WRITER',
        'EDITOR',
        'MANAGING_EDITOR',
        'MARKET_ANALYST',
        'MODERATOR',
        'NEWS_RESEARCHER',
        'SEO_MANAGER',
        'SUPER_ADMIN',
        'VIEWER',
      ].sort(),
    );
    const known = new Set<string>(ALL_PERMISSION_KEYS);
    for (const r of SYSTEM_ROLES) {
      for (const p of r.permissions) expect(known.has(p)).toBe(true);
      expect(new Set(r.permissions).size).toBe(r.permissions.length);
    }
  });

  it('gives the Super Admin everything, and keeps three powers Super-Admin-only', () => {
    expect(role(SUPER_ADMIN).size).toBe(ALL_PERMISSION_KEYS.length);
    const admin = role('ADMIN');
    for (const p of [
      'settings.code_injection',
      'security.manage',
      'roles.manage',
    ]) {
      expect(admin.has(p)).toBe(false);
    }
    expect(admin.has('news.publish')).toBe(true);
    expect(admin.has('staff.invite')).toBe(true);
  });

  it('never lets writers approve or publish (separation of duties)', () => {
    for (const key of ['CONTENT_WRITER', 'NEWS_RESEARCHER', 'MARKET_ANALYST']) {
      const perms = role(key);
      expect(perms.has('news.create')).toBe(true);
      expect(perms.has('news.submit_review')).toBe(true);
      for (const p of [
        'news.approve',
        'news.publish',
        'news.publish_own',
        'news.update_all',
        'news.read_all',
      ]) {
        expect(perms.has(p)).toBe(false);
      }
    }
  });

  it('lets editors approve and publish, but not their own work by default', () => {
    for (const key of ['EDITOR', 'MANAGING_EDITOR']) {
      const perms = role(key);
      expect(perms.has('news.approve')).toBe(true);
      expect(perms.has('news.publish')).toBe(true);
      expect(perms.has('news.publish_own')).toBe(false);
    }
  });

  it('keeps the Viewer strictly read-only', () => {
    const write =
      /\.(create|update|update_own|update_all|update_seo|delete|publish|approve|submit_review|suspend|invite|manage|send|configure|upload|schedule|unpublish|archive|assign|feature|correct|comment|code_injection)$/;
    for (const p of role('VIEWER')) expect(p).not.toMatch(write);
  });

  it('derives custom role keys that never collide with system roles', () => {
    expect(customRoleKey('Sports Desk')).toBe('CUSTOM_SPORTS_DESK');
    expect(customRoleKey('  Café & Markets!! ')).toBe('CUSTOM_CAFE_MARKETS');
    expect(customRoleKey('खेल डेस्क')).toBe('CUSTOM_ROLE');
    const long = customRoleKey('A'.repeat(80));
    expect(long.length).toBeLessThanOrEqual(41);
    for (const name of ['Editor', 'Super Admin', 'x', 'Wire / Desk 2']) {
      const key = customRoleKey(name);
      expect(key).toMatch(/^[A-Z][A-Z0-9_]{1,40}$/);
      expect(SYSTEM_ROLE_KEYS).not.toContain(key);
    }
  });
});
