-- Daily trade summary channels (owner, 1 Dec 2026: opt-in, off by default,
-- by email and/or in the app, only on days the person traded). Additive and
-- safe to run again: two new columns and one index; nothing existing
-- changes.
--
-- users."tradeEmailsOptIn" stays the EMAIL channel (its name is kept for the
-- apps already installed). users."tradeSummaryInApp" is the new IN-APP
-- channel: off for everyone until they turn it on in Settings.
--
-- notifications."dedupeKey" makes a notification that must exist at most once
-- (the summary's "trade-summary:<userId>:<date>") safe to create again: a
-- re-run of the summary job finds the key taken and adds no second inbox
-- item. Null for every other notification (Postgres lets a unique index hold
-- any number of NULLs). Building the index scans the notifications table
-- once, during the deploy.
--
-- Rollback: DROP INDEX "notifications_dedupeKey_key"; ALTER TABLE
-- "notifications" DROP COLUMN "dedupeKey"; ALTER TABLE "users" DROP COLUMN
-- "tradeSummaryInApp"; and delete this migration's row from
-- _prisma_migrations. The old code never reads them.

-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "tradeSummaryInApp" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "notifications" ADD COLUMN IF NOT EXISTS "dedupeKey" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "notifications_dedupeKey_key" ON "notifications"("dedupeKey");
