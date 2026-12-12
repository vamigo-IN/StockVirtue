-- Whether Google has indexed each published story (Search Console URL
-- Inspection), one row per story, filled by the worker's sweep.
-- CreateTable
CREATE TABLE "news_index_status" (
    "articleId" UUID NOT NULL,
    "url" TEXT NOT NULL,
    "indexed" BOOLEAN,
    "verdict" TEXT,
    "coverageState" TEXT,
    "indexingState" TEXT,
    "pageFetchState" TEXT,
    "robotsTxtState" TEXT,
    "googleCanonical" TEXT,
    "lastCrawlAt" TIMESTAMP(3),
    "inspectionLink" TEXT,
    "error" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "checkedAt" TIMESTAMP(3),
    "nextCheckAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "news_index_status_pkey" PRIMARY KEY ("articleId")
);

-- CreateIndex
CREATE INDEX "news_index_status_nextCheckAt_idx" ON "news_index_status"("nextCheckAt");

-- CreateIndex
CREATE INDEX "news_index_status_indexed_idx" ON "news_index_status"("indexed");

-- AddForeignKey
ALTER TABLE "news_index_status" ADD CONSTRAINT "news_index_status_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "news_articles"("id") ON DELETE CASCADE ON UPDATE CASCADE;
