ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "isCreator" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "creatorCategory" TEXT;
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "expertise" TEXT[] DEFAULT ARRAY[]::TEXT[];
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "tiktokUrl" TEXT;
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "linkedinUrl" TEXT;
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "portfolioUrl" TEXT;
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "creatorPublishedAt" TIMESTAMP(3);
CREATE INDEX IF NOT EXISTS "PractitionerProfile_isCreator_isVisible_creatorCategory_idx" ON "PractitionerProfile"("isCreator", "isVisible", "creatorCategory");

ALTER TABLE "MarketplaceInvitation" ADD COLUMN IF NOT EXISTS "templateKey" TEXT;
ALTER TABLE "MarketplaceInvitation" ADD COLUMN IF NOT EXISTS "imageUrl" TEXT;
