-- Sign-up reminders (owner, 7 Dec 2026): the admin console's Users page
-- emails people who started signing up but never finished (the emailed code
-- was never entered, or the profile has no real name or mobile number), in
-- bulk through the mail queue, and shows how many reminders each person has
-- had and when the last went. Additive: one new table, nothing else changes.
-- Rollback: DROP TABLE "signup_reminders"; and delete this migration's row
-- from _prisma_migrations.

-- CreateTable
CREATE TABLE "signup_reminders" (
    "id" UUID NOT NULL,
    "userId" TEXT NOT NULL,
    "stage" VARCHAR(20) NOT NULL,
    "deliveryId" UUID,
    "sentBy" VARCHAR(320),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "signup_reminders_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "signup_reminders_userId_createdAt_idx" ON "signup_reminders"("userId", "createdAt" DESC);

-- AddForeignKey
ALTER TABLE "signup_reminders" ADD CONSTRAINT "signup_reminders_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
