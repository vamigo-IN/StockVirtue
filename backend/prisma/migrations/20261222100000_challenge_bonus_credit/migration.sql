-- Daily challenge bonuses (owner, 22 Dec 2026) land in the cash balance as
-- their own kind of non-trading wallet credit, redeemed after a rewarded ad.
-- Its own migration: a new enum value can't be used in the transaction
-- that adds it.
-- AlterEnum
ALTER TYPE "WalletCreditKind" ADD VALUE 'CHALLENGE_BONUS';
