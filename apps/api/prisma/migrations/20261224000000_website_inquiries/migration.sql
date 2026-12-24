-- Enquiry forms from the public website become leads (client, 24 Dec 2026).

-- Which website property pages feed each project's leads.
ALTER TABLE "projects" ADD COLUMN "websiteLeadSlugs" TEXT[] DEFAULT ARRAY[]::TEXT[];

UPDATE "projects" p SET "websiteLeadSlugs" = m.slugs
FROM (VALUES
  ('Centro Plaza',          ARRAY['centro-plaza']),
  ('RRC Phase 1',           ARRAY['reagan-crossing']),
  ('RRC Phase 2',           ARRAY['reagan-crossing-phase-2']),
  ('POW Leander',           ARRAY['pow-leander']),
  ('POW Lewisville',        ARRAY['pow-lewisville', 'pow-lewisville-phase-ii']),
  ('Rio Ranch Residential', ARRAY['rio-ranch-1-acre-lots']),
  ('Rio Ranch Commercial',  ARRAY['rio-ranch-commercial-lots'])
) AS m(name, slugs)
WHERE p."name" = m.name AND p."deletedAt" IS NULL;

CREATE TABLE "website_inquiries" (
    "id" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "form" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "phone" TEXT,
    "message" TEXT,
    "propertySlug" TEXT,
    "propertyName" TEXT,
    "unitLabel" TEXT,
    "buildingLabel" TEXT,
    "details" JSONB,
    "submittedAt" TIMESTAMP(3) NOT NULL,
    "leadId" TEXT,
    "claimedAt" TIMESTAMP(3),
    "dismissedAt" TIMESTAMP(3),
    "dismissedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "website_inquiries_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "website_inquiries_externalId_key" ON "website_inquiries"("externalId");
CREATE INDEX "website_inquiries_leadId_idx" ON "website_inquiries"("leadId");
CREATE INDEX "website_inquiries_submittedAt_idx" ON "website_inquiries"("submittedAt");

ALTER TABLE "website_inquiries" ADD CONSTRAINT "website_inquiries_leadId_fkey"
  FOREIGN KEY ("leadId") REFERENCES "leads"("id") ON DELETE CASCADE ON UPDATE CASCADE;
