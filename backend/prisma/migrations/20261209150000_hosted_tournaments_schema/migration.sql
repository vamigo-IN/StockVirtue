-- Hosted tournaments: the schema itself.
--
-- 20261209120000_hosted_tournaments shipped with its header comments only, so
-- deploying it created nothing (and it is recorded as applied wherever it ran).
-- This migration creates what that one described. Additive only: three enums,
-- five tables, and users."accountOfId" (null on every existing row).
--
-- Rollback: DROP TABLE "tournament_entries", "tournaments",
-- "organizer_login_challenges", "organizer_sessions", "organizers"; DELETE
-- FROM "users" WHERE "accountOfId" IS NOT NULL; ALTER TABLE "users" DROP
-- COLUMN "accountOfId"; DROP TYPE "TournamentEntryStatus",
-- "TournamentStatus", "OrganizerStatus"; and delete this migration's row from
-- _prisma_migrations.

-- CreateEnum
CREATE TYPE "OrganizerStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED');

-- CreateEnum
CREATE TYPE "TournamentStatus" AS ENUM ('ACTIVE', 'CANCELLED');

-- CreateEnum
CREATE TYPE "TournamentEntryStatus" AS ENUM ('ACTIVE', 'LEFT', 'REMOVED');

-- AlterTable
ALTER TABLE "users" ADD COLUMN     "accountOfId" TEXT;

-- CreateTable
CREATE TABLE "organizers" (
    "id" UUID NOT NULL,
    "email" VARCHAR(160) NOT NULL,
    "status" "OrganizerStatus" NOT NULL DEFAULT 'PENDING',
    "orgName" VARCHAR(120) NOT NULL,
    "orgType" VARCHAR(20) NOT NULL,
    "contactName" VARCHAR(80) NOT NULL,
    "contactRole" VARCHAR(80),
    "phone" VARCHAR(20),
    "website" VARCHAR(200),
    "city" VARCHAR(80),
    "expectedParticipants" INTEGER,
    "about" VARCHAR(2000) NOT NULL,
    "decisionNote" VARCHAR(500),
    "adminNote" VARCHAR(1000),
    "maxActiveTournaments" INTEGER NOT NULL DEFAULT 3,
    "maxParticipants" INTEGER NOT NULL DEFAULT 500,
    "passwordHash" TEXT,
    "passwordTokenHash" TEXT,
    "passwordTokenExpiresAt" TIMESTAMP(3),
    "appliedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "reviewedAt" TIMESTAMP(3),
    "reviewedBy" VARCHAR(160),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "organizers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizer_sessions" (
    "id" UUID NOT NULL,
    "organizerId" UUID NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "revokedReason" TEXT,

    CONSTRAINT "organizer_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "organizer_login_challenges" (
    "id" UUID NOT NULL,
    "organizerId" UUID NOT NULL,
    "codeHash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "resends" INTEGER NOT NULL DEFAULT 0,
    "status" "StaffChallengeStatus" NOT NULL DEFAULT 'PENDING',
    "ip" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "verifiedAt" TIMESTAMP(3),

    CONSTRAINT "organizer_login_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tournaments" (
    "id" UUID NOT NULL,
    "organizerId" UUID NOT NULL,
    "code" VARCHAR(12) NOT NULL,
    "name" VARCHAR(80) NOT NULL,
    "description" VARCHAR(1000),
    "rules" VARCHAR(5000) NOT NULL,
    "prizes" VARCHAR(1000),
    "isPublic" BOOLEAN NOT NULL DEFAULT false,
    "capitalP" BIGINT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "joinUntil" TIMESTAMP(3) NOT NULL,
    "maxParticipants" INTEGER NOT NULL,
    "segments" TEXT[],
    "minTrades" INTEGER NOT NULL DEFAULT 0,
    "joinQuestion" VARCHAR(80),
    "status" "TournamentStatus" NOT NULL DEFAULT 'ACTIVE',
    "cancelledAt" TIMESTAMP(3),
    "cancelReason" VARCHAR(500),
    "startedAt" TIMESTAMP(3),
    "finalizedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "tournaments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "tournament_entries" (
    "id" UUID NOT NULL,
    "tournamentId" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "answer" VARCHAR(120),
    "status" "TournamentEntryStatus" NOT NULL DEFAULT 'ACTIVE',
    "removedReason" VARCHAR(300),
    "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finalEquityP" BIGINT,
    "finalTrades" INTEGER,
    "finalRank" INTEGER,

    CONSTRAINT "tournament_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "organizers_email_key" ON "organizers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "organizers_passwordTokenHash_key" ON "organizers"("passwordTokenHash");

-- CreateIndex
CREATE INDEX "organizers_status_appliedAt_idx" ON "organizers"("status", "appliedAt");

-- CreateIndex
CREATE UNIQUE INDEX "organizer_sessions_tokenHash_key" ON "organizer_sessions"("tokenHash");

-- CreateIndex
CREATE INDEX "organizer_sessions_organizerId_revokedAt_idx" ON "organizer_sessions"("organizerId", "revokedAt");

-- CreateIndex
CREATE INDEX "organizer_sessions_expiresAt_idx" ON "organizer_sessions"("expiresAt");

-- CreateIndex
CREATE INDEX "organizer_login_challenges_organizerId_createdAt_idx" ON "organizer_login_challenges"("organizerId", "createdAt");

-- CreateIndex
CREATE INDEX "organizer_login_challenges_expiresAt_idx" ON "organizer_login_challenges"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "tournaments_code_key" ON "tournaments"("code");

-- CreateIndex
CREATE INDEX "tournaments_organizerId_idx" ON "tournaments"("organizerId");

-- CreateIndex
CREATE INDEX "tournaments_isPublic_status_endsAt_idx" ON "tournaments"("isPublic", "status", "endsAt");

-- CreateIndex
CREATE INDEX "tournaments_status_startedAt_startsAt_idx" ON "tournaments"("status", "startedAt", "startsAt");

-- CreateIndex
CREATE INDEX "tournaments_status_finalizedAt_endsAt_idx" ON "tournaments"("status", "finalizedAt", "endsAt");

-- CreateIndex
CREATE UNIQUE INDEX "tournament_entries_accountId_key" ON "tournament_entries"("accountId");

-- CreateIndex
CREATE INDEX "tournament_entries_userId_idx" ON "tournament_entries"("userId");

-- CreateIndex
CREATE INDEX "tournament_entries_tournamentId_status_idx" ON "tournament_entries"("tournamentId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "tournament_entries_tournamentId_userId_key" ON "tournament_entries"("tournamentId", "userId");

-- CreateIndex
CREATE INDEX "users_accountOfId_idx" ON "users"("accountOfId");

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_accountOfId_fkey" FOREIGN KEY ("accountOfId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizer_sessions" ADD CONSTRAINT "organizer_sessions_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "organizers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "organizer_login_challenges" ADD CONSTRAINT "organizer_login_challenges_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "organizers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournaments" ADD CONSTRAINT "tournaments_organizerId_fkey" FOREIGN KEY ("organizerId") REFERENCES "organizers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournament_entries" ADD CONSTRAINT "tournament_entries_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "tournaments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournament_entries" ADD CONSTRAINT "tournament_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "tournament_entries" ADD CONSTRAINT "tournament_entries_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

