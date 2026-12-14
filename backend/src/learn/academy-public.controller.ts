import {
  Controller,
  Get,
  Header,
  NotFoundException,
  Param,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { AcademyCatalogService } from './academy-catalog.service';

/// The website refreshes its Academy pages itself on every edit (the
/// "academy" cache tag), so a short reuse is plenty.
const CACHE_HEADER = 'public, max-age=60, stale-while-revalidate=300';
const LESSON_ID = /^[a-z][a-z0-9_]{1,39}$/;

/**
 * The Trading Academy on the website (owner, 14 Dec 2026: "add the
 * learning content in the website also"): the published modules and
 * lessons, each lesson with its charts drawn (/api/v1/site/academy). No
 * sign-in. Quizzes stay in the app, where they're graded: the website gets
 * a lesson's question count, never its questions. Served from the
 * catalog's memory rather than throttled per IP, because the website's
 * server reads it for every visitor.
 */
@SkipThrottle()
@Controller({ path: 'site/academy', version: '1' })
export class AcademyPublicController {
  constructor(private readonly catalog: AcademyCatalogService) {}

  @Get()
  @Header('Cache-Control', CACHE_HEADER)
  index() {
    return this.catalog.publicAcademy();
  }

  @Get('lessons/:id')
  @Header('Cache-Control', CACHE_HEADER)
  async lesson(@Param('id') id: string) {
    const lesson = LESSON_ID.test(id)
      ? await this.catalog.publicLesson(id)
      : null;
    if (!lesson) throw new NotFoundException('There’s no such lesson.');
    return lesson;
  }
}
