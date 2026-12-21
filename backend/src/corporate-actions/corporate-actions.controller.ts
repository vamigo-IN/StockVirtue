import { Controller, Get, Param } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CorporateActionsService } from './corporate-actions.service';

/**
 * Coming splits, bonuses and dividends of one stock, for its page in the
 * app: /api/corporate-actions/BOSCHLTD. Public company news, the same for
 * everyone, so no sign-in (as the market routes).
 */
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('corporate-actions')
export class CorporateActionsController {
  constructor(private readonly actions: CorporateActionsService) {}

  @Get(':symbol')
  async upcoming(@Param('symbol') symbol: string) {
    return { items: await this.actions.upcoming(symbol) };
  }
}
