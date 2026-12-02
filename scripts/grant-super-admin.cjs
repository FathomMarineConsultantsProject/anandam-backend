/**
 * Operator-run promotion of ONE existing USER account to SUPER_ADMIN.
 * Dry run unless --confirm is given.
 *
 *   node -r dotenv/config scripts/grant-super-admin.cjs --email someone@example.com
 *   node -r dotenv/config scripts/grant-super-admin.cjs --email someone@example.com --confirm
 */
'use strict';

const { PrismaClient } = require('@prisma/client');

async function main() {
  const args = process.argv.slice(2);
  const index = args.indexOf('--email');
  const email = index >= 0 ? String(args[index + 1] || '').trim().toLowerCase() : '';
  const confirm = args.includes('--confirm');

  if (!email || email.startsWith('--')) {
    throw new Error('Usage: grant-super-admin.cjs --email <address> [--confirm]');
  }
  if (!process.env.DATABASE_URL) {
    throw new Error('DATABASE_URL is missing.');
  }

  const target = new URL(process.env.DATABASE_URL);
  console.log(`Database: ${target.hostname}${target.pathname}`);

  const prisma = new PrismaClient();

  try {
    const matches = await prisma.user.findMany({
      where: { email: { equals: email, mode: 'insensitive' } },
      select: { id: true, email: true, fullName: true, role: true },
    });

    if (matches.length !== 1) {
      throw new Error(`Expected exactly one account, found ${matches.length}.`);
    }

    const user = matches[0];
    console.log(`Account: ${user.fullName} <${user.email}> role=${user.role}`);

    if (user.role === 'SUPER_ADMIN') {
      console.log('Already SUPER_ADMIN. Nothing to do.');
      return;
    }
    if (user.role !== 'USER') {
      throw new Error('Only a USER account can be promoted. Use a dedicated account.');
    }
    if (!confirm) {
      console.log('Dry run. Re-run with --confirm to promote this account.');
      return;
    }

    const result = await prisma.user.updateMany({
      where: { id: user.id, role: 'USER' },
      data: { role: 'SUPER_ADMIN' },
    });
    console.log(result.count === 1 ? 'Promoted to SUPER_ADMIN.' : 'Account changed; nothing updated.');
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => {
  console.error(error.message || error);
  process.exitCode = 1;
});
