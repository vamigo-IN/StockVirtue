import { randomUUID } from 'node:crypto';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { isMissingTable } from './errors';
import { LegalRecordService } from './legal-record.service';
import { SCHEMA_VERSION, schemaFor } from './schemas';
import { newContext, validateContent } from './schemas/fields';
import { slugProblem } from './schemas/reserved-ids';
import {
  PUBLISHER_DRAFTS,
  PUBLISHER_DRAFTS_KEY,
  type PublisherDraft,
} from './seed/publisher-pages';
import { istDay } from './terms-notice';

export interface PublisherDraftsResult {
  /** Already made once (the marker row exists): nothing was touched. */
  done?: true;
  created: string[];
  /** Slugs left alone: the address was in use, or the text didn't pass. */
  skipped: string[];
}

const ACTOR = { userId: null, email: 'automation (publisher policy drafts)' };

/**
 * Makes the publisher policy pages (seed/publisher-pages.ts) as custom-page
 * DRAFTS at API boot, once ever: a site_config marker row records the run,
 * so a draft someone archived never comes back. A slug already used by a
 * page (or kept by one as an old address) is skipped, never overwritten.
 * Nothing is published: the newsroom reviews, finishes and publishes each
 * page under Pages. API only (SiteContentModule); a missing table is logged
 * and skipped, never failing the boot.
 */
@Injectable()
export class PublisherPagesSeeder implements OnApplicationBootstrap {
  private readonly logger = new Logger(PublisherPagesSeeder.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly legal: LegalRecordService,
    private readonly audit: AuditService,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const r = await this.run();
      if (r.created.length) {
        this.logger.log(
          `Publisher policy drafts made under Pages: ${r.created.join(', ')}.`,
        );
      }
      if (r.skipped.length) {
        this.logger.warn(
          `Publisher policy drafts not made (address in use or text refused): ${r.skipped.join(', ')}.`,
        );
      }
    } catch (err) {
      if (isMissingTable(err)) {
        this.logger.error(
          'site_cms migration not applied: publisher policy drafts not made.',
        );
        return;
      }
      this.logger.error(
        `Publisher policy drafts failed: ${(err as Error).message}`,
      );
    }
  }

  async run(now = new Date()): Promise<PublisherDraftsResult> {
    return this.prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('site-content:publisher-drafts'))`;
        const marker = await tx.siteConfig.findUnique({
          where: { key: PUBLISHER_DRAFTS_KEY },
          select: { key: true },
        });
        if (marker) return { done: true as const, created: [], skipped: [] };
        const created: string[] = [];
        const skipped: string[] = [];
        for (const page of PUBLISHER_DRAFTS) {
          const draft = this.validated(page, now);
          if (!draft) {
            skipped.push(page.slug);
            continue;
          }
          const taken = await tx.siteContent.findFirst({
            where: {
              kind: 'CUSTOM',
              OR: [{ slug: page.slug }, { previousSlugs: { has: page.slug } }],
            },
            select: { id: true },
          });
          if (taken) {
            skipped.push(page.slug);
            continue;
          }
          const id = randomUUID();
          await tx.siteContent.create({
            data: {
              id,
              key: id,
              kind: 'CUSTOM',
              status: 'DRAFT',
              slug: page.slug,
              title: page.content.title,
              schemaVersion: SCHEMA_VERSION,
              draft: draft as Prisma.InputJsonValue,
              draftVersion: 1,
              draftUpdatedAt: now,
            },
          });
          await this.audit.record(
            {
              actor: ACTOR,
              action: 'site.page.create',
              entityType: 'SiteContent',
              entityId: id,
              after: { slug: page.slug, title: page.content.title },
              meta: { seed: PUBLISHER_DRAFTS_KEY },
            },
            tx,
          );
          created.push(page.slug);
        }
        await tx.siteConfig.create({
          data: {
            key: PUBLISHER_DRAFTS_KEY,
            value: { madeAt: now.toISOString(), created, skipped },
          },
        });
        return { created, skipped };
      },
      { timeout: 30_000 },
    );
  }

  /** The draft as the editor would save it, or null (logged) when it doesn't pass. */
  private validated(
    page: PublisherDraft,
    now: Date,
  ): Record<string, unknown> | null {
    const slug = slugProblem(page.slug);
    if (slug) {
      this.logger.error(`Publisher draft /${page.slug}: ${slug.message}`);
      return null;
    }
    const ctx = newContext(this.legal.siteUrl(), istDay(now));
    const schema = schemaFor('CUSTOM', page.slug);
    const value = schema ? validateContent(schema, page.content, ctx) : null;
    if (!value || ctx.errors.length) {
      this.logger.error(
        `Publisher draft /${page.slug} doesn't pass the page rules (${ctx.errors.length} problems, first: ${ctx.errors[0]?.path} ${ctx.errors[0]?.message}).`,
      );
      return null;
    }
    return value;
  }
}
