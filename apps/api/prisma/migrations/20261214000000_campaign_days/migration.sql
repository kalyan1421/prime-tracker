-- Ads & Campaigns phase 1 (9 Dec 2026): one row per campaign per US Central day, entered
-- by Prime's ad agency each morning. CampaignSpend stays for one-off and monthly costs;
-- spend totals add both. Production holds no spend rows yet, so nothing moves.

-- CreateEnum
CREATE TYPE "CampaignDaySource" AS ENUM ('MANUAL', 'CSV', 'META_API', 'GOOGLE_API');

-- The 10:00 Central reminder when yesterday's numbers are missing.
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'CAMPAIGN_DAY_MISSING';

-- CreateTable
CREATE TABLE "campaign_days" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "spend" DECIMAL(12,2) NOT NULL,
    "impressions" INTEGER,
    "reach" INTEGER,
    "clicks" INTEGER,
    "platformLeads" INTEGER,
    "note" TEXT,
    "source" "CampaignDaySource" NOT NULL DEFAULT 'MANUAL',
    "importBatchId" TEXT,
    "enteredBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_days_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "campaign_days_date_idx" ON "campaign_days"("date");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_days_campaignId_date_key" ON "campaign_days"("campaignId", "date");

-- AddForeignKey
ALTER TABLE "campaign_days" ADD CONSTRAINT "campaign_days_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_days" ADD CONSTRAINT "campaign_days_enteredBy_fkey" FOREIGN KEY ("enteredBy") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
