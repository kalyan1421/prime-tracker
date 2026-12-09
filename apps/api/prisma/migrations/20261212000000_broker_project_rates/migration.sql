-- A broker's commission rate per property (December plan, phase 6).
--
-- The 8 Dec meeting: the same broker can earn 3% on one property and 5% on another. One
-- row per broker and project; the commission on a deal at that project uses it when the
-- deal carries no % of its own. Additive only: one new table, nothing changed or dropped.

-- CreateTable
CREATE TABLE "broker_project_rates" (
    "id" TEXT NOT NULL,
    "brokerId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "ratePct" DECIMAL(5,2) NOT NULL,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "broker_project_rates_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "broker_project_rates_ratePct_range" CHECK ("ratePct" >= 0 AND "ratePct" <= 100)
);

-- CreateIndex
CREATE INDEX "broker_project_rates_projectId_idx" ON "broker_project_rates"("projectId");

-- CreateIndex
CREATE UNIQUE INDEX "broker_project_rates_brokerId_projectId_key" ON "broker_project_rates"("brokerId", "projectId");

-- AddForeignKey
ALTER TABLE "broker_project_rates" ADD CONSTRAINT "broker_project_rates_brokerId_fkey" FOREIGN KEY ("brokerId") REFERENCES "brokers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "broker_project_rates" ADD CONSTRAINT "broker_project_rates_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "projects"("id") ON DELETE CASCADE ON UPDATE CASCADE;
