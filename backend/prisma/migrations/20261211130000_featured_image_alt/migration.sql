-- A story's own alt text for its featured image (empty: the picture's own).
-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN     "featuredImageAlt" TEXT;
