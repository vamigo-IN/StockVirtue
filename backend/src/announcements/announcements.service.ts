import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  ANNOUNCEMENT_LIMITS,
  APP_ANNOUNCEMENTS_KEY,
  type Announcement,
  type AnnouncementInput,
  type AnnouncementsDoc,
  emptyDoc,
  newAnnouncementId,
  parseDoc,
  toAnnouncement,
} from './announcements.config';

/** How long the app's read is reused. The API is one process; a save clears it. */
const CACHE_MS = 30_000;

/** Rounds of read-change-write before giving up on a busy row. */
const ATTEMPTS = 4;

/** Someone else changed this announcement while the form was open. */
export class StaleAnnouncement extends Error {
  constructor() {
    super(
      'Someone else changed this announcement while you were editing it, so your changes were not saved. The form now shows theirs: make your changes again.',
    );
  }
}

/** Not there (deleted meanwhile, or a wrong link). */
export class MissingAnnouncement extends Error {
  constructor() {
    super('That announcement doesn’t exist (it may have been deleted).');
  }
}

export class TooManyAnnouncements extends Error {
  constructor() {
    super(
      `There are already ${ANNOUNCEMENT_LIMITS.count} announcements: delete some old ones first.`,
    );
  }
}

/** The Home screen's public announcements (see announcements.config.ts). */
@Injectable()
export class AnnouncementsService {
  private cached: { doc: AnnouncementsDoc; at: number } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  /** For the app: reused for up to 30 seconds. */
  async current(): Promise<AnnouncementsDoc> {
    const hit = this.cached;
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.doc;
    const { doc } = await this.read();
    this.cached = { doc, at: Date.now() };
    return doc;
  }

  /** For the admin console: always the saved state. */
  async fresh(): Promise<AnnouncementsDoc> {
    return (await this.read()).doc;
  }

  async find(id: string): Promise<Announcement | null> {
    return (await this.fresh()).items.find((a) => a.id === id) ?? null;
  }

  async create(input: AnnouncementInput): Promise<Announcement> {
    const now = new Date();
    return this.change((doc) => {
      if (doc.items.length >= ANNOUNCEMENT_LIMITS.count) {
        throw new TooManyAnnouncements();
      }
      let id = newAnnouncementId();
      while (doc.items.some((a) => a.id === id)) id = newAnnouncementId();
      const made = toAnnouncement(
        input,
        { id, version: 1, createdAt: now.toISOString() },
        now,
      );
      // New ones go first: the newest notice is usually the one to see.
      doc.items.unshift(made);
      return made;
    });
  }

  /**
   * Saves [input] over the announcement as it was when the form opened
   * ([seenUpdatedAt]). [showAgain] raises its version.
   */
  async update(
    id: string,
    input: AnnouncementInput,
    seenUpdatedAt: string,
    showAgain: boolean,
  ): Promise<Announcement> {
    const now = new Date();
    return this.change((doc) => {
      const i = this.indexOf(doc, id);
      const old = doc.items[i];
      if (old.updatedAt !== seenUpdatedAt) throw new StaleAnnouncement();
      const saved = toAnnouncement(
        input,
        {
          id,
          version: showAgain ? old.version + 1 : old.version,
          createdAt: old.createdAt,
        },
        now,
      );
      doc.items[i] = saved;
      return saved;
    });
  }

  async remove(id: string): Promise<Announcement> {
    return this.change((doc) => {
      const i = this.indexOf(doc, id);
      return doc.items.splice(i, 1)[0];
    });
  }

  async move(id: string, direction: 'up' | 'down'): Promise<void> {
    await this.change((doc) => {
      const i = this.indexOf(doc, id);
      const j = direction === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= doc.items.length) return;
      [doc.items[i], doc.items[j]] = [doc.items[j], doc.items[i]];
    });
  }

  async setPublished(id: string, published: boolean): Promise<Announcement> {
    const now = new Date();
    return this.change((doc) => {
      const i = this.indexOf(doc, id);
      const saved = {
        ...doc.items[i],
        published,
        updatedAt: now.toISOString(),
      };
      doc.items[i] = saved;
      return saved;
    });
  }

  async setShowBonusQuiz(show: boolean): Promise<void> {
    await this.change((doc) => {
      doc.showBonusQuiz = show;
    });
  }

  private indexOf(doc: AnnouncementsDoc, id: string): number {
    const i = doc.items.findIndex((a) => a.id === id);
    if (i < 0) throw new MissingAnnouncement();
    return i;
  }

  private async read(): Promise<{ doc: AnnouncementsDoc; version: number }> {
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: APP_ANNOUNCEMENTS_KEY },
    });
    return row
      ? { doc: parseDoc(row.value), version: row.version }
      : { doc: emptyDoc(), version: 0 };
  }

  /**
   * Reads the row, applies [edit] and writes it back only if nobody wrote
   * in between (the row's version); otherwise tries again on the new state.
   * Errors thrown by [edit] (stale, missing, too many) end it unsaved.
   * Returns what [edit] returned in the round that was saved.
   */
  private async change<T>(edit: (doc: AnnouncementsDoc) => T): Promise<T> {
    try {
      for (let round = 0; round < ATTEMPTS; round++) {
        const { doc, version } = await this.read();
        const result = edit(doc);
        const value = doc as unknown as Prisma.InputJsonValue;
        try {
          if (version === 0) {
            await this.prisma.siteConfig.create({
              data: { key: APP_ANNOUNCEMENTS_KEY, value, version: 1 },
            });
            return result;
          }
          const res = await this.prisma.siteConfig.updateMany({
            where: { key: APP_ANNOUNCEMENTS_KEY, version },
            data: { value, version: { increment: 1 } },
          });
          if (res.count === 1) return result;
        } catch (err) {
          // Two first saves at once: the other one made the row.
          if (!(
            err instanceof Prisma.PrismaClientKnownRequestError &&
            err.code === 'P2002'
          )) {
            throw err;
          }
        }
      }
      throw new Error('The announcements are busy: try again in a moment.');
    } finally {
      this.cached = null;
    }
  }
}
