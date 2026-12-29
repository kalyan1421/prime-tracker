-- The public website is edited from the tracker: a role for it, a once-a-day code check that
-- survives token rotation, and who answers each website enquiry. Additive only.

-- AlterEnum
ALTER TYPE "UserRole" ADD VALUE 'WEBSITE_EDITOR' BEFORE 'CLIENT';

-- AlterTable
ALTER TABLE "refresh_tokens" ADD COLUMN "mfaVerifiedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "website_lead_owners" (
    "websiteLeadId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "website_lead_owners_pkey" PRIMARY KEY ("websiteLeadId")
);

-- CreateIndex
CREATE INDEX "website_lead_owners_userId_idx" ON "website_lead_owners"("userId");

-- AddForeignKey
ALTER TABLE "website_lead_owners" ADD CONSTRAINT "website_lead_owners_userId_fkey" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
