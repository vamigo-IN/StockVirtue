import type { Readable } from 'node:stream';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Organizer } from '@prisma/client';
import { uniqueViolationTargets } from '../common/prisma-errors';
import { AppConfig } from '../config/configuration';
import { SiteRevalidator } from '../newsroom/public/site-revalidator';
import { slugify } from '../newsroom/slug';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';
import { makeLogo, readLogo } from './organizer-logo';
import { ORG_TYPE_LABELS } from './organizer.dto';

/** The website's cache tag for the organizers' pages. */
export const ORGANIZERS_TAG = 'organizers';
export const PUBLIC_ABOUT_MAX = 600;
const SLUG_MAX = 60;

type LogoRow = Pick<Organizer, 'logoKey' | 'logoWidth' | 'logoHeight'>;

export interface LogoView {
  url: string;
  width: number;
  height: number;
}

/**
 * How an organizer looks to others: the logo, the few words about them, and
 * the address of their page on the website. The organizer changes the first
 * two in the portal; an admin can take either away.
 */
@Injectable()
export class OrganizerProfileService {
  private readonly logger = new Logger(OrganizerProfileService.name);
  private readonly siteUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly site: SiteRevalidator,
    config: ConfigService<AppConfig, true>,
  ) {
    this.siteUrl = config
      .get('site', { infer: true })
      .publicUrl.replace(/\/+$/, '');
  }

  logoOf(o: LogoRow): LogoView | null {
    return o.logoKey
      ? {
          url: this.storage.publicUrl(o.logoKey),
          width: o.logoWidth ?? 0,
          height: o.logoHeight ?? 0,
        }
      : null;
  }

  pageUrl(slug: string): string {
    return `${this.siteUrl}/organizers/${slug}`;
  }

  /** Asks the website to redraw the organizers' pages now. */
  refreshSite(reason: string): void {
    this.site.schedule(reason, [ORGANIZERS_TAG]);
  }

  /**
   * The organizer's part of their page's address, made from their name the
   * first time it's needed ("iim-nagpur-finance-club", "…-2" if taken).
   */
  async slugOf(o: Pick<Organizer, 'id' | 'slug' | 'orgName'>): Promise<string> {
    if (o.slug) return o.slug;
    const own = o.id.slice(0, 8);
    const base = slugify(o.orgName, SLUG_MAX) || `organizer-${own}`;
    const tries = [base, `${base}-2`, `${base}-3`, `${base}-${own}`];
    for (const slug of tries) {
      try {
        const made = await this.prisma.organizer.updateMany({
          where: { id: o.id, slug: null },
          data: { slug },
        });
        if (made.count === 1) return slug;
      } catch (err) {
        if (uniqueViolationTargets(err).length > 0) continue; // taken
        throw err;
      }
      // Another request made it first.
      const now = await this.prisma.organizer.findUnique({
        where: { id: o.id },
        select: { slug: true },
      });
      if (now?.slug) return now.slug;
      break;
    }
    throw new NotFoundException('That organizer doesn’t exist.');
  }

  // ─── The portal's "Your page" ─────────────────────────────────────

  async view(organizerId: string) {
    const o = await this.find(organizerId);
    const slug = await this.slugOf(o);
    return {
      orgName: o.orgName,
      orgType:
        ORG_TYPE_LABELS[o.orgType as keyof typeof ORG_TYPE_LABELS] ?? null,
      city: o.city,
      website: o.website,
      about: o.publicAbout,
      aboutMax: PUBLIC_ABOUT_MAX,
      logo: this.logoOf(o),
      pageUrl: this.pageUrl(slug),
    };
  }

  async saveAbout(organizerId: string, raw: unknown) {
    const about = typeof raw === 'string' ? raw.trim() : '';
    if (about.length > PUBLIC_ABOUT_MAX) {
      throw new BadRequestException(
        `Keep it under ${PUBLIC_ABOUT_MAX} characters.`,
      );
    }
    await this.prisma.organizer.update({
      where: { id: organizerId },
      data: { publicAbout: about || null },
    });
    this.refreshSite('organizer about');
    return this.view(organizerId);
  }

  /** The logo file as sent: checked, made into one WebP and stored. */
  async setLogo(organizerId: string, body: Readable) {
    const image = await makeLogo(await readLogo(body));
    const store = await this.storage.uploadStore();
    const key = this.storage.newKey('media', 'webp');
    await this.storage.put(store, key, image.data, 'image/webp');
    const before = await this.find(organizerId);
    try {
      await this.prisma.organizer.update({
        where: { id: organizerId },
        data: {
          logoKey: key,
          logoStore: store,
          logoWidth: image.width,
          logoHeight: image.height,
        },
      });
    } catch (err) {
      await this.deleteFile({ logoKey: key, logoStore: store });
      throw err;
    }
    await this.deleteFile(before);
    this.refreshSite('organizer logo');
    return this.view(organizerId);
  }

  async removeLogo(organizerId: string) {
    await this.clear(organizerId, { logo: true });
    return this.view(organizerId);
  }

  /** Takes the logo and/or the words off their page (they, or an admin). */
  async clear(
    organizerId: string,
    what: { logo?: boolean; about?: boolean },
  ): Promise<void> {
    const before = await this.find(organizerId);
    await this.prisma.organizer.update({
      where: { id: organizerId },
      data: {
        ...(what.about ? { publicAbout: null } : {}),
        ...(what.logo
          ? {
              logoKey: null,
              logoStore: null,
              logoWidth: null,
              logoHeight: null,
            }
          : {}),
      },
    });
    if (what.logo) await this.deleteFile(before);
    this.refreshSite('organizer page cleared');
  }

  // ─── Internals ────────────────────────────────────────────────────

  private async find(id: string): Promise<Organizer> {
    const o = await this.prisma.organizer.findUnique({ where: { id } });
    if (!o) throw new NotFoundException('That organizer doesn’t exist.');
    return o;
  }

  private async deleteFile(
    o: Pick<Organizer, 'logoKey' | 'logoStore'>,
  ): Promise<void> {
    if (!o.logoKey || !o.logoStore) return;
    try {
      await this.storage.delete(o.logoStore, o.logoKey);
    } catch (err) {
      this.logger.warn(
        `Couldn't delete the old logo ${o.logoKey}: ${(err as Error).message}`,
      );
    }
  }
}
