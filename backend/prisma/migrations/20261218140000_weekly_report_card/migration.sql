-- The weekly report card's two channels: in the app (on until turned off) and
-- by email (off until turned on). Two new columns with fixed defaults, so no
-- row is rewritten.

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "weeklyReportEmail" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "weeklyReportInApp" BOOLEAN NOT NULL DEFAULT true;
