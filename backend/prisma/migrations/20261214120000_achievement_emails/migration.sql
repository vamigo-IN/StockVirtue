-- Badge unlock emails become opt-in (owner, 14 Dec 2026): off for everyone
-- until they turn it on in the app's Settings. Every unlock still gets its
-- notification in the app. Additive and safe to run again: one new column;
-- nothing existing changes.
--
-- Rollback: ALTER TABLE "users" DROP COLUMN "achievementEmails"; and delete
-- this migration's row from _prisma_migrations. The old code never reads it
-- (it emailed every unlock).

-- AlterTable
ALTER TABLE "users" ADD COLUMN IF NOT EXISTS "achievementEmails" BOOLEAN NOT NULL DEFAULT false;
