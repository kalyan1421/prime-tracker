-- "Email campaign" is "Email" in the shared list. A separate migration from the one that
-- adds 'EMAIL': Postgres can't use a new enum value in the transaction that added it.
UPDATE "leads" SET "source" = 'EMAIL' WHERE "source" = 'EMAIL_CAMPAIGN';
UPDATE "lead_tags" SET "source" = 'EMAIL' WHERE "source" = 'EMAIL_CAMPAIGN';
