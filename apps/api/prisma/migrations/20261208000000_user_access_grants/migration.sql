-- Per-person access grants (8 Dec 2026): an admin can give one person Ads & Campaigns
-- view/manage without changing their roles. Keys are defined in ACCESS_GRANTS
-- (@prime-tracker/shared); an empty array grants nothing, so existing users are unchanged.
ALTER TABLE "users" ADD COLUMN "accessGrants" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
