-- Email delivery tracking (owner, 1 Dec 2026: "background retries are fine,
-- but failures must never be silently ignored"). Additive and safe to run
-- again: one enum and one new table; nothing existing changes.
--
-- Every email gets a row when it is asked for (QUEUED) and the mail workers
-- record what became of it: SENT, FAILED after its retries, DROPPED (a
-- one-time code that expired before it could go) or DIRECT_SENT (sent
-- without the queue). The portal's Email delivery page, the "Email queued"
-- confirmations and the failure alerts to the staff member who asked for an
-- email read it. No body, code or link is stored; the subject only for
-- emails without a code or private link. The privacy retention sweep deletes
-- delivered rows after 30 days and failed ones after 90.
-- Rollback: DROP TABLE "email_deliveries"; DROP TYPE "EmailDeliveryStatus";
-- and delete this migration's row from _prisma_migrations. The old code
-- never reads them.

-- CreateEnum
DO $$
BEGIN
  CREATE TYPE "EmailDeliveryStatus" AS ENUM ('QUEUED', 'SENT', 'FAILED', 'DROPPED', 'DIRECT_SENT');
EXCEPTION
  WHEN duplicate_object THEN NULL;
END
$$;

-- CreateTable
CREATE TABLE IF NOT EXISTS "email_deliveries" (
    "id" UUID NOT NULL,
    "lane" VARCHAR(16) NOT NULL,
    "kind" VARCHAR(40) NOT NULL,
    "recipient" VARCHAR(320) NOT NULL,
    "subject" VARCHAR(200),
    "status" "EmailDeliveryStatus" NOT NULL DEFAULT 'QUEUED',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "lastError" VARCHAR(300),
    "jobId" VARCHAR(200),
    "idempotencyKey" VARCHAR(200),
    "sensitive" BOOLEAN NOT NULL DEFAULT false,
    "requestedBy" VARCHAR(16) NOT NULL DEFAULT 'system',
    "requestedByStaffId" UUID,
    "requestedByUserId" TEXT,
    "contextType" VARCHAR(40),
    "contextId" VARCHAR(64),
    "alertDismissedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "sentAt" TIMESTAMP(3),
    "failedAt" TIMESTAMP(3),

    CONSTRAINT "email_deliveries_pkey" PRIMARY KEY ("id")
);

-- CreateIndex (one logical email per idempotency key)
CREATE UNIQUE INDEX IF NOT EXISTS "email_deliveries_idempotencyKey_key" ON "email_deliveries"("idempotencyKey");

-- CreateIndex (the Email delivery page: newest first, counts by status)
CREATE INDEX IF NOT EXISTS "email_deliveries_createdAt_idx" ON "email_deliveries"("createdAt");
CREATE INDEX IF NOT EXISTS "email_deliveries_status_createdAt_idx" ON "email_deliveries"("status", "createdAt");

-- CreateIndex (a staff member's failure alerts)
CREATE INDEX IF NOT EXISTS "email_deliveries_requestedByStaffId_status_idx" ON "email_deliveries"("requestedByStaffId", "status");

-- CreateIndex (an invitation's or a request's latest email)
CREATE INDEX IF NOT EXISTS "email_deliveries_contextType_contextId_idx" ON "email_deliveries"("contextType", "contextId");

-- CreateIndex (recipient search)
CREATE INDEX IF NOT EXISTS "email_deliveries_recipient_idx" ON "email_deliveries"("recipient");
