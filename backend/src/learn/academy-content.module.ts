import { Module } from '@nestjs/common';
import { SiteRevalidator } from '../newsroom/public/site-revalidator';
import { AcademyCatalogService } from './academy-catalog.service';
import { AcademyEditorService } from './academy-editor.service';

/**
 * The Academy's lessons (database, admin console). On its own so that both
 * the learn module and achievements (which counts lessons for the graduate
 * badge, and is imported by the learn module) can use it without a cycle.
 * SiteRevalidator (its own instance; it needs only the config) refreshes
 * the website's Academy pages after an edit.
 */
@Module({
  providers: [AcademyCatalogService, AcademyEditorService, SiteRevalidator],
  exports: [AcademyCatalogService, AcademyEditorService],
})
export class AcademyContentModule {}
