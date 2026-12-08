import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  APP_ADS_KEY,
  AppAdsSettings,
  defaultSettings,
  parseSettings,
} from './app-ads.config';

/** How long a read is reused. The API is one process, and a save clears it. */
const CACHE_MS = 30_000;

export class StaleAdsSettings extends Error {
  constructor() {
    super(
      'Someone else saved the ad settings while you were editing, so yours were not saved. The form now shows their settings: make your changes again.',
    );
  }
}

/** The app's ad settings (see app-ads.config.ts): one site_config row. */
@Injectable()
export class AppAdsService {
  private cached: {
    settings: AppAdsSettings;
    version: number;
    updatedAt: Date | null;
    at: number;
  } | null = null;

  constructor(private readonly prisma: PrismaService) {}

  async current(): Promise<{
    settings: AppAdsSettings;
    version: number;
    updatedAt: Date | null;
  }> {
    const hit = this.cached;
    if (hit && Date.now() - hit.at < CACHE_MS) return hit;
    const row = await this.prisma.siteConfig.findUnique({
      where: { key: APP_ADS_KEY },
    });
    const fresh = row
      ? {
          settings: parseSettings(row.value),
          version: row.version,
          updatedAt: row.updatedAt,
        }
      : { settings: defaultSettings(), version: 0, updatedAt: null };
    this.cached = { ...fresh, at: Date.now() };
    return fresh;
  }

  async settings(): Promise<AppAdsSettings> {
    return (await this.current()).settings;
  }

  /**
   * Saves [next] over [version] (0: nothing saved yet). Throws
   * StaleAdsSettings when someone else saved in between.
   */
  async save(next: AppAdsSettings, version: number): Promise<number> {
    const value = next as unknown as Prisma.InputJsonValue;
    try {
      if (version === 0) {
        await this.prisma.siteConfig.create({
          data: { key: APP_ADS_KEY, value, version: 1 },
        });
        return 1;
      }
      const res = await this.prisma.siteConfig.updateMany({
        where: { key: APP_ADS_KEY, version },
        data: { value, version: { increment: 1 } },
      });
      if (res.count === 0) throw new StaleAdsSettings();
      return version + 1;
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === 'P2002'
      ) {
        throw new StaleAdsSettings();
      }
      throw err;
    } finally {
      this.cached = null;
    }
  }
}
