import { NewsAssignmentStatus, NewsStatus } from '@prisma/client';
import { SYSTEM_ROLES } from '../../rbac/rbac.catalog';
import { StaffPrincipal } from '../../staff/staff-request';
import { ArticleAccessView, capabilities } from './article-access';

function staff(role: string, staffId = `${role}-id`): StaffPrincipal {
  const def = SYSTEM_ROLES.find((r) => r.key === role);
  if (!def) throw new Error(role);
  return {
    sessionId: 's',
    staffId,
    userId: `${staffId}-user`,
    email: null,
    displayName: role,
    roles: [role],
    permissions: new Set<string>(def.permissions),
    ip: null,
    userAgent: null,
  };
}

const writer = staff('CONTENT_WRITER', 'writer');
const otherWriter = staff('CONTENT_WRITER', 'other');
const editor = staff('EDITOR', 'editor');
const seo = staff('SEO_MANAGER', 'seo');
const viewer = staff('VIEWER', 'viewer');

const article = (
  status: NewsStatus,
  over: Partial<ArticleAccessView> = {},
): ArticleAccessView => ({
  status,
  createdById: 'writer',
  firstPublishedAt: null,
  assignments: [],
  ...over,
});

describe('article capabilities', () => {
  it('lets writers work on their own drafts but never publish them', () => {
    const c = capabilities(article(NewsStatus.DRAFT), writer);
    expect(c).toMatchObject({
      read: true,
      edit: true,
      submit: true,
      review: false,
      publish: false,
      schedule: false,
    });
    expect(capabilities(article(NewsStatus.APPROVED), writer)).toMatchObject({
      edit: false,
      publish: false,
    });
  });

  it("hides other writers' work unless it is assigned to them", () => {
    expect(capabilities(article(NewsStatus.DRAFT), otherWriter).read).toBe(
      false,
    );
    const assigned = article(NewsStatus.DRAFT, {
      assignments: [
        {
          assigneeId: 'other',
          role: 'WRITER',
          status: NewsAssignmentStatus.OPEN,
        },
      ],
    });
    expect(capabilities(assigned, otherWriter)).toMatchObject({
      read: true,
      edit: true,
      ownWork: true,
    });
    const cancelled = article(NewsStatus.DRAFT, {
      assignments: [
        {
          assigneeId: 'other',
          role: 'WRITER',
          status: NewsAssignmentStatus.CANCELLED,
        },
      ],
    });
    expect(capabilities(cancelled, otherWriter).read).toBe(false);
  });

  it('locks a story for its writer while it is in review', () => {
    expect(capabilities(article(NewsStatus.IN_REVIEW), writer)).toMatchObject({
      edit: false,
      withdraw: true,
    });
    expect(capabilities(article(NewsStatus.IN_REVIEW), editor)).toMatchObject({
      edit: true,
      review: true,
      publish: true,
    });
  });

  it('keeps editors from signing off their own stories (separation of duties)', () => {
    const own = article(NewsStatus.IN_REVIEW, { createdById: 'editor' });
    expect(capabilities(own, editor)).toMatchObject({
      review: false,
      publish: false,
      schedule: false,
    });
    const approvedOwn = article(NewsStatus.APPROVED, { createdById: 'editor' });
    expect(capabilities(approvedOwn, editor).publish).toBe(false);
    // Unless explicitly granted news.publish_own.
    const trusted = {
      ...editor,
      permissions: new Set([...editor.permissions, 'news.publish_own']),
    };
    expect(capabilities(own, trusted)).toMatchObject({
      review: true,
      publish: true,
    });
  });

  it('only deletes never-published stories', () => {
    const chief = staff('SUPER_ADMIN', 'chief');
    expect(capabilities(article(NewsStatus.DRAFT), chief).delete).toBe(true);
    expect(
      capabilities(
        article(NewsStatus.ARCHIVED, { firstPublishedAt: new Date() }),
        chief,
      ).delete,
    ).toBe(false);
    expect(capabilities(article(NewsStatus.PUBLISHED), chief).delete).toBe(
      false,
    );
  });

  it('gives SEO managers the SEO fields but not the story', () => {
    const c = capabilities(article(NewsStatus.PUBLISHED), seo);
    expect(c).toMatchObject({
      read: true,
      edit: false,
      editSeo: true,
      publish: false,
    });
  });

  it('keeps viewers read-only', () => {
    const c = capabilities(article(NewsStatus.PUBLISHED), viewer);
    expect(c.read).toBe(true);
    const actions = Object.entries(c).filter(
      ([k, v]) => k !== 'read' && k !== 'ownWork' && v,
    );
    expect(actions).toEqual([]);
  });
});
