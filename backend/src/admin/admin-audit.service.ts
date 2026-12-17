import { Injectable, Logger } from '@nestjs/common';
import { AdminAuditLog, Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/// Records privileged admin actions to an append-only log. Writes are
/// best-effort — a logging failure must never block the operation itself.
@Injectable()
export class AdminAuditService {
  private readonly logger = new Logger(AdminAuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async log(entry: {
    adminId?: string | null;
    adminEmail: string;
    action: string;
    target?: string | null;
    detail?: string | null;
    ip?: string | null;
  }): Promise<void> {
    try {
      await this.prisma.adminAuditLog.create({
        data: {
          adminId: entry.adminId ?? null,
          adminEmail: entry.adminEmail,
          action: entry.action,
          target: entry.target ?? null,
          detail: entry.detail ?? null,
          ip: entry.ip ?? null,
        },
      });
    } catch (err) {
      this.logger.error(`audit write failed: ${(err as Error).message}`);
    }
  }

  list(limit = 200): Promise<AdminAuditLog[]> {
    return this.prisma.adminAuditLog.findMany({
      orderBy: { createdAt: 'desc' },
      take: Math.min(Math.max(limit, 1), 500),
    });
  }

  /// The latest of some actions, newest first, for a page's own history.
  /// [about]: only those on this target, or (one entry can cover several
  /// rooms) whose detail names its code as "(CODE, …".
  recent(
    actions: string[],
    limit: number,
    about?: { target: string; code?: string },
  ): Promise<AdminAuditLog[]> {
    const ofThis: Prisma.AdminAuditLogWhereInput[] = [];
    if (about) ofThis.push({ target: about.target });
    if (about?.code) ofThis.push({ detail: { contains: `(${about.code},` } });
    return this.prisma.adminAuditLog.findMany({
      where: {
        action: { in: actions },
        ...(ofThis.length ? { OR: ofThis } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: limit,
    });
  }
}
