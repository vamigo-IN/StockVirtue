import { Global, Module } from '@nestjs/common';
import { CorporateActionHolds } from './corporate-action-holds';
import { PriceBasis } from './price-basis';

/**
 * What the rest of the API asks about today's splits: whose orders and price
 * alerts wait (CorporateActionHolds), and which prices are still in the old
 * shares (PriceBasis). Both are only lists kept in memory by
 * CorporateActionsService; they sit in a module of their own, global, so the
 * price feed, the order engine and the alerts can read them without
 * importing it (it imports them).
 */
@Global()
@Module({
  providers: [CorporateActionHolds, PriceBasis],
  exports: [CorporateActionHolds, PriceBasis],
})
export class CorporateActionStateModule {}
