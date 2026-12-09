-- Deal stage history and payment receipts (December plan, phase 3).
--
-- deal_events: a dated row for each step a sale or lease takes (LOI signed, under
-- contract, closed, cancelled; lease LOI and signing). A sale kept only three date
-- columns and a status, so a deal that moved back and forth kept the last of each and
-- nothing said who moved it.
--
-- sale_payment_receipts: one row per payment received against a sale installment, with
-- the day it was received, how, and the reference. sale_payments kept a running total and
-- stamped the day it was logged, not the day the money came in.
--
-- Additive only: two new tables and a backfill from data that already exists. Nothing is
-- dropped or rewritten.

-- CreateTable
CREATE TABLE "sale_payment_receipts" (
    "id" TEXT NOT NULL,
    "salePaymentId" TEXT NOT NULL,
    "saleId" TEXT NOT NULL,
    "amount" DECIMAL(14,2) NOT NULL,
    "paidAt" TIMESTAMP(3) NOT NULL,
    "method" TEXT,
    "reference" TEXT,
    "notes" TEXT,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "sale_payment_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "deal_events" (
    "id" TEXT NOT NULL,
    "saleId" TEXT,
    "leaseId" TEXT,
    "kind" TEXT NOT NULL,
    "fromStatus" TEXT,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'AUTO',
    "note" TEXT,
    "recordedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "deal_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "sale_payment_receipts_salePaymentId_idx" ON "sale_payment_receipts"("salePaymentId");

-- CreateIndex
CREATE INDEX "sale_payment_receipts_saleId_paidAt_idx" ON "sale_payment_receipts"("saleId", "paidAt");

-- CreateIndex
CREATE INDEX "deal_events_saleId_occurredAt_idx" ON "deal_events"("saleId", "occurredAt");

-- CreateIndex
CREATE INDEX "deal_events_leaseId_occurredAt_idx" ON "deal_events"("leaseId", "occurredAt");

-- AddForeignKey
ALTER TABLE "sale_payment_receipts" ADD CONSTRAINT "sale_payment_receipts_salePaymentId_fkey" FOREIGN KEY ("salePaymentId") REFERENCES "sale_payments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_payment_receipts" ADD CONSTRAINT "sale_payment_receipts_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_payment_receipts" ADD CONSTRAINT "sale_payment_receipts_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_saleId_fkey" FOREIGN KEY ("saleId") REFERENCES "sales"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_leaseId_fkey" FOREIGN KEY ("leaseId") REFERENCES "leases"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_recordedById_fkey" FOREIGN KEY ("recordedById") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- A deal event belongs to exactly one sale or one lease. Not expressible in the Prisma
-- schema, so it lives here.
ALTER TABLE "deal_events" ADD CONSTRAINT "deal_events_one_parent_check"
  CHECK (("saleId" IS NULL) <> ("leaseId" IS NULL));

-- A receipt is money received; zero or negative is never one.
ALTER TABLE "sale_payment_receipts" ADD CONSTRAINT "sale_payment_receipts_amount_check"
  CHECK ("amount" > 0);

-- Backfill 1: stage history from the dates sales already carry. A cancelled sale keeps a
-- step only if its date is no later than the sale's last change, so an expected contract
-- date on a deal that fell through is not recorded as having happened.
INSERT INTO "deal_events" ("id", "saleId", "kind", "occurredAt", "source", "createdAt", "updatedAt")
SELECT 'de' || substr(md5(random()::text || s."id" || '_loi'), 1, 23), s."id", 'LOI_SIGNED', s."loiDate", 'BACKFILL', now(), now()
FROM "sales" s
WHERE s."deletedAt" IS NULL AND s."loiDate" IS NOT NULL
  AND (s."status" IN ('LOI_SIGNED', 'UNDER_CONTRACT', 'CLOSED')
       OR (s."status" = 'CANCELLED' AND s."loiDate" <= s."updatedAt"));

INSERT INTO "deal_events" ("id", "saleId", "kind", "occurredAt", "source", "createdAt", "updatedAt")
SELECT 'de' || substr(md5(random()::text || s."id" || '_uc'), 1, 23), s."id", 'UNDER_CONTRACT', s."contractDate", 'BACKFILL', now(), now()
FROM "sales" s
WHERE s."deletedAt" IS NULL AND s."contractDate" IS NOT NULL
  AND (s."status" IN ('UNDER_CONTRACT', 'CLOSED')
       OR (s."status" = 'CANCELLED' AND s."contractDate" <= s."updatedAt"));

-- A sale sitting at a stage whose date was never filled in still reached it. The day it
-- was entered is the closest thing on record, and the note says so.
INSERT INTO "deal_events" ("id", "saleId", "kind", "occurredAt", "source", "note", "createdAt", "updatedAt")
SELECT 'de' || substr(md5(random()::text || s."id" || '_st'), 1, 23), s."id", s."status", s."createdAt", 'BACKFILL',
       'Date not recorded; shown as the day the sale was entered', now(), now()
FROM "sales" s
WHERE s."deletedAt" IS NULL
  AND ((s."status" = 'LOI_SIGNED' AND s."loiDate" IS NULL)
       OR (s."status" = 'UNDER_CONTRACT' AND s."contractDate" IS NULL));

INSERT INTO "deal_events" ("id", "saleId", "kind", "occurredAt", "source", "note", "createdAt", "updatedAt")
SELECT 'de' || substr(md5(random()::text || s."id" || '_cl'), 1, 23), s."id", 'CLOSED', COALESCE(s."closingDate", s."updatedAt"), 'BACKFILL',
       CASE WHEN s."closingDate" IS NULL THEN 'Closing date not recorded; shown as the day the sale was last changed' END,
       now(), now()
FROM "sales" s
WHERE s."deletedAt" IS NULL AND s."status" = 'CLOSED';

INSERT INTO "deal_events" ("id", "saleId", "kind", "occurredAt", "source", "note", "createdAt", "updatedAt")
SELECT 'de' || substr(md5(random()::text || s."id" || '_cx'), 1, 23), s."id", 'CANCELLED', s."updatedAt", 'BACKFILL',
       'Cancellation date not recorded; shown as the day the sale was last changed', now(), now()
FROM "sales" s
WHERE s."deletedAt" IS NULL AND s."status" = 'CANCELLED';

-- Backfill 2: one receipt per installment for whatever was logged against it. Part
-- payments were added into one total, so they become one receipt; it is dated the day
-- the installment was marked paid, or its last change when it was only part paid.
INSERT INTO "sale_payment_receipts" ("id", "salePaymentId", "saleId", "amount", "paidAt", "source", "notes", "createdAt")
SELECT 'sr' || substr(md5(random()::text || p."id"), 1, 23), p."id", p."saleId", p."paidAmount",
       COALESCE(p."paidAt", p."updatedAt"), 'BACKFILL',
       'Logged before payment receipts existed: everything received against this installment, as one entry',
       now()
FROM "sale_payments" p
WHERE p."paidAmount" > 0;
