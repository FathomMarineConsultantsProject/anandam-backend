/**
 * Anandam Experiences: READ-ONLY connection/schema diagnostic.
 * Run: node -r dotenv/config .\experience-db-check.cjs
 * Never creates, modifies or drops tables, rows, or indexes.
 */
'use strict';
const { Prisma, PrismaClient } = require('@prisma/client');

const required = [
  'id','authorId','authorName','authorPhotoUrl','authorPhotoPathname',
  'placeVisited','city','visitType','reasonForVisit','timeSpent','currency',
  'amountSpent','rating','title','body','photos','likedBy','status',
  'publishedAt','createdAt','updatedAt'
];
function safeDbName(raw) {
  if (!raw) return '(not set)';
  try { const parsed = new URL(raw); return `${parsed.protocol}//${parsed.hostname}/${parsed.pathname.replace(/^\//, '') || '(default)'}`; }
  catch { return '(unrecognized URL format)'; }
}
function directUrl() {
  const raw = process.env.DIRECT_DATABASE_URL;
  if (!raw) return null;
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('DIRECT_DATABASE_URL must be a PostgreSQL URL.');
  if (url.hostname === 'pooled.db.prisma.io') url.hostname = 'db.prisma.io';
  else if (url.hostname.startsWith('pooled.')) throw new Error('Unknown pooled direct host; cannot safely convert.');
  return url.toString();
}
async function checkDirect(url) {
  if (!url) { console.log('DIRECT_DATABASE_URL: missing; cannot inspect table safely.'); return false; }
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const [info] = await prisma.$queryRawUnsafe('SELECT current_database() AS db, current_schema() AS schema');
    console.log('Direct database:', info.db, 'schema:', info.schema);
    if (info.schema !== 'public') { console.log('ERROR: Expected public schema.'); return false; }
    const [result] = await prisma.$queryRawUnsafe(`SELECT to_regclass('public."MarketplaceExperience"')::text AS tbl`);
    if (!result.tbl) {
      console.log('MISSING TABLE: public."MarketplaceExperience"');
      console.log('FIX: node -r dotenv/config .\\experience-db-setup.cjs  (type CREATE)');
      return false;
    }
    const columns = await prisma.$queryRawUnsafe(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'MarketplaceExperience'`
    );
    const existing = new Set(columns.map(row => row.column_name));
    const missing = required.filter(name => !existing.has(name));
    if (missing.length) { console.log('ERROR: Experience table is missing columns:', missing.join(', ')); return false; }
    const [count] = await prisma.$queryRawUnsafe('SELECT COUNT(*)::int AS n FROM "MarketplaceExperience"');
    console.log('OK: MarketplaceExperience table + all 21 expected columns present. Rows:', count.n);
    return true;
  } finally { await prisma.$disconnect(); }
}
async function checkRuntime() {
  const prisma = new PrismaClient();
  try {
    if (!prisma.marketplaceExperience) {
      console.log('RUNTIME CLIENT OUTDATED: marketplaceExperience delegate missing.');
      console.log('FIX: npx prisma generate --schema=prisma/schema.prisma && npm run build');
      return false;
    }
    const count = await prisma.marketplaceExperience.count();
    console.log('OK: DATABASE_URL runtime query succeeded. Experience rows:', count);
    return true;
  } catch (error) {
    console.log('RUNTIME QUERY FAILED (code):', error.code || '(not provided)');
    console.log('RUNTIME QUERY FAILED (message):', String(error.message || error).slice(0, 1500));
    console.log('IMPORTANT: If direct query succeeds but runtime fails, compare the Vercel DATABASE_URL and DIRECT_DATABASE_URL with your local environment.');
    return false;
  } finally { await prisma.$disconnect(); }
}
(async function main() {
  console.log('\nAnandam Experiences - READ-ONLY database check');
  console.log('Prisma version:', Prisma.prismaVersion.client);
  console.log('DATABASE_URL:', safeDbName(process.env.DATABASE_URL));
  console.log('DIRECT_DATABASE_URL:', safeDbName(process.env.DIRECT_DATABASE_URL));
  const directOkay = await checkDirect(directUrl());
  const runtimeOkay = await checkRuntime();
  console.log('\nRESULT:', directOkay && runtimeOkay ? 'LOCAL SCHEMA AND CONNECTION OK' : 'INVESTIGATION NEEDED');
  console.log('If local passes but deployed frontend still gets 500: inspect Vercel backend Runtime Logs for "Experience API error" and check deployment env vars.');
  if (!directOkay || !runtimeOkay) process.exitCode = 1;
})().catch(error => { console.error('Check failed:', String(error.message || error)); process.exitCode = 1; });
