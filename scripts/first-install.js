#!/usr/bin/env node
/**
 * The first install: run by the production deploy (scripts/db-push-if-vercel.js),
 * right after the schema and its SQL, and BEFORE anything else writes to the
 * database (the demo step comes after it).
 *
 * Only when the database holds NO organisation at all — a brand-new, empty
 * database, e.g. after scripts/reset/empty-application-tables.sql — it makes
 * what a new installation needs, and nothing else:
 *   • packages/database/prisma/seed.ts: the module list, D'Phoenix Autocare
 *     (slug dphoenix-autocare) with its name and details, the Victoria Island
 *     Workshop and its departments, its roles, and the platform account
 *     (the Master Administrator) from MASTER_ADMIN_EMAIL / MASTER_ADMIN_PASSWORD
 *     (MASTER_ADMIN_NAME optional);
 *   • scripts/v24-roles.sql: every other role of the catalogue;
 *   • the post-deploy SQL once more, so the new organisation gets exactly what
 *     an existing one got from it (roles, departments, switches).
 * No customers, vehicles, job cards or money; no demo.
 *
 * On a database that already has an organisation it does NOTHING (it only
 * counts the organisations), so it can never touch live data. It is
 * idempotent: a second deploy finds the organisation and stops.
 *
 * It never fails silently: an empty database without MASTER_ADMIN_EMAIL /
 * MASTER_ADMIN_PASSWORD, or a seed that fails, stops the deploy with the
 * reason in the build log (an empty installation nobody can sign in to is
 * never deployed). Never prints a password or the platform account's email.
 *
 * Run by the deploy only; by hand: node scripts/first-install.js (it then
 * acts on DATABASE_URL / DIRECT_URL, with the same rule).
 */
const { execSync } = require('child_process');
const path = require('path');

const root = path.resolve(__dirname, '..');
const tag = '[first-install]';

/** The decision, without the database (tests): what to do for a count of organisations. */
function firstInstallPlan(organisations, env = process.env) {
  if (organisations > 0) return { action: 'skip', why: `the database already has ${organisations} organisation${organisations === 1 ? '' : 's'}; nothing is created or changed.` };
  const missing = ['MASTER_ADMIN_EMAIL', 'MASTER_ADMIN_PASSWORD'].filter((n) => !(env[n] || '').trim());
  if (missing.length) return { action: 'fail', why: `the database has no organisation (a new, empty installation), but ${missing.join(' and ')} ${missing.length === 1 ? 'is' : 'are'} not set. Set ${missing.length === 1 ? 'it' : 'them'} in Vercel → Settings → Environment Variables (Production) and redeploy.` };
  return { action: 'install', why: 'the database has no organisation: a new, empty installation.' };
}

/** How many organisations the database holds (the schema is already in place). */
async function countOrganisations(url) {
  const { PrismaClient } = require('@prisma/client');
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  try {
    const rows = await prisma.$queryRawUnsafe('SELECT count(*)::int AS n FROM "organisations"');
    return Number(rows[0].n);
  } finally {
    await prisma.$disconnect();
  }
}

async function main() {
  // The session connection when there is one: Supabase's transaction pooler
  // cannot hold the prepared statements of a long script (as seed-if-vercel.js).
  const url = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!url) { console.log(`${tag} Skipping — DATABASE_URL is not set.`); return; }
  let organisations;
  try {
    organisations = await countOrganisations(url);
  } catch (err) {
    console.error(`${tag} FAILED — could not count the organisations (${err && err.message ? err.message.split('\n')[0] : err}). Nothing was created. The deploy stops so an empty installation is never deployed silently; fix the database connection and redeploy.`);
    process.exit(1);
  }
  const plan = firstInstallPlan(organisations);
  if (plan.action === 'skip') { console.log(`${tag} Skipped: ${plan.why}`); return; }
  if (plan.action === 'fail') { console.error(`${tag} FAILED — ${plan.why}`); process.exit(1); }

  console.log(`${tag} ${plan.why} Making D'Phoenix Autocare, its workshop, departments and roles, and the platform account...`);
  const env = { ...process.env, DATABASE_URL: url, DIRECT_URL: url };
  try {
    execSync('npx tsx packages/database/prisma/seed.ts', { cwd: root, stdio: 'inherit', env });
    execSync('npx prisma db execute --schema=packages/database/prisma/schema.prisma --file=scripts/v24-roles.sql', { cwd: root, stdio: 'inherit', env });
    // The post-deploy SQL ran before the organisation existed: once more, so it covers it too (re-runnable).
    require('./apply-predeploy-sql').applyPostdeploySql();
  } catch (err) {
    console.error(`${tag} FAILED — the first install did not finish (${err && err.message ? err.message.split('\n')[0] : err}). It is safe to redeploy: it only adds what is missing.`);
    process.exit(1);
  }
  const after = await countOrganisations(url).catch(() => null);
  console.log(`${tag} Done: ${after ?? '?'} organisation in the database. Sign in with the platform account (MASTER_ADMIN_EMAIL) and appoint the Owner / MD under Organisation → Owner / MD.`);
}

module.exports = { firstInstallPlan };

if (require.main === module) {
  main().catch((err) => {
    console.error(`${tag} FAILED — ${err && err.message ? err.message.split('\n')[0] : err}`);
    process.exit(1);
  });
}
