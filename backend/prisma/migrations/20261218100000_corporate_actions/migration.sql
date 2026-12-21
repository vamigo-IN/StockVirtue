-- CreateEnum
CREATE TYPE "CorporateActionKind" AS ENUM ('DIVIDEND', 'SPLIT', 'BONUS');

-- CreateEnum
CREATE TYPE "CorporateActionStatus" AS ENUM ('SCHEDULED', 'APPLIED', 'SKIPPED');

-- CreateTable
CREATE TABLE "corporate_actions" (
    "id" TEXT NOT NULL,
    "symbol" VARCHAR(40) NOT NULL,
    "series" VARCHAR(4) NOT NULL,
    "company" VARCHAR(200) NOT NULL,
    "isin" VARCHAR(12),
    "kind" "CorporateActionKind" NOT NULL,
    "exDate" DATE NOT NULL,
    "recordDate" DATE,
    "amountP" BIGINT,
    "ratioNum" INTEGER,
    "ratioDen" INTEGER,
    "subject" VARCHAR(500) NOT NULL,
    "source" VARCHAR(10) NOT NULL DEFAULT 'nse',
    "lastSeenAt" TIMESTAMP(3),
    "status" "CorporateActionStatus" NOT NULL DEFAULT 'SCHEDULED',
    "appliedAt" TIMESTAMP(3),
    "pricesBefore" JSONB,
    "alertsChanged" INTEGER,
    "toldAt" TIMESTAMP(3),
    "result" JSONB,
    "note" VARCHAR(500),
    "decidedBy" VARCHAR(160),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "corporate_actions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "corporate_action_entries" (
    "id" TEXT NOT NULL,
    "actionId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "exchange" TEXT NOT NULL,
    "symboltoken" TEXT NOT NULL,
    "product" "OrderProduct" NOT NULL,
    "qtyBefore" INTEGER NOT NULL,
    "qtyAfter" INTEGER NOT NULL,
    "avgBeforeP" BIGINT NOT NULL,
    "avgAfterP" BIGINT NOT NULL,
    "cashP" BIGINT NOT NULL DEFAULT 0,
    "bookedP" BIGINT NOT NULL DEFAULT 0,
    "ordersChanged" INTEGER NOT NULL DEFAULT 0,
    "ordersCancelled" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "corporate_action_entries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "corporate_actions_status_exDate_idx" ON "corporate_actions"("status", "exDate");

-- CreateIndex
CREATE UNIQUE INDEX "corporate_actions_symbol_kind_exDate_key" ON "corporate_actions"("symbol", "kind", "exDate");

-- CreateIndex
CREATE INDEX "corporate_action_entries_userId_createdAt_idx" ON "corporate_action_entries"("userId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "corporate_action_entries_actionId_userId_exchange_symboltok_key" ON "corporate_action_entries"("actionId", "userId", "exchange", "symboltoken", "product");

-- AddForeignKey
ALTER TABLE "corporate_action_entries" ADD CONSTRAINT "corporate_action_entries_actionId_fkey" FOREIGN KEY ("actionId") REFERENCES "corporate_actions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "corporate_action_entries" ADD CONSTRAINT "corporate_action_entries_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

