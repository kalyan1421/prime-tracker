-- Ads & Campaigns phase 2 (Dec 2026): spend splits by project, building and unit; monthly
-- budgets and lifetime caps at every level; monthly fees and listing stats; lead quality;
-- CSV import batches with undo; budget alerts and the Monday digest.

-- CreateEnum
CREATE TYPE "CampaignCadence" AS ENUM ('DAILY', 'MONTHLY');

-- CreateEnum
CREATE TYPE "CampaignSplitMethod" AS ENUM ('EVEN', 'PERCENT', 'FIXED');

-- CreateEnum
CREATE TYPE "LeadQuality" AS ENUM ('GOOD_FIT', 'NOT_A_FIT', 'SPAM', 'DUPLICATE');

-- CreateEnum
CREATE TYPE "BudgetScope" AS ENUM ('PORTFOLIO', 'PROJECT', 'BUILDING', 'UNIT', 'CAMPAIGN');

-- AlterEnum
ALTER TYPE "CampaignSpendSource" ADD VALUE IF NOT EXISTS 'RECURRING';

-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'CAMPAIGN_BUDGET_ALERT';
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'CAMPAIGN_WEEKLY_DIGEST';

-- AlterTable
ALTER TABLE "campaign_days" ADD COLUMN     "pinBuildingId" TEXT,
ADD COLUMN     "pinProjectId" TEXT,
ADD COLUMN     "pinUnitId" TEXT;

-- AlterTable
ALTER TABLE "campaigns" ADD COLUMN     "cadence" "CampaignCadence" NOT NULL DEFAULT 'DAILY',
ADD COLUMN     "monthlyFee" DECIMAL(12,2),
ADD COLUMN     "monthlyFeeFrom" DATE;

-- AlterTable
ALTER TABLE "leads" ADD COLUMN     "quality" "LeadQuality",
ADD COLUMN     "qualityAt" TIMESTAMP(3),
ADD COLUMN     "qualityBy" TEXT,
ADD COLUMN     "qualityReason" TEXT;

-- CreateTable
CREATE TABLE "campaign_splits" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "effectiveFrom" DATE NOT NULL,
    "method" "CampaignSplitMethod" NOT NULL DEFAULT 'EVEN',
    "createdBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "campaign_splits_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_targets" (
    "id" TEXT NOT NULL,
    "splitId" TEXT NOT NULL,
    "projectId" TEXT,
    "buildingId" TEXT,
    "unitId" TEXT,
    "pct" DECIMAL(5,2),
    "fixedMonthly" DECIMAL(12,2),

    CONSTRAINT "campaign_targets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "marketing_budgets" (
    "id" TEXT NOT NULL,
    "scope" "BudgetScope" NOT NULL,
    "scopeId" TEXT NOT NULL,
    "month" DATE,
    "amount" DECIMAL(14,2) NOT NULL,
    "alert80At" TIMESTAMP(3),
    "alert100At" TIMESTAMP(3),
    "updatedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "marketing_budgets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_months" (
    "id" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "month" DATE NOT NULL,
    "views" INTEGER,
    "inquiries" INTEGER,
    "note" TEXT,
    "enteredBy" TEXT NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "campaign_months_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_import_batches" (
    "id" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "preset" TEXT,
    "headerSignature" TEXT NOT NULL,
    "mapping" JSONB NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "created" INTEGER NOT NULL,
    "updated" INTEGER NOT NULL,
    "unchanged" INTEGER NOT NULL,
    "skipped" INTEGER NOT NULL,
    "importedBy" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    "undoneBy" TEXT,

    CONSTRAINT "campaign_import_batches_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "campaign_import_rows" (
    "id" TEXT NOT NULL,
    "batchId" TEXT NOT NULL,
    "campaignId" TEXT NOT NULL,
    "date" DATE NOT NULL,
    "action" TEXT NOT NULL,
    "before" JSONB,

    CONSTRAINT "campaign_import_rows_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "campaign_splits_campaignId_effectiveFrom_key" ON "campaign_splits"("campaignId", "effectiveFrom");

-- CreateIndex
CREATE INDEX "campaign_targets_splitId_idx" ON "campaign_targets"("splitId");

-- CreateIndex
CREATE INDEX "campaign_targets_projectId_idx" ON "campaign_targets"("projectId");

-- CreateIndex
CREATE INDEX "campaign_targets_buildingId_idx" ON "campaign_targets"("buildingId");

-- CreateIndex
CREATE INDEX "campaign_targets_unitId_idx" ON "campaign_targets"("unitId");

-- CreateIndex
CREATE INDEX "marketing_budgets_scope_scopeId_idx" ON "marketing_budgets"("scope", "scopeId");

-- CreateIndex
CREATE INDEX "marketing_budgets_month_idx" ON "marketing_budgets"("month");

-- CreateIndex
CREATE UNIQUE INDEX "campaign_months_campaignId_month_key" ON "campaign_months"("campaignId", "month");

-- CreateIndex
CREATE INDEX "campaign_import_batches_headerSignature_idx" ON "campaign_import_batches"("headerSignature");

-- CreateIndex
CREATE INDEX "campaign_import_rows_batchId_idx" ON "campaign_import_rows"("batchId");

-- AddForeignKey
ALTER TABLE "campaign_splits" ADD CONSTRAINT "campaign_splits_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_splitId_fkey" FOREIGN KEY ("splitId") REFERENCES "campaign_splits"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_buildingId_fkey" FOREIGN KEY ("buildingId") REFERENCES "buildings"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_targets" ADD CONSTRAINT "campaign_targets_unitId_fkey" FOREIGN KEY ("unitId") REFERENCES "units"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_months" ADD CONSTRAINT "campaign_months_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "campaign_import_rows" ADD CONSTRAINT "campaign_import_rows_batchId_fkey" FOREIGN KEY ("batchId") REFERENCES "campaign_import_batches"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- One lifetime cap per scope and id (month IS NULL), one monthly budget per scope, id and month.
CREATE UNIQUE INDEX "marketing_budgets_lifetime_key" ON "marketing_budgets"("scope", "scopeId") WHERE "month" IS NULL;
CREATE UNIQUE INDEX "marketing_budgets_month_key" ON "marketing_budgets"("scope", "scopeId", "month") WHERE "month" IS NOT NULL;

-- A campaign's planned budget becomes its lifetime cap. The old column stays, unread.
INSERT INTO "marketing_budgets" ("id", "scope", "scopeId", "month", "amount", "updatedBy", "createdAt", "updatedAt")
SELECT 'mbcap_' || c."id", 'CAMPAIGN', c."id", NULL, c."plannedBudget", c."createdBy", NOW(), NOW()
FROM "campaigns" c WHERE c."plannedBudget" IS NOT NULL AND c."deletedAt" IS NULL;
