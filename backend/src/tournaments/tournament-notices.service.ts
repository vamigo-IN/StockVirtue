import { Injectable, Logger } from '@nestjs/common';
import { NotificationsService } from '../notifications/notifications.service';
import { PrismaService } from '../prisma/prisma.service';
import type { EntryStatus } from './tournament-rules';

/** Notifications sent at once (each one also pushes to the phones). */
const CONCURRENCY = 8;

export interface TournamentNotice {
  userId: string;
  title: string;
  body: string;
}

/**
 * Tells the people in a hosted tournament what happened to it (it started,
 * ended, changed, was cancelled, they were removed): the app's inbox and a
 * push, opening the tournament when tapped. Sent in the background, a few
 * at a time; one that fails is logged, the rest still go.
 */
@Injectable()
export class TournamentNoticesService {
  private readonly logger = new Logger(TournamentNoticesService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
  ) {}

  /** The people in a tournament with one of these statuses. */
  async people(
    tournamentId: string,
    statuses: EntryStatus[] = ['ACTIVE'],
  ): Promise<string[]> {
    const rows = await this.prisma.tournamentEntry.findMany({
      where: { tournamentId, status: { in: statuses } },
      select: { userId: true },
    });
    return rows.map((r) => r.userId);
  }

  /** The same notice to everyone listed. */
  tellAll(
    tournamentId: string,
    userIds: string[],
    title: string,
    body: string,
  ): void {
    this.tell(
      tournamentId,
      userIds.map((userId) => ({ userId, title, body })),
    );
  }

  /** Each person their own notice (results), in the background. */
  tell(tournamentId: string, notices: TournamentNotice[]): void {
    if (notices.length === 0) return;
    void this.send(tournamentId, notices);
  }

  /** Sends them and resolves when all have gone (tests, the end bell). */
  async send(tournamentId: string, notices: TournamentNotice[]): Promise<void> {
    let next = 0;
    const worker = async () => {
      while (next < notices.length) {
        const n = notices[next++];
        try {
          await this.notifications.create(n.userId, {
            kind: 'tournament',
            title: n.title,
            body: n.body,
            data: { tournamentId },
          });
        } catch (err) {
          this.logger.warn(
            `Tournament notice to ${n.userId} failed: ${(err as Error).message}`,
          );
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(CONCURRENCY, notices.length) }, worker),
    );
  }
}
