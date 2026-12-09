-- Ads phase 2 (R12): an import row keeps what it wrote, and a batch keeps the External IDs
-- it filled in, so undo removes exactly that batch and leaves later edits alone.
ALTER TABLE "campaign_import_rows" ADD COLUMN "after" JSONB;
ALTER TABLE "campaign_import_batches" ADD COLUMN "setExternalIds" JSONB;
