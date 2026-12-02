-- The market calendar (owner, 6 Nov 2026: "make the market timings and
-- holidays dynamic"). Additive: two enums and one table for the entries the
-- owner keeps in the portal (special sessions such as Muhurat trading, extra
-- holidays, and trading days that override the exchanges' data). The
-- exchanges' holidays themselves are synced daily into Redis, not stored here.

-- CreateEnum
CREATE TYPE "MarketSegment" AS ENUM ('EQ', 'FO', 'CDS', 'MCX');

-- CreateEnum
CREATE TYPE "MarketCalendarEntryKind" AS ENUM ('SPECIAL_SESSION', 'HOLIDAY', 'TRADING_DAY');

-- CreateTable
CREATE TABLE "market_calendar_entries" (
    "id" UUID NOT NULL,
    "date" DATE NOT NULL,
    "kind" "MarketCalendarEntryKind" NOT NULL,
    "segments" "MarketSegment"[],
    "name" VARCHAR(80) NOT NULL,
    "note" VARCHAR(280),
    "opensAt" INTEGER,
    "closesAt" INTEGER,
    "source" VARCHAR(200),
    "sourceUrl" VARCHAR(500),
    "createdById" UUID,
    "updatedById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "market_calendar_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "market_calendar_entries_date_idx" ON "market_calendar_entries"("date");

-- Muhurat trading, Sunday 8 November 2026 (Diwali Laxmi Pujan), from NSE's
-- circulars of 19 Oct 2026 (normal market, IST; 860 = 14:20, 930 = 15:30,
-- 940 = 15:40):
--   NSE/CMTR/76941 (capital market): pre-open 14:05-14:20, normal market from
--     14:20; F&O stocks trade continuously to 15:15, then the closing auction
--     to 15:35; other stocks close at 15:30.
--   NSE/FAOP/76940 (equity derivatives): 14:20-15:40.
--   NSE/CD/76972 (currency derivatives): 14:20-15:30.
-- MCX's own circular couldn't be read (mcxindia.com refuses automated
-- requests), so its row has no times: "timings to be announced" until the
-- owner enters them in the portal.
INSERT INTO "market_calendar_entries"
    ("id", "date", "kind", "segments", "name", "note", "opensAt", "closesAt", "source", "sourceUrl", "updatedAt")
VALUES
    ('e7832c59-8d39-4d4f-aa92-daa081c1d797', DATE '2026-11-08', 'SPECIAL_SESSION', ARRAY['EQ']::"MarketSegment"[],
     'Muhurat trading',
     'Pre-open 14:05 to 14:20. Stocks with F&O contracts trade continuously to 15:15, then close in an auction to 15:35; other stocks trade to 15:30. Applies to NSE and BSE equity.',
     860, 930, 'NSE circular NSE/CMTR/76941 (19 Oct 2026)',
     'https://nsearchives.nseindia.com/content/circulars/CMTR76941.pdf', CURRENT_TIMESTAMP),
    ('233a9729-9826-4de1-b7f6-bffb8a0e95ae', DATE '2026-11-08', 'SPECIAL_SESSION', ARRAY['FO']::"MarketSegment"[],
     'Muhurat trading', 'Pre-open 14:05 to 14:20.',
     860, 940, 'NSE circular NSE/FAOP/76940 (19 Oct 2026)',
     'https://nsearchives.nseindia.com/content/circulars/FAOP76940.pdf', CURRENT_TIMESTAMP),
    ('2f3f94fe-674f-456c-ace7-33b7266742b9', DATE '2026-11-08', 'SPECIAL_SESSION', ARRAY['CDS']::"MarketSegment"[],
     'Muhurat trading', NULL,
     860, 930, 'NSE circular NSE/CD/76972 (19 Oct 2026)',
     'https://nsearchives.nseindia.com/content/circulars/CD76972.pdf', CURRENT_TIMESTAMP),
    ('8e139deb-ef49-4096-8114-2ba6ac667e55', DATE '2026-11-08', 'SPECIAL_SESSION', ARRAY['MCX']::"MarketSegment"[],
     'Muhurat trading', 'MCX announces the session timings in a circular.',
     NULL, NULL, 'MCX trading holidays 2026 (MCX/TRD/636/2025): timings to be notified',
     NULL, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
