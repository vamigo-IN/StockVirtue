-- Hosted tournaments (owner, 18 Dec 2026): a certificate for everyone in a
-- tournament at its end, the organizer's logo and their page on the website,
-- and the organizer's switch to show the standings there.

-- AlterTable
ALTER TABLE "organizers" ADD COLUMN     "logoHeight" INTEGER,
ADD COLUMN     "logoKey" VARCHAR(200),
ADD COLUMN     "logoStore" "MediaStore",
ADD COLUMN     "logoWidth" INTEGER,
ADD COLUMN     "publicAbout" VARCHAR(600),
ADD COLUMN     "slug" VARCHAR(80);

-- AlterTable
ALTER TABLE "tournaments" ADD COLUMN     "showStandings" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "tournament_certificates" (
    "id" UUID NOT NULL,
    "entryId" UUID NOT NULL,
    "code" VARCHAR(12) NOT NULL,
    "holderName" VARCHAR(60),
    "nameChanges" INTEGER NOT NULL DEFAULT 0,
    "issuedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "tournament_certificates_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "tournament_certificates_entryId_key" ON "tournament_certificates"("entryId");

-- CreateIndex
CREATE UNIQUE INDEX "tournament_certificates_code_key" ON "tournament_certificates"("code");

-- CreateIndex
CREATE UNIQUE INDEX "organizers_slug_key" ON "organizers"("slug");

-- AddForeignKey
ALTER TABLE "tournament_certificates" ADD CONSTRAINT "tournament_certificates_entryId_fkey" FOREIGN KEY ("entryId") REFERENCES "tournament_entries"("id") ON DELETE CASCADE ON UPDATE CASCADE;
