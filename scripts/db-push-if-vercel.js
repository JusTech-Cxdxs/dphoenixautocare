#!/usr/bin/env node
/**
 * Syncs the Prisma schema to the production database during a Vercel
 * production build, so schema changes deploy without a manual step.
 *
 * Uses `prisma db push` rather than `prisma migrate deploy`: the project has
 * no migration history, and db push reconciles the database with
 * schema.prisma directly. It never uses --accept-data-loss, so anything
 * destructive fails the deploy. Preview builds never touch the database.
 *
 * Skipped outside Vercel (e.g. GitHub Actions CI), so pull-request builds
 * need no DATABASE_URL.
 */
const { execSync } = require('child_process');
const path = require('path');
const { applyPredeploySql, applyPostdeploySql } = require('./apply-predeploy-sql');

if (!process.env.VERCEL) {
  console.log('[db-push] Skipping — not running on Vercel.');
  process.exit(0);
}

if (process.env.VERCEL_ENV !== 'production') {
  // Preview builds (every pull request) share the same DATABASE_URL — they
  // must NEVER change the live database before the change is merged.
  console.log(`[db-push] Skipping — ${process.env.VERCEL_ENV || 'unknown'} deployment; only production changes the database.`);
  process.exit(0);
}

if (!process.env.DATABASE_URL) {
  console.log('[db-push] Skipping — DATABASE_URL is not set for this deployment yet.');
  process.exit(0);
}

const schemaPath = path.resolve(__dirname, '..', 'packages/database/prisma/schema.prisma');

// Additive, re-runnable SQL first (unique indexes on new optional columns…),
// so the push below has nothing it would refuse. See apply-predeploy-sql.js.
applyPredeploySql();

console.log('[db-push] Pushing Prisma schema to the database...');
// No --accept-data-loss: a change that would drop a column, table or data
// stops the deploy. Such changes go through a reviewed SQL script and a backup.
execSync(`npx prisma db push --schema="${schemaPath}" --skip-generate`, {
  stdio: 'inherit',
});
// Then the protections that must cover every table — including any the push
// just created: row-level security on, no access for Supabase's public roles.
applyPostdeploySql();

// The first install: on a database with NO organisation at all (a new, empty
// installation) it makes D'Phoenix Autocare, its workshop, departments and
// roles, and the platform account (MASTER_ADMIN_*); on any other database it
// does nothing. Before the demo step, so the real organisation always comes
// first. A failure here stops the deploy with the reason (scripts/first-install.js).
try {
  execSync('node scripts/first-install.js', { cwd: path.resolve(__dirname, '..'), stdio: 'inherit' });
} catch {
  console.error('[db-push] Stopped: the first install did not finish (the reason is in the [first-install] lines above).');
  process.exit(1);
}

// The demo organisation (D'Phoenix Autocare (Demo), its own organisation, never the real one), its people and
// sign-ins (apps/portal/lib/demo) and, the first time, its demo records, only when the environment asks for them. Idempotent and never a reason for a
// deploy to fail: the schema is already in place, so a problem here is
// reported and the build carries on (DEMO_STRICT=1 makes it stop).
// Only while BOTH: DEMO_STAFF_PASSWORD is set AND DEMO_LOAD is not "off" — the
// same rule as demoLoadAllowed() in apps/portal/lib/demo/pulse-core.ts (a test
// compares them). After the clean start neither is set: no demo, ever.
const demoLoadOff = (process.env.DEMO_LOAD || '').trim().toLowerCase() === 'off';
const demoPasswordSet = (process.env.DEMO_STAFF_PASSWORD || '').trim() !== '';
if (demoLoadOff) {
  console.log('[demo] Skipped: DEMO_LOAD=off — no demo organisation, people or records are made or refreshed on deploy.');
} else if (demoPasswordSet) {
  console.log('[demo] Making the demo people and sign-ins (DEMO_STAFF_PASSWORD is set)...');
  try {
    const fs = require('fs');
    const root = path.resolve(__dirname, '..');
    // The script reads the database through @ejo/database, which must be built.
    if (!fs.existsSync(path.join(root, 'packages/database/dist/index.js'))) execSync('npm run build --workspace=packages/database', { cwd: root, stdio: 'inherit' });
    execSync('npx tsx apps/portal/scripts/demo-people.ts', { cwd: root, stdio: 'inherit' });
    // The demo records, the first time only (the workshop's seven months).
    execSync('npx tsx apps/portal/scripts/demo-ensure.ts', { cwd: root, stdio: 'inherit' });
  } catch (err) {
    console.warn(`[demo] WARNING — the demo people were not made (${err && err.message ? err.message.split('\n')[0] : err}). The app still deploys; fix the cause (or DEMO_STRICT=1 to stop the build) and redeploy.`);
    if (process.env.DEMO_STRICT === '1') process.exit(1);
  }
} else {
  console.log('[demo] No demo: DEMO_STAFF_PASSWORD is not set, so no demo organisation, people or records are made.');
}
console.log('[db-push] Done.');
