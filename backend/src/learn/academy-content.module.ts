import { Module } from '@nestjs/common';
import { AcademyCatalogService } from './academy-catalog.service';
import { AcademyEditorService } from './academy-editor.service';

/**
 * The Academy's lessons (database, admin console). On its own so that both
 * the learn module and achievements (which counts lessons for the graduate
 * badge, and is imported by the learn module) can use it without a cycle.
 */
@Module({
  providers: [AcademyCatalogService, AcademyEditorService],
  exports: [AcademyCatalogService, AcademyEditorService],
})
export class AcademyContentModule {}
