-- Words in each story's text, kept by Postgres (a STORED generated column,
-- like "searchVector"): every run of non-space characters in "contentText"
-- becomes one "x", the spaces go, and the length is the count. Existing
-- stories are counted as the column is added.
--
-- The public site asks search engines to index, lists in its sitemaps and
-- shows ads only on stories with enough words; the portal filters short
-- stories with it.

-- AlterTable
ALTER TABLE "news_articles" ADD COLUMN "wordCount" INTEGER NOT NULL
  GENERATED ALWAYS AS (
    length(regexp_replace(regexp_replace("contentText", '\S+', 'x', 'g'), '\s+', '', 'g'))
  ) STORED;
