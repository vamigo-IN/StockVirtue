-- The daily challenge: will Nifty 50 close this trading day higher or lower
-- than the close before it? One question a day, one answer a person, and
-- each person's run of days answered. New tables only.

-- CreateEnum
CREATE TYPE "ChallengeStatus" AS ENUM ('OPEN', 'SETTLED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "ChallengeChoice" AS ENUM ('HIGHER', 'LOWER');

-- CreateTable
CREATE TABLE "challenge_days" (
    "day" DATE NOT NULL,
    "locksAt" TIMESTAMP(3) NOT NULL,
    "status" "ChallengeStatus" NOT NULL DEFAULT 'OPEN',
    "previousCloseP" INTEGER,
    "closeP" INTEGER,
    "result" "ChallengeChoice",
    "settledAt" TIMESTAMP(3),
    "decidedBy" VARCHAR(160),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "challenge_days_pkey" PRIMARY KEY ("day")
);

-- CreateTable
CREATE TABLE "challenge_answers" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "choice" "ChallengeChoice" NOT NULL,
    "correct" BOOLEAN,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "challenge_answers_pkey" PRIMARY KEY ("userId","day")
);

-- CreateTable
CREATE TABLE "challenge_players" (
    "userId" TEXT NOT NULL,
    "streak" INTEGER NOT NULL DEFAULT 0,
    "bestStreak" INTEGER NOT NULL DEFAULT 0,
    "lastDay" DATE,
    "notify" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "challenge_players_pkey" PRIMARY KEY ("userId")
);

-- CreateIndex
CREATE INDEX "challenge_days_status_day_idx" ON "challenge_days"("status", "day");

-- CreateIndex
CREATE INDEX "challenge_answers_day_userId_idx" ON "challenge_answers"("day", "userId");

-- CreateIndex
CREATE INDEX "challenge_players_lastDay_idx" ON "challenge_players"("lastDay");

-- AddForeignKey
ALTER TABLE "challenge_answers" ADD CONSTRAINT "challenge_answers_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenge_answers" ADD CONSTRAINT "challenge_answers_day_fkey" FOREIGN KEY ("day") REFERENCES "challenge_days"("day") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "challenge_players" ADD CONSTRAINT "challenge_players_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

