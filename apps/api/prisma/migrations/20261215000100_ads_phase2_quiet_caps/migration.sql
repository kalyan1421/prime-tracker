-- Ads phase 2: lifetime caps copied from campaigns.plannedBudget start with their alerts
-- already marked when spend has crossed 80% / 100%, so the first alert check after the
-- deploy does not send a burst of notices about old overspend. Caps crossed from now on
-- alert as normal.
WITH spent AS (
  SELECT c."id" AS cid,
         COALESCE((SELECT SUM(s."amount") FROM "campaign_spend" s WHERE s."campaignId" = c."id"), 0)
       + COALESCE((SELECT SUM(d."spend") FROM "campaign_days" d WHERE d."campaignId" = c."id"), 0) AS total
  FROM "campaigns" c
)
UPDATE "marketing_budgets" mb
SET "alert80At"  = CASE WHEN sp.total >= mb."amount" * 0.8 THEN NOW() ELSE mb."alert80At" END,
    "alert100At" = CASE WHEN sp.total >= mb."amount" THEN NOW() ELSE mb."alert100At" END
FROM spent sp
WHERE mb."scope" = 'CAMPAIGN' AND mb."month" IS NULL AND mb."id" LIKE 'mbcap\_%' AND mb."scopeId" = sp.cid AND mb."amount" > 0;
