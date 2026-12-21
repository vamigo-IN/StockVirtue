import { Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { User } from '@prisma/client';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { parseAsked } from './home-widgets.rules';
import { HomeWidgetsService } from './home-widgets.service';
import { WidgetTokenGuard, WidgetTokenService } from './widget-token.service';

/** The app's Android home-screen widgets. */
@Controller('home-widgets')
export class HomeWidgetsController {
  constructor(
    private readonly widgets: HomeWidgetsService,
    private readonly tokens: WidgetTokenService,
  ) {}

  /// The pass this phone's widgets fetch with (see WidgetTokenService).
  @Post('token')
  @UseGuards(JwtAuthGuard)
  token(@CurrentUser() user: User) {
    return this.tokens.issue(user.id);
  }

  /// Every widget on the phone in one answer. `q` is the instruments,
  /// "NSE:2885:RELIANCE,NSE:99926000:NIFTY"; `day=1` adds the day's profit.
  @Get()
  @UseGuards(WidgetTokenGuard)
  view(
    @CurrentUser() user: User,
    @Query('q') q?: string,
    @Query('day') day?: string,
  ) {
    return this.widgets.view(
      user,
      parseAsked(typeof q === 'string' ? q : ''),
      day === '1',
    );
  }
}
