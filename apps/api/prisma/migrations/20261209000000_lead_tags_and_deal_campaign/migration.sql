-- Campaign and source tags (December plan, phase 2).
--
-- A lead can now carry several campaigns and several sources, one of each marked main.
-- The main ones stay mirrored in leads."campaignId" and leads."source", so every report
-- that reads those keeps working. A sale or lease carries exactly one campaign, which is
-- what campaign ROI credits; a lease can also point back to the lead it came from.
--
-- Additive only: one new table, three nullable columns, and a backfill from data that
-- already exists. Nothing is dropped or rewritten.

-- CreateEnum
CREATE TYPE "LeadTagKind" AS ENUM ('CAMPAIGN', 'SOURCE');

-- AlterTable
ALTER TABLE "leases" ADD COLUMN "campaignId" TEXT,
ADD COLUMN "leadId" TEXT;

-- AlterTable
ALTER TABLE "sales" ADD COLUMN "campaignId" TEXT;

-- CreateTable
CREATE TABLE "lead_tags" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "kind" "LeadTagKind" NOT NULL,
    "campaignId" TEXT,
    "source" "LeadSource",
    "isPrimary" BOOLEAN NOT NULL DEFAULT false,
    "createdBy" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "lead_tags_pkey" PRIMARY KEY ("id"),
    -- A CAMPAIGN tag names a campaign and no source; a SOURCE tag the reverse. Not
    -- expressible in the Prisma schema, so it lives here.
    CONSTRAINT "lead_tags_kind_column_check" CHECK (
      ("kind" = 'CAMPAIGN' AND "campaignId" IS NOT NULL AND "source" IS NULL)
      OR ("kind" = 'SOURCE' AND "source" IS NOT NULL AND "campaignId" IS NULL)
    )
);

-- CreateIndex
CREATE INDEX "lead_tags_campaignId_idx" ON "lead_tags"("campaignId");

-- CreateIndex
CREATE INDEX "lead_tags_source_idx" ON "lead_tags"("source");

-- CreateIndex
CREATE UNIQUE INDEX "lead_tags_leadId_campaignId_key" ON "lead_tags"("leadId", "campaignId");

-- CreateIndex
CREATE UNIQUE INDEX "lead_tags_leadId_source_key" ON "lead_tags"("leadId", "source");

-- CreateIndex
CREATE INDEX "leases_campaignId_idx" ON "leases"("campaignId");

-- CreateIndex
CREATE INDEX "leases_leadId_idx" ON "leases"("leadId");

-- CreateIndex
CREATE INDEX "sales_campaignId_idx" ON "sales"("campaignId");

-- AddForeignKey
ALTER TABLE "sales" ADD CONSTRAINT "sales_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "leases" ADD CONSTRAINT "leases_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_tags" ADD CONSTRAINT "lead_tags_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "lead_tags" ADD CONSTRAINT "lead_tags_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "campaigns"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Backfill 1: every lead's current source becomes its main SOURCE tag.
INSERT INTO "lead_tags" ("id", "leadId", "kind", "source", "isPrimary", "createdAt")
SELECT 'lt' || substr(md5(random()::text || l."id" || '_s'), 1, 23), l."id", 'SOURCE', l."source", true, l."createdAt"
FROM "leads" l;

-- Backfill 2: every lead's current campaign becomes its main CAMPAIGN tag.
INSERT INTO "lead_tags" ("id", "leadId", "kind", "campaignId", "isPrimary", "createdAt")
SELECT 'lt' || substr(md5(random()::text || l."id" || '_c'), 1, 23), l."id", 'CAMPAIGN', l."campaignId", true, l."createdAt"
FROM "leads" l
WHERE l."campaignId" IS NOT NULL;

-- Backfill 3: a sale converted from a campaign's lead is credited to that campaign, which
-- is exactly how ROI credited it before (Lead.convertedToSaleId -> Sale), so every
-- campaign's figures read the same the day this ships.
UPDATE "sales" s
SET "campaignId" = l."campaignId"
FROM "leads" l
WHERE l."convertedToSaleId" = s."id"
  AND l."campaignId" IS NOT NULL;
