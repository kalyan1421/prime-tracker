-- Files on a fit-out purchase order itself — the supplier's quote, the signed PO (client
-- meeting, 16 Dec 2026). Invoices stay on the PO's bills (20261111000000).

-- New document category for a file about the order.
ALTER TYPE "DocCategory" ADD VALUE 'PURCHASE_ORDER';

-- The PO a document belongs to. Nullable: every existing document has none.
ALTER TABLE "documents" ADD COLUMN "interiorPurchaseOrderId" TEXT;

CREATE INDEX "documents_interiorPurchaseOrderId_idx" ON "documents"("interiorPurchaseOrderId");

ALTER TABLE "documents" ADD CONSTRAINT "documents_interiorPurchaseOrderId_fkey"
  FOREIGN KEY ("interiorPurchaseOrderId") REFERENCES "interior_purchase_orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;
