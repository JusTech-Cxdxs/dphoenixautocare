/**
 * Deleting a staff member: two steps, both for the MD only. First the
 * Recycle bin (restorable), then "Delete permanently" from the bin, confirmed
 * by typing their email (or, for someone without a login, their full name). Permanent deletion removes the
 * account, sessions and sign-in records and erases the personal details, but
 * keeps the name on past work and records who deleted them, when and why. The
 * Administrator can only switch someone off. Read from the
 * source: the database half is exercised by the browser tests.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const fnBody = (file: string, name: string) => {
  const s = src(file);
  const at = s.indexOf(`export async function ${name}(`);
  assert.ok(at > 0, `${name} is in ${file}`);
  const end = s.indexOf('\nexport ', at + 10);
  return s.slice(at, end < 0 ? undefined : end);
};

test('only the MD moves staff to the bin or deletes them permanently', () => {
  for (const fn of ['deleteStaffToBin', 'deleteStaffPermanently']) {
    const body = fnBody('lib/actions/users-admin.ts', fn);
    const guard = body.indexOf("if (!p.roleSlugs.includes('owner')) throw new Error(");
    assert.ok(guard > 0, `${fn}: the MD only`);
    assert.ok(guard < body.indexOf('prisma.'), `${fn}: checked before anything is read or changed`);
    assert.match(body, /You can switch the account off instead\./, `${fn}: the plain-words way out`);
    assert.match(body, /userId === p\.userId\) throw new Error\('You cannot delete your own account\.'\)/, fn);
    assert.match(body, /The platform owner's account cannot be deleted\./, fn);
    assert.match(body, /PLATFORM_OWNER_EMAIL/, fn);
    assert.match(body, /A master administrator cannot be deleted\./, fn);
  }
});

test('the Administrator switches a person off; only the MD has delete', () => {
  const set = fnBody('lib/actions/users-admin.ts', 'setStaffActive');
  // (Switching off signs the person out; it never deletes or erases them.)
  assert.doesNotMatch(set, /eraseStaffAccount|moveStaffToBin|user\.delete\(|user\.deleteMany\(/);
  const page = src('app/(app)/users/page.tsx');
  // The delete form on the Users page is shown to the MD only.
  const del = page.indexOf('action={deleteStaffFormAction}');
  assert.ok(del > 0);
  assert.match(page.slice(Math.max(0, del - 300), del), /\{isMd && /);
  assert.match(src('lib/actions/users-admin.ts'), /isMd: p\.roleSlugs\.includes\('owner'\),/);
  // On the Recycle bin, "Delete permanently" is shown to the MD only.
  const bin = src('app/(app)/recycle-bin/page.tsx');
  assert.match(bin, /isMd && r\.staffEmail \? <DeleteStaffPermanently /);
  assert.match(src('lib/actions/recycle-bin.ts'), /isMd: p\.roleSlugs\.includes\('owner'\),/);
});

test('permanent deletion: from the bin only, with a reason and the email typed exactly', () => {
  const body = fnBody('lib/actions/users-admin.ts', 'deleteStaffPermanently');
  assert.match(body, /Give the reason for deleting this staff member permanently\./);
  assert.match(body, /if \(!user\.binnedAt\) throw new Error\('Move the account to the Recycle bin first\./);
  assert.match(body, /const typed = confirmEmail\.trim\(\)\.toLowerCase\(\);/);
  assert.match(body, /typed !== user\.email\.toLowerCase\(\) && typed !== user\.fullName\.trim\(\)\.toLowerCase\(\)/);
  assert.match(body, /This staff member has already been deleted permanently\./);
  // Every refusal comes before the erase.
  const erase = body.indexOf('eraseStaffAccount(');
  for (const m of ['binnedAt)', 'confirmEmail', "includes('owner')", 'erasedAt)']) assert.ok(body.indexOf(m) < erase, m);
  // The record of the deletion: who, when (the audit entry's own time) and why, by name, never the email.
  assert.match(body, /action: 'user\.deleted_permanently'/);
  const audit = body.slice(body.indexOf("action: 'user.deleted_permanently'"));
  assert.match(audit, /reason: why/);
  assert.doesNotMatch(audit.slice(0, audit.indexOf('});')), /email/);
});

test('erase: account, sessions and sign-in records gone; email, phone, company email and photo erased; the name stays', () => {
  const body = fnBody('lib/staff-delete.ts', 'eraseStaffAccount');
  assert.match(body, /prisma\.\$transaction\(/);
  for (const t of ['session', 'account', 'verification', 'userRole', 'employeeProfile']) assert.match(body, new RegExp(`tx\\.${t}\\.deleteMany\\(`), t);
  const data = body.slice(body.indexOf('tx.user.update('));
  assert.match(data, /email: erasedEmail\(userId\)/);
  for (const f of ['phone: null', 'photoUrl: null', 'companyEmail: null', 'image: null', 'isActive: false']) assert.ok(data.includes(f), f);
  for (const f of ['erasedAt: now', 'erasedById: by.actorId', 'erasedReason: by.reason']) assert.ok(data.includes(f), f);
  // The name is never touched, and the row is never deleted (job cards and estimates point at it).
  assert.doesNotMatch(data.slice(0, data.indexOf('});')), /fullName/);
  assert.doesNotMatch(body, /tx\.user\.delete/);
  // The bin's saved copy held the personal details.
  assert.match(body, /snapshot: Prisma\.DbNull/);
  assert.match(src('lib/staff-delete.ts'), /deleted-\$\{userId\}@deleted\.invalid/);
});

test('the schema records who deleted them, when and why (added columns only)', () => {
  const schema = src('../../packages/database/prisma/schema.prisma');
  const user = schema.slice(schema.indexOf('model User {'), schema.indexOf('\n}', schema.indexOf('model User {')));
  assert.match(user, /erasedAt\s+DateTime\?/);
  assert.match(user, /erasedById\s+String\?/);
  assert.match(user, /erasedReason\s+String\?/);
});

test('staff wait in the bin until restored or deleted permanently: no expiry, no bulk purge', () => {
  const s = src('lib/recycle-bin/server.ts');
  assert.match(s, /export const STAFF_KEPT_UNTIL = new Date\(Date\.UTC\(9999, 11, 31\)\)/);
  assert.match(s, /const purgeAfter = STAFF_KEPT_UNTIL;/);
  assert.match(s, /restoredAt: null, purgedAt: null, entityType: \{ not: 'User' \}/);
});

test('the Recycle bin screen asks for the email in plain words', () => {
  const page = src('app/(app)/recycle-bin/page.tsx');
  assert.match(page, /Delete permanently/);
  assert.match(page, /This cannot be undone\./);
  assert.match(page, /Their name stays on past job cards, estimates and history\./);
  assert.match(page, /name="confirmEmail"/);
  assert.match(page, /name="reason"/);
  assert.match(page, /has been deleted permanently\. Their name stays on past work\./);
  // No countdown on a staff account (it has no time limit).
  assert.match(page, /if \(r\.entityType === 'User'\) return <StatusChip tone="brand" label="No time limit" \/>;/);
});
