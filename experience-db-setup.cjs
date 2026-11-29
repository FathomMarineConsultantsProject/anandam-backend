/**
 * Anandam Experiences: safe one-time ADDITIVE table setup.
 * Exactly ONE new table. No schema-engine, no npm install, no table resets.
 * Run in the backend root: node -r dotenv/config .\experience-db-setup.cjs
 * NOTE: this direct SQL does not modify Prisma migration history.
 */
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { PrismaClient } = require('@prisma/client');
async function main() {
  const schemaFile = path.join(process.cwd(), 'prisma', 'schema.prisma');
  if (!fs.existsSync(schemaFile) || !/model\s+MarketplaceExperience\s*\{/.test(fs.readFileSync(schemaFile, 'utf8'))) {
    throw new Error('Copy the updated prisma/schema.prisma first, then run from the backend root.');
  }
  if (!process.env.DIRECT_DATABASE_URL) throw new Error('DIRECT_DATABASE_URL is required in your existing .env.');
  const url = new URL(process.env.DIRECT_DATABASE_URL);
  if (!['postgresql:', 'postgres:'].includes(url.protocol)) throw new Error('DIRECT_DATABASE_URL must be a postgres URL.');
  if (url.hostname === 'pooled.db.prisma.io') { url.hostname = 'db.prisma.io'; console.log('Using Prisma Postgres direct host only for setup (.env unchanged).'); }
  else if (url.hostname.startsWith('pooled.')) throw new Error('Unknown pooled host; obtain a direct URL before running.');
  const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } }, log: ['error'] });
  try {
    const [where] = await prisma.$queryRawUnsafe('SELECT current_database() AS database, current_schema() AS schema');
    if (where.schema !== 'public') throw new Error('Only the public schema is supported.');
    const [userTable] = await prisma.$queryRawUnsafe(`SELECT to_regclass('"User"') AS tbl`);
    if (!userTable.tbl) throw new Error('Existing User table missing; incorrect database.');
    const [existing] = await prisma.$queryRawUnsafe(`SELECT to_regclass('"MarketplaceExperience"') AS tbl`);
    if (existing.tbl) { console.log('MarketplaceExperience already exists. No changes made.'); return; }
    console.log('\nAnandam Experiences DB update');
    console.log('Database:', where.database, '| schema:', where.schema, '| server:', url.hostname);
    console.log('Will create 1 table: MarketplaceExperience.');
    console.log('All existing tables and rows will be preserved.\n');
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    let answer;
    try { answer = await rl.question('Type CREATE to continue (anything else cancels): '); } finally { rl.close(); }
    if (answer.trim() !== 'CREATE') { console.log('Cancelled: no change.'); return; }
    await prisma.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET LOCAL lock_timeout = '5s'");
      await tx.$executeRawUnsafe(`CREATE TABLE "MarketplaceExperience" (
        "id" TEXT NOT NULL,
        "authorId" TEXT NOT NULL,
        "authorName" TEXT NOT NULL,
        "authorPhotoUrl" TEXT,
        "authorPhotoPathname" TEXT,
        "placeVisited" TEXT NOT NULL,
        "city" TEXT NOT NULL,
        "visitType" TEXT NOT NULL DEFAULT 'DAY_VISIT',
        "reasonForVisit" TEXT NOT NULL,
        "timeSpent" TEXT NOT NULL,
        "currency" TEXT NOT NULL DEFAULT 'INR',
        "amountSpent" DECIMAL(12,2),
        "rating" INTEGER,
        "title" TEXT NOT NULL,
        "body" TEXT NOT NULL,
        "photos" JSONB NOT NULL DEFAULT '[]'::jsonb,
        "likedBy" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
        "status" TEXT NOT NULL DEFAULT 'DRAFT',
        "publishedAt" TIMESTAMP(3),
        "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "updatedAt" TIMESTAMP(3) NOT NULL,
        CONSTRAINT "MarketplaceExperience_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "MarketplaceExperience_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE
      )`);
      await tx.$executeRawUnsafe('CREATE INDEX "MarketplaceExperience_status_publishedAt_idx" ON "MarketplaceExperience"("status", "publishedAt")');
      await tx.$executeRawUnsafe('CREATE INDEX "MarketplaceExperience_authorId_updatedAt_idx" ON "MarketplaceExperience"("authorId", "updatedAt")');
      await tx.$executeRawUnsafe('CREATE INDEX "MarketplaceExperience_city_publishedAt_idx" ON "MarketplaceExperience"("city", "publishedAt")');
    }, { timeout: 60000 });
    console.log('\nSUCCESS: MarketplaceExperience created. Existing data preserved.');
    console.log('This direct SQL setup is not entered into Prisma migration history.');
  } finally { await prisma.$disconnect(); }
}
main().catch(e => { console.error('Setup stopped:', e?.message || e); process.exitCode = 1; });
