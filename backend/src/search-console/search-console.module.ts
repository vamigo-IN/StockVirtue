import { Module } from '@nestjs/common';
import { SecretBoxService } from '../common/secret-box';
import { StaffModule } from '../staff/staff.module';
import { GoogleSearchConsole } from './google-search-console';
import { SearchConsoleController } from './search-console.controller';
import { SearchConsoleService } from './search-console.service';

/**
 * Search Console in the API: the portal's setup, test and "Check now". The
 * sweep runs in the worker (SearchConsoleProcessor in worker/worker.module.ts).
 */
@Module({
  imports: [StaffModule],
  controllers: [SearchConsoleController],
  providers: [SecretBoxService, GoogleSearchConsole, SearchConsoleService],
})
export class SearchConsoleModule {}
