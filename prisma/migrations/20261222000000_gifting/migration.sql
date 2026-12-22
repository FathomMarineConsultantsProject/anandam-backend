CREATE TABLE IF NOT EXISTS "Gift" (
    "id" TEXT NOT NULL,
    "senderId" TEXT NOT NULL,
    "recipientId" TEXT NOT NULL,
    "recipientType" TEXT NOT NULL,
    "tokens" DECIMAL(14,6) NOT NULL,
    "design" TEXT NOT NULL,
    "message" TEXT,
    "status" TEXT NOT NULL DEFAULT 'SCHEDULED',
    "deliverAt" TIMESTAMP(3) NOT NULL,
    "deliveredAt" TIMESTAMP(3),
    "openedAt" TIMESTAMP(3),
    "claimedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "returnedAt" TIMESTAMP(3),
    "expiresAt" TIMESTAMP(3),
    "idempotencyKey" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "Gift_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "GiftTokenRequest" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "tokens" DECIMAL(14,6) NOT NULL,
    "note" TEXT,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "issuedTokens" DECIMAL(14,6),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "GiftTokenRequest_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "Gift_senderId_idempotencyKey_key" ON "Gift"("senderId", "idempotencyKey");
CREATE INDEX IF NOT EXISTS "Gift_senderId_createdAt_idx" ON "Gift"("senderId", "createdAt");
CREATE INDEX IF NOT EXISTS "Gift_recipientId_createdAt_idx" ON "Gift"("recipientId", "createdAt");
CREATE INDEX IF NOT EXISTS "Gift_status_deliverAt_idx" ON "Gift"("status", "deliverAt");
CREATE INDEX IF NOT EXISTS "Gift_status_expiresAt_idx" ON "Gift"("status", "expiresAt");
CREATE INDEX IF NOT EXISTS "GiftTokenRequest_userId_status_idx" ON "GiftTokenRequest"("userId", "status");
CREATE INDEX IF NOT EXISTS "GiftTokenRequest_status_createdAt_idx" ON "GiftTokenRequest"("status", "createdAt");
