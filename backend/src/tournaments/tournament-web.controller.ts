import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { TournamentWebService } from './tournament-web.service';

/// The website keeps these pages for a minute, and asks again at once when
/// an organizer changes something (the "organizers" cache tag).
const CACHE_HEADER = 'public, max-age=30';

function found<T>(page: T | null, message: string): T {
  if (page === null) throw new NotFoundException(message);
  return page;
}

/**
 * Hosted tournaments on the website (/api/v1/site/...): the organizers'
 * pages, a tournament with its standings, and checking a certificate. No
 * sign-in. Not limited per address, because the website's server asks for
 * every visitor; live standings are valued at most every 15 seconds
 * (TournamentsService), and certificate codes are too long to guess.
 */
@SkipThrottle()
@Controller({ path: 'site', version: '1' })
export class TournamentWebController {
  constructor(private readonly web: TournamentWebService) {}

  @Get('organizers/:slug')
  @Header('Cache-Control', CACHE_HEADER)
  async organizer(@Param('slug') slug: string) {
    return found(
      await this.web.organizerPage(slug),
      'There’s no such organizer.',
    );
  }

  @Get('organizers/:slug/tournaments/:key')
  @Header('Cache-Control', CACHE_HEADER)
  async tournament(@Param('slug') slug: string, @Param('key') key: string) {
    return found(
      await this.web.tournamentPage(slug, key),
      'There’s no such tournament.',
    );
  }

  @Get('certificates/:code')
  @Header('Cache-Control', 'no-store')
  async certificate(@Param('code') code: string) {
    return found(
      await this.web.certificate(code),
      'No certificate has that code.',
    );
  }
}
