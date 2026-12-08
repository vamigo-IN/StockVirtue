// LOCAL TEST FILE (W7 M7.2, addendum §7.3; the §10.1 "rbac.catalog.spec.ts" cases for
// the two W7 keys, kept here because that spec is the owner's): run it, never stage it.
import { PERMISSIONS, SUPER_ADMIN, SYSTEM_ROLES } from '../rbac/rbac.catalog';

const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key);
const holders = (perm: string) => SYSTEM_ROLES.filter((r) => (r.permissions as readonly string[]).includes(perm)).map((r) => r.key);

describe('the W7 permission keys (§7.3)', () => {
  it('are in the catalogue, well formed, with the descriptions the Roles page shows', () => {
    const byKey = new Map(PERMISSIONS.map((p) => [p.key as string, p.description]));
    for (const key of ['legal.manage', 'legal.material']) {
      expect(key).toMatch(/^[a-z]+\.[a-z_]+$/);
      expect(byKey.has(key)).toBe(true);
    }
    expect(byKey.get('legal.manage')).toBe(
      'Edit and publish the terms, the disclaimer, the privacy requests page and the legal lines in the footer, About and Contact, and publish small fixes to the privacy notice',
    );
    expect(byKey.get('legal.material')).toBe(
      'Publish a material change to the privacy notice (every app user must read and accept it again), or a minor change bigger than a small fix, and switch the app notice gate on or off',
    );
  });

  it('legal.material is held by the Super Admin only', () => {
    expect(holders('legal.material')).toEqual([SUPER_ADMIN]);
  });

  it('legal.manage is held by the Super Admin and the Admin only (no editorial role)', () => {
    expect(holders('legal.manage').sort()).toEqual(['ADMIN', SUPER_ADMIN].sort());
  });

  it('the Viewer gets neither, nor site.manage', () => {
    const viewer = role('VIEWER')?.permissions as readonly string[];
    expect(viewer).toContain('settings.read');
    for (const k of ['legal.manage', 'legal.material', 'site.manage']) expect(viewer).not.toContain(k);
  });
});
