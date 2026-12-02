-- Additive only. Apply before deploying the backend that reads these columns.
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "rejectionReason" TEXT;
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "reviewedAt" TIMESTAMP(3);
ALTER TABLE "PractitionerProfile" ADD COLUMN IF NOT EXISTS "reviewedById" TEXT;
