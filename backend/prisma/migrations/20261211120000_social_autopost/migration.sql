-- Social media posting: connected newsroom accounts (social_accounts), one row
-- per story and account posted (social_posts), and the per-story
-- "Share on social media" switch (news_articles.shareOnPublish, on by default).

-- CreateEnum
CREATE TYPE "SocialNetwork" AS ENUM ('FACEBOOK', 'INSTAGRAM', 'X', 'LINKEDIN', 'THREADS', 'TELEGRAM');

-- CreateEnum
CREATE TYPE "SocialAccountStatus" AS ENUM ('ACTIVE', 'NEEDS_RECONNECT', 'DISCONNECTED');

-- CreateEnum
CREATE TYPE "SocialPostStatus" AS ENUM ('QUEUED', 'POSTING', 'POSTED', 'SKIPPED', 'FAILED');

-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN     "shareOnPublish" BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE "social_accounts" (
    "id" UUID NOT NULL,
    "network" "SocialNetwork" NOT NULL,
    "externalId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "username" TEXT,
    "pictureUrl" TEXT,
    "profileUrl" TEXT,
    "credentials" TEXT NOT NULL DEFAULT '',
    "tokenExpiresAt" TIMESTAMP(3),
    "status" "SocialAccountStatus" NOT NULL DEFAULT 'ACTIVE',
    "problem" TEXT,
    "autoPost" BOOLEAN NOT NULL DEFAULT true,
    "autoPostSince" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "settings" JSONB NOT NULL DEFAULT '{}',
    "connectedById" UUID,
    "connectedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastPostedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_accounts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "social_posts" (
    "id" UUID NOT NULL,
    "articleId" UUID NOT NULL,
    "accountId" UUID NOT NULL,
    "dedupeKey" TEXT NOT NULL,
    "manual" BOOLEAN NOT NULL DEFAULT false,
    "status" "SocialPostStatus" NOT NULL DEFAULT 'QUEUED',
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "text" TEXT,
    "externalId" TEXT,
    "url" TEXT,
    "note" TEXT,
    "requestedById" UUID,
    "startedAt" TIMESTAMP(3),
    "postedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "social_posts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "social_accounts_network_externalId_key" ON "social_accounts"("network", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "social_posts_dedupeKey_key" ON "social_posts"("dedupeKey");

-- CreateIndex
CREATE INDEX "social_posts_status_dueAt_idx" ON "social_posts"("status", "dueAt");

-- CreateIndex
CREATE INDEX "social_posts_articleId_idx" ON "social_posts"("articleId");

-- CreateIndex
CREATE INDEX "social_posts_accountId_postedAt_idx" ON "social_posts"("accountId", "postedAt");

-- CreateIndex
CREATE INDEX "social_posts_createdAt_idx" ON "social_posts"("createdAt" DESC);

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "news_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "social_posts" ADD CONSTRAINT "social_posts_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "social_accounts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

