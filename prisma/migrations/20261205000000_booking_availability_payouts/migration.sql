CREATE TYPE "PayoutStatus" AS ENUM ('REQUESTED', 'APPROVED', 'PAID', 'REJECTED', 'FAILED');

ALTER TYPE "SessionProposalStatus" ADD VALUE 'EXPIRED';

ALTER TYPE "NotificationType" ADD VALUE 'SESSION_CANCELLED';

ALTER TYPE "NotificationType" ADD VALUE 'REQUEST_EXPIRED';

ALTER TYPE "NotificationType" ADD VALUE 'PAYMENT_REFUNDED';

ALTER TYPE "NotificationType" ADD VALUE 'PAYOUT_UPDATE';

ALTER TABLE "MarketplaceEnquiry" ADD COLUMN     "bookingFlow" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "closedReason" TEXT,
ADD COLUMN     "expiresAt" TIMESTAMP(3),
ADD COLUMN     "idempotencyKey" TEXT,
ADD COLUMN     "quotedTokens" DECIMAL(14,6),
ADD COLUMN     "serviceId" TEXT,
ADD COLUMN     "serviceName" TEXT;

ALTER TABLE "SessionProposal" ADD COLUMN     "expiresAt" TIMESTAMP(3);

ALTER TABLE "PlatformSetting" ADD COLUMN     "confirmationHours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "earningsClearanceHours" INTEGER NOT NULL DEFAULT 72,
ADD COLUMN     "freeCancellationHours" INTEGER NOT NULL DEFAULT 24,
ADD COLUMN     "lateCancellationRefundPercent" DECIMAL(5,2) NOT NULL DEFAULT 100,
ADD COLUMN     "minimumPayoutTokens" DECIMAL(14,6) NOT NULL DEFAULT 1,
ADD COLUMN     "proposalHours" INTEGER NOT NULL DEFAULT 24;

ALTER TABLE "MarketplacePayment" ADD COLUMN     "availableAt" TIMESTAMP(3),
ADD COLUMN     "destination" TEXT NOT NULL DEFAULT 'EARNINGS',
ADD COLUMN     "disputeReason" TEXT,
ADD COLUMN     "disputedAt" TIMESTAMP(3),
ADD COLUMN     "enquiryId" TEXT,
ADD COLUMN     "freeCancellationHours" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lateRefundPercent" DECIMAL(5,2) NOT NULL DEFAULT 100,
ADD COLUMN     "refundedAmount" DECIMAL(14,6) NOT NULL DEFAULT 0,
ADD COLUMN     "tokenRateInr" DECIMAL(10,2) NOT NULL DEFAULT 100,
ALTER COLUMN "appointmentId" DROP NOT NULL;

UPDATE "MarketplacePayment" AS p SET "enquiryId" = a."enquiryId" FROM "Appointment" AS a WHERE p."appointmentId" = a."id";

UPDATE "MarketplacePayment" SET "destination" = 'WALLET', "availableAt" = "releasedAt" WHERE "status" = 'RELEASED';

UPDATE "MarketplacePayment" SET "refundedAmount" = "amount" WHERE "status" = 'REFUNDED';

CREATE TABLE "PractitionerSchedule" (
    "practitionerId" TEXT NOT NULL,
    "timeZone" TEXT NOT NULL,
    "bufferBeforeMinutes" INTEGER NOT NULL DEFAULT 0,
    "bufferAfterMinutes" INTEGER NOT NULL DEFAULT 0,
    "minNoticeMinutes" INTEGER NOT NULL DEFAULT 120,
    "horizonDays" INTEGER NOT NULL DEFAULT 60,
    "startIntervalMinutes" INTEGER,
    "rules" JSONB NOT NULL DEFAULT '[]',
    "overrides" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PractitionerSchedule_pkey" PRIMARY KEY ("practitionerId")
);

CREATE TABLE "PractitionerService" (
    "id" TEXT NOT NULL,
    "practitionerId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "durationMinutes" INTEGER NOT NULL,
    "priceInr" DECIMAL(10,2) NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PractitionerService_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "BookingEvent" (
    "id" TEXT NOT NULL,
    "enquiryId" TEXT NOT NULL,
    "actorId" TEXT,
    "type" TEXT NOT NULL,
    "detail" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BookingEvent_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "PayoutRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'REQUESTED',
    "amount" DECIMAL(14,6) NOT NULL,
    "tokenRateInr" DECIMAL(10,2) NOT NULL,
    "amountInr" DECIMAL(14,2) NOT NULL,
    "details" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "paymentReference" TEXT,
    "note" TEXT,
    "reviewedById" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "paidAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PayoutRequest_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MarketplaceLedgerEntry" (
    "id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "paymentId" TEXT,
    "payoutId" TEXT,
    "actorId" TEXT,
    "tokens" DECIMAL(14,6) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MarketplaceLedgerEntry_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "AdminAuditLog" (
    "id" TEXT NOT NULL,
    "actorId" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetType" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdminAuditLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "PractitionerService_practitionerId_active_idx" ON "PractitionerService"("practitionerId", "active");

CREATE INDEX "BookingEvent_enquiryId_createdAt_idx" ON "BookingEvent"("enquiryId", "createdAt");

CREATE UNIQUE INDEX "PayoutRequest_paymentReference_key" ON "PayoutRequest"("paymentReference");

CREATE INDEX "PayoutRequest_status_createdAt_idx" ON "PayoutRequest"("status", "createdAt");

CREATE UNIQUE INDEX "PayoutRequest_userId_idempotencyKey_key" ON "PayoutRequest"("userId", "idempotencyKey");

CREATE INDEX "MarketplaceLedgerEntry_paymentId_createdAt_idx" ON "MarketplaceLedgerEntry"("paymentId", "createdAt");

CREATE INDEX "MarketplaceLedgerEntry_payoutId_createdAt_idx" ON "MarketplaceLedgerEntry"("payoutId", "createdAt");

CREATE INDEX "MarketplaceLedgerEntry_userId_createdAt_idx" ON "MarketplaceLedgerEntry"("userId", "createdAt");

CREATE INDEX "AdminAuditLog_targetType_targetId_createdAt_idx" ON "AdminAuditLog"("targetType", "targetId", "createdAt");

CREATE INDEX "AdminAuditLog_createdAt_idx" ON "AdminAuditLog"("createdAt");

CREATE INDEX "MarketplaceEnquiry_status_expiresAt_idx" ON "MarketplaceEnquiry"("status", "expiresAt");

CREATE UNIQUE INDEX "MarketplaceEnquiry_userId_idempotencyKey_key" ON "MarketplaceEnquiry"("userId", "idempotencyKey");

CREATE UNIQUE INDEX "MarketplacePayment_enquiryId_key" ON "MarketplacePayment"("enquiryId");

ALTER TABLE "MarketplacePayment" ADD CONSTRAINT "MarketplacePayment_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "MarketplaceEnquiry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "PractitionerSchedule" ADD CONSTRAINT "PractitionerSchedule_practitionerId_fkey" FOREIGN KEY ("practitionerId") REFERENCES "PractitionerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PractitionerService" ADD CONSTRAINT "PractitionerService_practitionerId_fkey" FOREIGN KEY ("practitionerId") REFERENCES "PractitionerProfile"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "BookingEvent" ADD CONSTRAINT "BookingEvent_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "MarketplaceEnquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "PayoutRequest" ADD CONSTRAINT "PayoutRequest_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
