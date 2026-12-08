-- Deleting incoming news (owner, 7 Dec 2026): staff can delete items from
-- the portal's Incoming news, one at a time, a selection, or everything a
-- filter matches. A deleted item leaves the portal for good, but its row
-- stays with only what identifies it (headline, link and their hashes):
-- feeds repeat their recent items on every fetch, and the row is what stops
-- the item coming back as new. The 120-day cleanup removes it like any
-- other item. Additive: one enum value, which the old code never writes.
-- Rollback: UPDATE "news_source_items" SET status = 'DISMISSED' WHERE status
-- = 'DELETED'; (Postgres can't drop an enum value: leave it) and delete this
-- migration's row from _prisma_migrations.

-- AlterEnum (Postgres 12+ allows this inside the migration's transaction;
-- nothing below uses the new value)
ALTER TYPE "NewsItemStatus" ADD VALUE IF NOT EXISTS 'DELETED';
