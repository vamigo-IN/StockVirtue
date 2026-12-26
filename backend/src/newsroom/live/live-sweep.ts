import { Injectable, Logger } from '@nestjs/common';
import { LiveBlogStatus } from '@prisma/client';
import { AuditService } from '../../audit/audit.service';
import { PrismaService } from '../../prisma/prisma.service';
import { LiveCache } from './live-cache';

const S = LiveBlogStatus;

/**
 * Starts scheduled live blogs at their start time and ends live ones at
 * their end time. Runs in the worker with the publishing sweep, every
 * minute. Safe to run twice: every change is conditional on the status it
 * expects. (Readers never see a live blog as running past its end time even
 * if this is late: the public API checks the time as well.)
 */
@Injectable()
export class LiveBlogSweep {
  private readonly logger = new Logger(LiveBlogSweep.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly cache: LiveCache,
  ) {}

  async run(now = new Date()): Promise<{ started: number; ended: number }> {
    const changed: { id: string; slug: string }[] = [];
    let started = 0;
    let ended = 0;

    const due = await this.prisma.liveBlog.findMany({
      where: { status: S.SCHEDULED, startsAt: { lte: now } },
      select: {
        id: true,
        slug: true,
        title: true,
        startsAt: true,
        endsAt: true,
        publishedAt: true,
        lastUpdateAt: true,
      },
      orderBy: { startsAt: 'asc' },
      take: 50,
    });
    for (const b of due) {
      // Its whole window passed while nothing ran: it starts and ends at once.
      const over = !!b.endsAt && b.endsAt.getTime() <= now.getTime();
      const res = await this.prisma.liveBlog.updateMany({
        where: { id: b.id, status: S.SCHEDULED },
        data: {
          status: over ? S.ENDED : S.LIVE,
          publishedAt: b.publishedAt ?? b.startsAt ?? now,
          lastUpdateAt: b.lastUpdateAt ?? b.startsAt ?? now,
          ...(over ? { endedAt: b.endsAt } : {}),
          revision: { increment: 1 },
        },
      });
      if (res.count === 0) continue;
      started++;
      changed.push(b);
      await this.audit.recordSafely({
        actor: { userId: null, email: 'scheduler' },
        action: 'news.live.start',
        entityType: 'LiveBlog',
        entityId: b.id,
        before: { status: S.SCHEDULED },
        after: { status: over ? S.ENDED : S.LIVE },
        meta: { title: b.title, startsAt: b.startsAt?.toISOString() },
      });
    }

    const finished = await this.prisma.liveBlog.findMany({
      where: { status: S.LIVE, endsAt: { lte: now } },
      select: { id: true, slug: true, title: true, endsAt: true },
      orderBy: { endsAt: 'asc' },
      take: 50,
    });
    for (const b of finished) {
      const res = await this.prisma.liveBlog.updateMany({
        where: { id: b.id, status: S.LIVE, endsAt: { lte: now } },
        data: {
          status: S.ENDED,
          endedAt: b.endsAt,
          revision: { increment: 1 },
        },
      });
      if (res.count === 0) continue;
      ended++;
      changed.push(b);
      await this.audit.recordSafely({
        actor: { userId: null, email: 'scheduler' },
        action: 'news.live.end',
        entityType: 'LiveBlog',
        entityId: b.id,
        before: { status: S.LIVE },
        after: { status: S.ENDED },
        meta: { title: b.title, endsAt: b.endsAt?.toISOString() },
      });
    }

    if (changed.length) {
      await this.cache.invalidate('live blog started or ended');
      for (const b of changed) void this.cache.announce(b, true);
      this.logger.log(
        `Live blogs: ${started} started, ${ended} ended by their schedule`,
      );
    }
    return { started, ended };
  }
}
