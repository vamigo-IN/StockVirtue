-- Trading Academy bonuses and rewarded-ad tickets (owner, 8 Dec 2026).
-- Passing a lesson's quick quiz earns a bonus (learning_rewards, one row per
-- user per bonus, so each is paid once); the app shows a rewarded ad to claim
-- it, and AdMob's server-side verification callback confirms the ad against a
-- single-use ticket (rewarded_ad_tickets). The money lands in the wallet as a
-- LEARNING_BONUS wallet credit, which room and leaderboard returns leave out.
-- Additive: one enum value and two new tables, nothing else changes.
-- Rollback: DROP TABLE "rewarded_ad_tickets"; DROP TABLE "learning_rewards";
-- (the enum value can stay: Postgres can't drop one, and it is unused without
-- the tables) and delete this migration's row from _prisma_migrations.

-- AlterEnum
ALTER TYPE "WalletCreditKind" ADD VALUE 'LEARNING_BONUS';

-- CreateTable
CREATE TABLE "learning_rewards" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "rewardKey" VARCHAR(80) NOT NULL,
    "amountP" BIGINT NOT NULL,
    "earnedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claimedAt" TIMESTAMP(3),
    "claimedVia" VARCHAR(10),
    "creditId" TEXT,

    CONSTRAINT "learning_rewards_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "rewarded_ad_tickets" (
    "id" VARCHAR(64) NOT NULL,
    "userId" TEXT NOT NULL,
    "purpose" VARCHAR(20) NOT NULL,
    "rewardKey" VARCHAR(80) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),
    "transactionId" VARCHAR(128),
    "adUnit" VARCHAR(64),
    "usedAt" TIMESTAMP(3),

    CONSTRAINT "rewarded_ad_tickets_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "learning_rewards_userId_rewardKey_key" ON "learning_rewards"("userId", "rewardKey");

-- CreateIndex
CREATE UNIQUE INDEX "rewarded_ad_tickets_transactionId_key" ON "rewarded_ad_tickets"("transactionId");

-- CreateIndex
CREATE INDEX "rewarded_ad_tickets_userId_createdAt_idx" ON "rewarded_ad_tickets"("userId", "createdAt" DESC);

-- CreateIndex
CREATE INDEX "rewarded_ad_tickets_expiresAt_idx" ON "rewarded_ad_tickets"("expiresAt");

-- AddForeignKey
ALTER TABLE "learning_rewards" ADD CONSTRAINT "learning_rewards_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "rewarded_ad_tickets" ADD CONSTRAINT "rewarded_ad_tickets_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
