import { Module } from '@nestjs/common';
import { PnlService } from './pnl.service';

/**
 * The centralised P&L. Depends only on Prisma (global), so the API and the
 * worker (daily trade summary) can both import it.
 */
@Module({
  providers: [PnlService],
  exports: [PnlService],
})
export class PnlModule {}
