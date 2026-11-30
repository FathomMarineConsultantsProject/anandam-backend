/** ADDITIVE, one-time invitation schema setup for Prisma Postgres.
 * Adds one table + one NotificationType enum value. Does not delete existing data.
 * Run: node -r dotenv/config .\invitations-db-setup.cjs
 */
'use strict';
const { PrismaClient } = require('@prisma/client');
const readline = require('node:readline/promises');
const fs = require('node:fs');
const path = require('node:path');

function candidates() {
  const raw = process.env.DIRECT_DATABASE_URL;
  if (!raw) throw new Error('DIRECT_DATABASE_URL is missing.');
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DIRECT_DATABASE_URL must be a PostgreSQL URL.');
  const possibilities = [url.toString()];
  if (url.hostname === 'pooled.db.prisma.io') { const direct = new URL(raw); direct.hostname = 'db.prisma.io'; possibilities.push(direct.toString()); }
  else if (url.hostname === 'db.prisma.io') { const pooled = new URL(raw); pooled.hostname = 'pooled.db.prisma.io'; possibilities.push(pooled.toString()); }
  return [...new Set(possibilities)];
}
async function connect() {
  let last;
  for (const raw of candidates()) {
    const url = new URL(raw);
    for (let attempt = 1; attempt <= 2; attempt++) {
      const client = new PrismaClient({ datasources: { db: { url: raw } } });
      try {
        const [where] = await client.$queryRawUnsafe('SELECT current_database() AS database, current_schema() AS schema');
        if (where.schema !== 'public') throw new Error('Expected public schema; refusing to modify another schema.');
        const [user] = await client.$queryRawUnsafe(`SELECT to_regclass('public."User"')::text AS tbl`);
        if (!user.tbl) throw new Error('User table missing; refusing to modify unexpected database.');
        console.log('Connected database:', where.database, '| schema:', where.schema, '| endpoint:', url.hostname);
        return client;
      } catch (err) {
        last = err;
        await client.$disconnect().catch(() => {});
        if (String(err.message || err).includes('refusing to modify')) throw err;
        console.warn(`Connection attempt ${attempt} to ${url.hostname} failed (${err.code || 'unknown'}).`);
      }
    }
  }
  throw new Error(`No PostgreSQL endpoint accepted a query. Last error: ${last?.message || last}`);
}
async function main() {
  const schemaPath = path.join(process.cwd(), 'prisma', 'schema.prisma');
  if (!fs.existsSync(schemaPath) || !fs.readFileSync(schemaPath, 'utf8').includes('model MarketplaceInvitation'))
    throw new Error('Run node apply-invitations-integration.cjs first, from your backend root.');
  const prisma = await connect();
  try {
    const [table] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public."MarketplaceInvitation"')::text AS tbl`);
    const [enumRow] = await prisma.$queryRawUnsafe(`SELECT EXISTS (SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid=e.enumtypid WHERE t.typname='NotificationType' AND e.enumlabel='INVITATION_RECEIVED') AS present`);
    if (table.tbl && enumRow.present) { console.log('Invitation table and notification type already exist. Nothing changed.'); return; }
    console.log('\nWill ADD only: MarketplaceInvitation table and INVITATION_RECEIVED notification enum value.');
    console.log('No existing tables, records or enum values will be deleted.');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try { answer = await rl.question('Type CREATE to continue: '); } finally { rl.close(); }
    if (answer.trim() !== 'CREATE') { console.log('Cancelled.'); return; }
    await prisma.$executeRawUnsafe(`ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'INVITATION_RECEIVED'`);
    await prisma.$executeRawUnsafe(`CREATE TABLE IF NOT EXISTS "MarketplaceInvitation" (
      "id" TEXT NOT NULL,
      "senderId" TEXT NOT NULL,
      "recipientUserId" TEXT,
      "inviteToken" TEXT NOT NULL,
      "kind" TEXT NOT NULL,
      "channel" TEXT NOT NULL,
      "recipientName" TEXT,
      "recipientEmail" TEXT,
      "recipientPhone" TEXT,
      "recipientCity" TEXT,
      "specialty" TEXT,
      "relationship" TEXT,
      "tone" TEXT NOT NULL,
      "message" TEXT NOT NULL,
      "status" TEXT NOT NULL DEFAULT 'PREPARED',
      "acceptedAt" TIMESTAMP(3),
      "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
      "updatedAt" TIMESTAMP(3) NOT NULL,
      CONSTRAINT "MarketplaceInvitation_pkey" PRIMARY KEY ("id"),
      CONSTRAINT "MarketplaceInvitation_senderId_fkey" FOREIGN KEY ("senderId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE,
      CONSTRAINT "MarketplaceInvitation_recipientUserId_fkey" FOREIGN KEY ("recipientUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
    )`);
    await prisma.$executeRawUnsafe('CREATE UNIQUE INDEX IF NOT EXISTS "MarketplaceInvitation_inviteToken_key" ON "MarketplaceInvitation"("inviteToken")');
    await prisma.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MarketplaceInvitation_senderId_createdAt_idx" ON "MarketplaceInvitation"("senderId", "createdAt")');
    await prisma.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MarketplaceInvitation_recipientUserId_status_idx" ON "MarketplaceInvitation"("recipientUserId", "status")');
    await prisma.$executeRawUnsafe('CREATE INDEX IF NOT EXISTS "MarketplaceInvitation_recipientEmail_status_idx" ON "MarketplaceInvitation"("recipientEmail", "status")');
    console.log('SUCCESS: Invitation table and notification type created. Existing data preserved.');
    console.log('NOTE: Direct SQL is not added to Prisma migration history; reconcile before future prisma migrate deploy.');
  } finally { await prisma.$disconnect(); }
}
main().catch(err => { console.error('Invitation database setup stopped:', err.message || err); process.exitCode = 1; });
