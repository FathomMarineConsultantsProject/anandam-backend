/**
 * Anandam Experiences: one-time ADDITIVE setup with transient connection retries.
 * Run in the existing backend folder:
 *   node -r dotenv/config .\experience-db-setup.cjs
 *
 * Creates ONLY public."MarketplaceExperience" when absent.
 * Does NOT alter existing tables, modify .env, install packages, or reset data.
 * Direct SQL does NOT update Prisma migration history.
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline/promises');
const { PrismaClient } = require('@prisma/client');

const WAIT_MS = [1200, 2500];
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let approved = false;

function prepareUrl(raw, pooled = false) {
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('DIRECT_DATABASE_URL must be a PostgreSQL URL.');
  }
  if (!['db.prisma.io', 'pooled.db.prisma.io'].includes(url.hostname)) {
    throw new Error('Unexpected database host: refusing to change or guess credentials.');
  }
  url.hostname = pooled ? 'pooled.db.prisma.io' : 'db.prisma.io';
  // Prisma Postgres requires TLS; do not override an existing explicit setting.
  if (!url.searchParams.has('sslmode')) url.searchParams.set('sslmode', 'require');
  if (!url.searchParams.has('connect_timeout')) url.searchParams.set('connect_timeout', '15');
  if (!url.searchParams.has('connection_limit')) url.searchParams.set('connection_limit', '1');
  return url;
}

function transient(error) {
  const message = String(error?.message || error);
  return ['P1001', 'P1002', 'P1008'].includes(error?.code) ||
    /can't reach database|timed out|timeout|connection (refused|closed|reset)|connection terminated/i.test(message);
}

async function confirmOnce(database, host) {
  if (approved) return true;
  console.log('\nAnandam Experiences database update');
  console.log('Database:', database, '| Schema: public | Server:', host);
  console.log('Will ADD exactly one table: public."MarketplaceExperience".');
  console.log('Existing resort properties, users, events and all other tables remain unchanged.');
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  let answer = '';
  try {
    answer = await rl.question('Type CREATE to continue (anything else cancels): ');
  } finally {
    rl.close();
  }
  if (answer.trim() !== 'CREATE') {
    console.log('Cancelled: database unchanged.');
    return false;
  }
  approved = true;
  return true;
}

async function attempt(url, isPooled) {
  const prisma = new PrismaClient({ datasources: { db: { url: url.toString() } } });
  try {
    await prisma.$connect();
    const [where] = await prisma.$queryRawUnsafe(
      'SELECT current_database() AS database, current_schema() AS schema'
    );
    if (where?.schema !== 'public') throw new Error('Unexpected database schema; refusing to create anything.');

    const [userTable] = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('public."User"')::text AS tbl`
    );
    if (!userTable?.tbl) throw new Error('Existing User table is missing; refusing to create anything in this database.');

    const [existing] = await prisma.$queryRawUnsafe(
      `SELECT to_regclass('public."MarketplaceExperience"')::text AS tbl`
    );
    if (existing?.tbl) {
      console.log('OK: public."MarketplaceExperience" already exists. No changes made.');
      return 'already';
    }

    if (!(await confirmOnce(where.database, url.hostname))) return 'cancelled';

    // A single short transaction makes table + index creation atomic.
    // SET LOCAL affects only this transaction (safe even with a pooler).
    await prisma.$transaction(async (tx) => {
      const [check] = await tx.$queryRawUnsafe(
        `SELECT to_regclass('public."MarketplaceExperience"')::text AS tbl`
      );
      if (check?.tbl) return; // Another attempt already committed successfully.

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
        CONSTRAINT "MarketplaceExperience_authorId_fkey"
          FOREIGN KEY ("authorId") REFERENCES "User"("id")
          ON DELETE CASCADE ON UPDATE CASCADE
      )`);
      await tx.$executeRawUnsafe(
        'CREATE INDEX "MarketplaceExperience_status_publishedAt_idx" ON "MarketplaceExperience"("status", "publishedAt")'
      );
      await tx.$executeRawUnsafe(
        'CREATE INDEX "MarketplaceExperience_authorId_updatedAt_idx" ON "MarketplaceExperience"("authorId", "updatedAt")'
      );
      await tx.$executeRawUnsafe(
        'CREATE INDEX "MarketplaceExperience_city_publishedAt_idx" ON "MarketplaceExperience"("city", "publishedAt")'
      );
    }, { maxWait: 5000, timeout: 10000 });

    console.log('\nSUCCESS: public."MarketplaceExperience" is created.');
    console.log('Existing tables and data were preserved.');
    console.log('Note: Direct SQL is not recorded in Prisma migration history.');
    if (isPooled) console.log('Setup completed through the pooled PostgreSQL host in one transaction.');
    return 'created';
  } finally {
    await prisma.$disconnect().catch(() => {});
  }
}

async function main() {
  const schemaFile = path.join(process.cwd(), 'prisma', 'schema.prisma');
  if (!fs.existsSync(schemaFile) ||
      !/model\s+MarketplaceExperience\s*\{/.test(fs.readFileSync(schemaFile, 'utf8'))) {
    throw new Error('Missing MarketplaceExperience model. Check prisma/schema.prisma and run from the existing backend root.');
  }
  if (!process.env.DIRECT_DATABASE_URL) throw new Error('DIRECT_DATABASE_URL missing from existing .env.');

  const direct = prepareUrl(process.env.DIRECT_DATABASE_URL, false);
  const pooled = prepareUrl(process.env.DIRECT_DATABASE_URL, true);
  console.log('Anandam Experiences: ONE-TABLE setup (no existing data changed)');
  console.log('Testing the direct Prisma Postgres connection first.');

  // Prefer the documented direct host. If it is intermittently unreachable,
  // retry with a fresh Prisma engine before trying the pooled host.
  for (const [url, label] of [[direct, 'Direct'], [pooled, 'Pooled fallback']]) {
    for (let i = 0; i < 3; i++) {
      try {
        console.log(`${label} connection attempt ${i + 1}/3: ${url.hostname}`);
        const outcome = await attempt(url, label === 'Pooled fallback');
        if (outcome === 'created' || outcome === 'already' || outcome === 'cancelled') return;
      } catch (error) {
        const code = error?.code || 'NO_CODE';
        console.error(`${label} connection attempt ${i + 1} failed [${code}]: ${String(error?.message || error).split('\n').map(x => x.trim()).filter(Boolean).slice(-1)[0]?.slice(0, 280)}`);
        if (!transient(error)) throw error;
        if (i < WAIT_MS.length) await pause(WAIT_MS[i]);
      }
    }
  }
  throw new Error('Both direct and pooled connections failed after retries. No schema reset attempted. Verify credentials/TLS and try later.');
}

main().catch((error) => {
  console.error('Setup stopped:', String(error?.message || error).slice(0, 1200));
  process.exitCode = 1;
});
