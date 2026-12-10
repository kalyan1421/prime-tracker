-- Ads review fix (10 Dec 2026): remember the Central day a campaign was paused or completed,
-- so the daily-numbers reminder stops chasing it from then on instead of until its end date.
ALTER TABLE "campaigns" ADD COLUMN "stoppedOn" DATE;

-- Campaigns already stopped: the last time they were edited is the best record of when.
UPDATE "campaigns"
SET "stoppedOn" = (("updatedAt" AT TIME ZONE 'UTC') AT TIME ZONE 'America/Chicago')::date
WHERE "status" IN ('PAUSED', 'COMPLETED');
