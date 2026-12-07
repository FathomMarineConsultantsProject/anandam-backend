ALTER TABLE "Appointment" ADD COLUMN "confirmedAt" TIMESTAMP(3),
ADD COLUMN "confirmedBy" TEXT,
ADD COLUMN "confirmationDueAt" TIMESTAMP(3);

UPDATE "Appointment"
SET "confirmedAt" = "completedAt", "confirmedBy" = 'LEGACY'
WHERE "status" = 'COMPLETED' AND "completedAt" IS NOT NULL;
