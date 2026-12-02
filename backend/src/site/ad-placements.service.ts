import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { SUPER_ADMIN } from '../rbac/rbac.catalog';
import { ClientInfo, StaffPrincipal } from '../staff/staff-request';
import {
  AD_PLACEMENT_IDS,
  AD_PLACEMENTS_KEY,
  AdPlacements,
  AdProblem,
  cleanPlacement,
  codeChanged,
  emptyPlacements,
  livePlacements,
  parsePlacements,
} from './ad-placements';

const STALE =
  'Someone else changed the ads after you opened this page. Reload to get their changes, then make yours again.';

/**
 * The news pages' ad placements (see ad-placements.ts): read by the website
 * on every news page render (cached there, refreshed when staff save),
 * edited in the portal by holders of `ads.manage`. Changing an ad's code
 * also needs `settings.code_injection`, as for the site's injected code.
 */
@Injectable()
export class AdPlacementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  async current(): Promise<{
    placements: AdPlacements;
    version: number;
    updatedAt: Date | null;
    updatedById: string | null;
  }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: AD_PLACEMENTS_KEY },
    });
    if (!row) {
      return {
        placements: emptyPlacements(),
        version: 0,
        updatedAt: null,
        updatedById: null,
      };
    }
    return {
      placements: parsePlacements(row.value),
      version: row.version,
      updatedAt: row.updatedAt,
      updatedById: row.updatedById,
    };
  }

  /** The website's view: only the places that show an ad. */
  async publicView() {
    const { placements } = await this.current();
    return { placements: livePlacements(placements) };
  }

  async forStaff(actor: StaffPrincipal) {
    const cur = await this.current();
    const updatedBy = cur.updatedById
      ? await this.prisma.staffProfile.findUnique({
          where: { id: cur.updatedById },
          select: { id: true, displayName: true },
        })
      : null;
    return {
      placements: AD_PLACEMENT_IDS.map((id) => cur.placements[id]),
      version: cur.version,
      updatedAt: cur.updatedAt,
      updatedBy,
      canEditCode: canEditCode(actor),
    };
  }

  async update(
    actor: StaffPrincipal,
    body: { version: number; placements: unknown },
    client: ClientInfo,
  ) {
    const problems: AdProblem[] = [];
    const sent = (
      body.placements &&
      typeof body.placements === 'object' &&
      !Array.isArray(body.placements)
        ? body.placements
        : {}
    ) as Record<string, unknown>;
    const unknownIds = Object.keys(sent).filter(
      (k) => !(AD_PLACEMENT_IDS as readonly string[]).includes(k),
    );
    if (unknownIds.length) {
      throw new BadRequestException(
        `Unknown ad places: ${unknownIds.join(', ')}.`,
      );
    }
    const before = await this.current();
    const next = { ...before.placements };
    for (const id of AD_PLACEMENT_IDS) {
      if (id in sent) next[id] = cleanPlacement(id, sent[id], problems);
    }
    if (problems.length) {
      throw new BadRequestException({
        message: problems[0].message,
        problems,
      });
    }
    const code = codeChanged(before.placements, next);
    if (code.length && !canEditCode(actor)) {
      throw new ForbiddenException(
        'Ads with their own code need the "settings.code_injection" permission (that code runs on the news pages). Nothing was saved.',
      );
    }
    if (before.version !== body.version) throw new ConflictException(STALE);
    const value = { placements: next } as unknown as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      if (body.version === 0) {
        try {
          await tx.siteConfig.create({
            data: {
              key: AD_PLACEMENTS_KEY,
              value,
              version: 1,
              updatedById: actor.staffId,
            },
          });
        } catch (err) {
          if (
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          ) {
            throw new ConflictException(STALE);
          }
          throw err;
        }
      } else {
        const res = await tx.siteConfig.updateMany({
          where: { key: AD_PLACEMENTS_KEY, version: body.version },
          data: {
            value,
            version: { increment: 1 },
            updatedById: actor.staffId,
          },
        });
        if (res.count === 0) throw new ConflictException(STALE);
      }
      const changed = AD_PLACEMENT_IDS.filter(
        (id) =>
          JSON.stringify(before.placements[id]) !== JSON.stringify(next[id]),
      );
      await this.audit.record(
        {
          actor: { userId: actor.userId, email: actor.email },
          action: code.length ? 'site.ads.code' : 'site.ads.update',
          entityType: 'SiteConfig',
          entityId: AD_PLACEMENTS_KEY,
          before: Object.fromEntries(
            changed.map((id) => [id, before.placements[id]]),
          ) as unknown as Prisma.InputJsonValue,
          after: Object.fromEntries(
            changed.map((id) => [id, next[id]]),
          ) as unknown as Prisma.InputJsonValue,
          meta: { changed },
          ...client,
        },
        tx,
      );
    });
    return this.forStaff(actor);
  }
}

function canEditCode(actor: StaffPrincipal): boolean {
  return (
    actor.roles.includes(SUPER_ADMIN) ||
    actor.permissions.has('settings.code_injection')
  );
}
