import { Controller, Get, Req, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Request, Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { appView } from './app-ads.config';
import { AppAdsService } from './app-ads.service';
import { RewardedTicketsService } from './rewarded-tickets.service';

// Unversioned, like the app's other endpoints: /api/app/ads.
@Controller('app/ads')
export class AppAdsController {
  constructor(
    private readonly ads: AppAdsService,
    private readonly tickets: RewardedTicketsService,
  ) {}

  /** The app's ad settings (it asks once signed in). */
  @Get()
  @UseGuards(JwtAuthGuard)
  async config() {
    return appView(await this.ads.settings());
  }

  /**
   * AdMob's server-side verification callback for rewarded ads (SSV_PATH;
   * the admin App ads page shows the full URL to set on each rewarded ad
   * unit). Public, because Google calls it; trusted only through Google's
   * signature. A 200 tells AdMob it was handled; it retries anything else.
   */
  @Get('ssv')
  @Throttle({ default: { limit: 1_200, ttl: 60_000 } })
  async ssv(@Req() req: Request, @Res() res: Response): Promise<void> {
    // The raw query, exactly as sent: the signature covers these bytes.
    const url = req.originalUrl;
    const q = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
    const out = await this.tickets.handleCallback(q);
    res.setHeader('Cache-Control', 'no-store');
    res.status(out.status).json({ ok: out.status === 200, result: out.result });
  }
}
