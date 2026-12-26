import { Injectable, Logger } from '@nestjs/common';
import { LiveUpdateKind } from '@prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { listedWhere } from '../public/public-articles';
import { LiveCache } from './live-cache';
import { isPublicStatus } from './live-rules';

/**
 * Keeps live blogs in step with the stories added to them. Called after a
 * story goes live (published by an editor or at its scheduled time) and after
 * a live story comes down or is retracted: a story added while it wasn't out
 * joins the timeline now, and every live blog showing it refreshes. Runs in
 * the API (ArticleWorkflowService) and the worker (ArticlePublisher).
 */
@Injectable()
export class LiveBlogLinks {
  private readonly logger = new Logger(LiveBlogLinks.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly cache: LiveCache,
  ) {}

  /** Never throws: the story's own change has already happened. */
  async storyChanged(articleId: string, now = new Date()): Promise<void> {
    try {
      const links = await this.prisma.liveBlogUpdate.findMany({
        where: { articleId, kind: LiveUpdateKind.STORY },
        select: {
          liveBlogId: true,
          publishedAt: true,
          liveBlog: { select: { id: true, slug: true, status: true } },
        },
      });
      if (!links.length) return;
      const listed = await this.prisma.newsArticle.count({
        where: { id: articleId, ...listedWhere(now) },
      });
      // Added before it was out: it joins each timeline at this moment.
      const joining = listed
        ? links.filter((l) => !l.publishedAt).map((l) => l.liveBlogId)
        : [];
      if (joining.length) {
        await this.prisma.liveBlogUpdate.updateMany({
          where: {
            articleId,
            kind: LiveUpdateKind.STORY,
            publishedAt: null,
          },
          data: { publishedAt: now },
        });
        await this.prisma.liveBlog.updateMany({
          where: { id: { in: joining } },
          data: { lastUpdateAt: now },
        });
      }
      await this.prisma.liveBlog.updateMany({
        where: { id: { in: [...new Set(links.map((l) => l.liveBlogId))] } },
        data: { revision: { increment: 1 } },
      });
      await this.cache.invalidate('story in a live blog');
      for (const l of links) {
        if (isPublicStatus(l.liveBlog.status)) {
          void this.cache.announce(l.liveBlog);
        }
      }
    } catch (err) {
      this.logger.warn(
        `Couldn't refresh the live blogs of story ${articleId}: ${(err as Error).message}`,
      );
    }
  }
}
