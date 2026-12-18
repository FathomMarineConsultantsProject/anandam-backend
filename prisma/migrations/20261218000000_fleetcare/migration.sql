-- AlterTable
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "adminUserId" TEXT,
ADD COLUMN IF NOT EXISTS "adminActivationToken" TEXT,
ADD COLUMN IF NOT EXISTS "lastTokensAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "proposalId" TEXT;

-- AlterTable
ALTER TABLE "ProposalRequest" ADD COLUMN IF NOT EXISTS "role" TEXT,
ADD COLUMN IF NOT EXISTS "crewPerVessel" INTEGER,
ADD COLUMN IF NOT EXISTS "contractMonths" INTEGER,
ADD COLUMN IF NOT EXISTS "message" TEXT,
ADD COLUMN IF NOT EXISTS "companyId" TEXT;

ALTER TABLE "ProposalRequest" ALTER COLUMN "status" SET DEFAULT 'PENDING';
UPDATE "ProposalRequest" SET "status" = 'PENDING' WHERE "status" = 'NEW';
UPDATE "ProposalRequest" SET "status" = 'REJECTED' WHERE "status" = 'CLOSED';

-- CreateTable
CREATE TABLE "FleetPlan" (
    "plan" TEXT NOT NULL,
    "perBerthMonthly" DECIMAL(14,2) NOT NULL,
    "currency" TEXT NOT NULL DEFAULT 'USD',
    "updatedById" TEXT,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FleetPlan_pkey" PRIMARY KEY ("plan")
);

-- CreateTable
CREATE TABLE "CompanyTokenRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "requestedById" TEXT NOT NULL,
    "tokens" DECIMAL(14,6) NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyTokenRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyInvite" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "invitedById" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "sentCount" INTEGER NOT NULL DEFAULT 1,
    "lastSentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "acceptedUserId" TEXT,
    "acceptedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyTokenAllocation" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "allocatedById" TEXT NOT NULL,
    "perUser" DECIMAL(14,6) NOT NULL,
    "userCount" INTEGER NOT NULL,
    "total" DECIMAL(14,6) NOT NULL,
    "firstRecipient" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompanyTokenAllocation_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CompanyTokenAllocationUser" (
    "id" TEXT NOT NULL,
    "allocationId" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "userName" TEXT NOT NULL,
    "amount" DECIMAL(14,6) NOT NULL,

    CONSTRAINT "CompanyTokenAllocationUser_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Company_adminActivationToken_key" ON "Company"("adminActivationToken");

-- CreateIndex
CREATE INDEX "Company_adminUserId_idx" ON "Company"("adminUserId");

-- CreateIndex
CREATE INDEX "CompanyTokenRequest_status_createdAt_idx" ON "CompanyTokenRequest"("status", "createdAt");

-- CreateIndex
CREATE INDEX "CompanyTokenRequest_companyId_idx" ON "CompanyTokenRequest"("companyId");

-- CreateIndex
CREATE INDEX "CompanyInvite_companyId_createdAt_idx" ON "CompanyInvite"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "CompanyInvite_companyId_email_key" ON "CompanyInvite"("companyId", "email");

-- CreateIndex
CREATE INDEX "CompanyTokenAllocation_companyId_createdAt_idx" ON "CompanyTokenAllocation"("companyId", "createdAt");

-- CreateIndex
CREATE INDEX "CompanyTokenAllocationUser_allocationId_idx" ON "CompanyTokenAllocationUser"("allocationId");

-- CreateIndex
CREATE INDEX "CompanyTokenAllocationUser_companyId_userId_idx" ON "CompanyTokenAllocationUser"("companyId", "userId");
