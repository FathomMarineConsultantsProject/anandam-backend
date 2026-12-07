ALTER TABLE "FamilyMember" ADD COLUMN "canSendTokens" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "canInvite" BOOLEAN NOT NULL DEFAULT false;

UPDATE "FamilyMember" SET "canSendTokens" = true, "canInvite" = true WHERE "role" = 'OWNER';

CREATE TABLE "FamilyTransfer" (
    "id" TEXT NOT NULL,
    "familyId" TEXT NOT NULL,
    "fromUserId" TEXT NOT NULL,
    "toUserId" TEXT NOT NULL,
    "amount" DECIMAL(14,6) NOT NULL,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "FamilyTransfer_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "FamilyTransfer_familyId_createdAt_idx" ON "FamilyTransfer"("familyId", "createdAt");

ALTER TABLE "FamilyTransfer" ADD CONSTRAINT "FamilyTransfer_familyId_fkey" FOREIGN KEY ("familyId") REFERENCES "Family"("id") ON DELETE CASCADE ON UPDATE CASCADE;
