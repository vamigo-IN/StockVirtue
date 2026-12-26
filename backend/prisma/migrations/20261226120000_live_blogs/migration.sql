-- Live blogs (newsroom): a running page of updates on one subject, made in
-- the portal's Live blogs desk, and the stories editors add to one. Live
-- blog notifications reuse notification_campaigns (kind LIVE_BLOG).

-- CreateEnum
CREATE TYPE "LiveBlogStatus" AS ENUM ('DRAFT', 'SCHEDULED', 'LIVE', 'ENDED');

-- CreateEnum
CREATE TYPE "LiveUpdateKind" AS ENUM ('POST', 'STORY');

-- AlterEnum
ALTER TYPE "NotificationCampaignKind" ADD VALUE 'LIVE_BLOG';

-- AlterTable
ALTER TABLE "notification_campaigns" ADD COLUMN     "liveBlogId" UUID;

-- CreateTable
CREATE TABLE "live_blogs" (
    "id" UUID NOT NULL,
    "slug" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "summary" TEXT NOT NULL DEFAULT '',
    "keyPoints" JSONB NOT NULL DEFAULT '[]',
    "status" "LiveBlogStatus" NOT NULL DEFAULT 'DRAFT',
    "startsAt" TIMESTAMP(3),
    "endsAt" TIMESTAMP(3),
    "publishedAt" TIMESTAMP(3),
    "endedAt" TIMESTAMP(3),
    "lastUpdateAt" TIMESTAMP(3),
    "revision" INTEGER NOT NULL DEFAULT 0,
    "categoryId" UUID,
    "authorId" UUID,
    "featuredImageId" UUID,
    "featuredImageAlt" TEXT,
    "topics" JSONB NOT NULL DEFAULT '{}',
    "isFeatured" BOOLEAN NOT NULL DEFAULT false,
    "notifyOnLive" BOOLEAN NOT NULL DEFAULT false,
    "seo" JSONB NOT NULL DEFAULT '{}',
    "wordCount" INTEGER NOT NULL DEFAULT 0,
    "createdById" UUID,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_blogs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_blog_updates" (
    "id" UUID NOT NULL,
    "liveBlogId" UUID NOT NULL,
    "kind" "LiveUpdateKind" NOT NULL DEFAULT 'POST',
    "title" TEXT,
    "content" JSONB NOT NULL DEFAULT '{}',
    "contentHtml" TEXT NOT NULL DEFAULT '',
    "contentText" TEXT NOT NULL DEFAULT '',
    "articleId" UUID,
    "isPinned" BOOLEAN NOT NULL DEFAULT false,
    "publishedAt" TIMESTAMP(3),
    "symbols" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "widgetIds" UUID[] DEFAULT ARRAY[]::UUID[],
    "createdById" UUID,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_blog_updates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "live_blogs_slug_key" ON "live_blogs"("slug");

-- CreateIndex
CREATE INDEX "live_blogs_status_lastUpdateAt_idx" ON "live_blogs"("status", "lastUpdateAt" DESC);

-- CreateIndex
CREATE INDEX "live_blogs_status_startsAt_idx" ON "live_blogs"("status", "startsAt");

-- CreateIndex
CREATE INDEX "live_blogs_status_endsAt_idx" ON "live_blogs"("status", "endsAt");

-- CreateIndex
CREATE INDEX "live_blogs_categoryId_status_idx" ON "live_blogs"("categoryId", "status");

-- CreateIndex
CREATE INDEX "live_blog_updates_liveBlogId_isPinned_publishedAt_idx" ON "live_blog_updates"("liveBlogId", "isPinned", "publishedAt" DESC);

-- CreateIndex
CREATE INDEX "live_blog_updates_articleId_idx" ON "live_blog_updates"("articleId");

-- CreateIndex
CREATE INDEX "live_blog_updates_symbols_idx" ON "live_blog_updates" USING GIN ("symbols");

-- CreateIndex
CREATE UNIQUE INDEX "live_blog_updates_liveBlogId_articleId_key" ON "live_blog_updates"("liveBlogId", "articleId");

-- CreateIndex
CREATE INDEX "notification_campaigns_liveBlogId_idx" ON "notification_campaigns"("liveBlogId");

-- AddForeignKey
ALTER TABLE "live_blogs" ADD CONSTRAINT "live_blogs_categoryId_fkey" FOREIGN KEY ("categoryId") REFERENCES "news_categories"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_blogs" ADD CONSTRAINT "live_blogs_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "news_authors"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_blogs" ADD CONSTRAINT "live_blogs_featuredImageId_fkey" FOREIGN KEY ("featuredImageId") REFERENCES "media_assets"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_blog_updates" ADD CONSTRAINT "live_blog_updates_liveBlogId_fkey" FOREIGN KEY ("liveBlogId") REFERENCES "live_blogs"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "live_blog_updates" ADD CONSTRAINT "live_blog_updates_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "news_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notification_campaigns" ADD CONSTRAINT "notification_campaigns_liveBlogId_fkey" FOREIGN KEY ("liveBlogId") REFERENCES "live_blogs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

