CREATE TYPE "MarketplacePaymentStatus" AS ENUM ('HELD', 'RELEASED', 'REFUNDED');

ALTER TYPE "NotificationType" ADD VALUE 'NEW_MESSAGE';
ALTER TYPE "NotificationType" ADD VALUE 'SESSION_PAYMENT';

ALTER TABLE "MarketplaceEnquiry" ADD COLUMN     "freeIntro" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Appointment" ADD COLUMN     "isFreeIntro" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "paymentRequired" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "tokenPrice" DECIMAL(14,6);

CREATE TABLE "PlatformSetting" (
    "id" TEXT NOT NULL DEFAULT 'default',
    "platformFeePercent" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "freeIntroEnabled" BOOLEAN NOT NULL DEFAULT true,
    "freeIntroScope" TEXT NOT NULL DEFAULT 'ACCOUNT',
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSetting_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "SessionMessage" (
    "id" TEXT NOT NULL,
    "enquiryId" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "readAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SessionMessage_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "MarketplacePayment" (
    "id" TEXT NOT NULL,
    "status" "MarketplacePaymentStatus" NOT NULL DEFAULT 'HELD',
    "appointmentId" TEXT NOT NULL,
    "payerId" TEXT NOT NULL,
    "providerUserId" TEXT NOT NULL,
    "amount" DECIMAL(14,6) NOT NULL,
    "feePercent" DECIMAL(5,2) NOT NULL,
    "platformAmount" DECIMAL(14,6) NOT NULL,
    "providerAmount" DECIMAL(14,6) NOT NULL,
    "releasedAt" TIMESTAMP(3),
    "refundedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MarketplacePayment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "SessionMessage_enquiryId_createdAt_idx" ON "SessionMessage"("enquiryId", "createdAt");

CREATE INDEX "SessionMessage_enquiryId_senderId_readAt_idx" ON "SessionMessage"("enquiryId", "senderId", "readAt");

CREATE UNIQUE INDEX "MarketplacePayment_appointmentId_key" ON "MarketplacePayment"("appointmentId");

CREATE INDEX "MarketplacePayment_status_createdAt_idx" ON "MarketplacePayment"("status", "createdAt");

CREATE INDEX "MarketplacePayment_payerId_createdAt_idx" ON "MarketplacePayment"("payerId", "createdAt");

CREATE INDEX "MarketplacePayment_providerUserId_createdAt_idx" ON "MarketplacePayment"("providerUserId", "createdAt");

ALTER TABLE "SessionMessage" ADD CONSTRAINT "SessionMessage_enquiryId_fkey" FOREIGN KEY ("enquiryId") REFERENCES "MarketplaceEnquiry"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "SessionMessage" ADD CONSTRAINT "SessionMessage_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "MarketplacePayment" ADD CONSTRAINT "MarketplacePayment_appointmentId_fkey" FOREIGN KEY ("appointmentId") REFERENCES "Appointment"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketplacePayment" ADD CONSTRAINT "MarketplacePayment_payerId_fkey" FOREIGN KEY ("payerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "MarketplacePayment" ADD CONSTRAINT "MarketplacePayment_providerUserId_fkey" FOREIGN KEY ("providerUserId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

