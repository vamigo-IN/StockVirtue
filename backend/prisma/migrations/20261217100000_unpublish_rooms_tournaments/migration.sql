-- Admins can take a room or a hosted tournament off the app's public list
-- (admin console, Rooms and Hosted tournaments). It then works like a private
-- one: whoever is in it keeps it, and its code still lets people in. The
-- host's or organizer's own choice stays in "isPublic".

-- AlterTable
ALTER TABLE "rooms" ADD COLUMN     "unpublishedAt" TIMESTAMP(3),
ADD COLUMN     "unpublishedBy" TEXT,
ADD COLUMN     "unpublishedReason" VARCHAR(300);

-- AlterTable
ALTER TABLE "tournaments" ADD COLUMN     "unpublishedAt" TIMESTAMP(3),
ADD COLUMN     "unpublishedBy" TEXT,
ADD COLUMN     "unpublishedReason" VARCHAR(300);
