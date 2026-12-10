-- One list for a campaign's channel and a lead's source (client, 10 Dec 2026).
-- Values are only added; existing rows keep theirs.
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'WEBSITE';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'LOOPNET';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'CREXI';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'REFERRAL';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'SOCIAL_MEDIA';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'WALK_IN';
ALTER TYPE "CampaignChannel" ADD VALUE IF NOT EXISTS 'COLD_CALL';

ALTER TYPE "LeadSource" ADD VALUE IF NOT EXISTS 'META';
ALTER TYPE "LeadSource" ADD VALUE IF NOT EXISTS 'GOOGLE_ADS';
ALTER TYPE "LeadSource" ADD VALUE IF NOT EXISTS 'NEWSPAPER';
ALTER TYPE "LeadSource" ADD VALUE IF NOT EXISTS 'EVENT';
ALTER TYPE "LeadSource" ADD VALUE IF NOT EXISTS 'EMAIL';

-- The name typed when Other is picked.
ALTER TABLE "campaigns" ADD COLUMN "channelOther" TEXT;
ALTER TABLE "leads" ADD COLUMN "sourceOther" TEXT;
