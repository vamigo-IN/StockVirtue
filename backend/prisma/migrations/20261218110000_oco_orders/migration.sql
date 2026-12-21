-- A stop-loss and a target on the same shares as one order ("OCO", one
-- cancels the other): triggerPriceP is the stop-loss, limitPriceP the target.
-- AlterEnum
ALTER TYPE "OrderType" ADD VALUE 'OCO';
