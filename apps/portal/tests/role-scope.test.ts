/**
 * Phase 1, "each role sees only its own work": the pure parts of the rule, tested without a database.
 * Money and contact details are cut where they are read (lib/authz/redact.ts); the two permissions are held by every role
 * except the technician; a vehicle's link follows the person's access; the page rules and the menu agree.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ROLE_GRANTS, decide, withheldFor, type PermissionKey, type Principal } from '../lib/authz/catalogue';
import { historyWithoutMoney, withoutContact, withoutEstimatePrices, withoutLinePrices, withoutMoneyKeys } from '../lib/authz/redact';
import { vehicleAccessFor, vehicleHrefFor } from '../lib/authz/vehicle-link';
import { pageOpens, ruleFor } from '../lib/authz/page-areas';
import { opensFor } from '../lib/authz/page-table';

const read = (f: string) => readFileSync(join(__dirname, '..', '..', f), 'utf8');
const principal = (role: string): Principal => ({ userId: 'u', isSuperAdmin: false, roleSlugs: [role], branchId: 'b', departmentId: null, orgBranchIds: ['b'], withheld: withheldFor([role], { frontDeskSeesMoney: true }, []) });
const may = (role: string) => (k: PermissionKey) => decide(principal(role), k).allowed;

test('every role holds money and contact except the technician', () => {
  const roles = Object.keys(ROLE_GRANTS).filter((r) => ROLE_GRANTS[r]!['workshop.job_card.view'] || ROLE_GRANTS[r]!['workshop.view']);
  assert.ok(roles.length > 5);
  for (const r of roles.filter((x) => x !== 'technician')) {
    assert.ok(may(r)('workshop.job_card.money'), `${r} holds money`);
    assert.ok(may(r)('workshop.customer.contact'), `${r} holds contact`);
  }
  assert.equal(may('technician')('workshop.job_card.money'), false);
  assert.equal(may('technician')('workshop.customer.contact'), false);
});

test('estimate lines and estimates lose every figure but keep the work', () => {
  const line = withoutLinePrices({ description: 'Brake pads', unitPrice: 100, amount: 200, discountAmount: 5, quantity: 2, matchedPart: { name: 'Pad', sellingPrice: 100 } });
  assert.deepEqual({ unitPrice: line.unitPrice, amount: line.amount, discountAmount: line.discountAmount, sellingPrice: line.matchedPart.sellingPrice }, { unitPrice: null, amount: null, discountAmount: null, sellingPrice: null });
  assert.equal(line.description, 'Brake pads');
  assert.equal(line.quantity, 2);
  const est = withoutEstimatePrices({ status: 'DRAFT', discountAmount: 10, discountReason: 'loyal', vatRate: 7.5, lineItems: [{ description: 'x', unitPrice: 1, amount: 1, discountAmount: null }] });
  assert.equal(est.discountAmount, null);
  assert.equal(est.discountReason, null);
  assert.equal(est.vatRate, null);
  assert.equal(est.lineItems[0]!.amount, null);
  assert.equal(est.status, 'DRAFT');
  assert.equal(withoutEstimatePrices(null), null);
});

test('a customer loses phone, other phone, email and address; the name stays', () => {
  const c = withoutContact({ fullName: 'Ada', phone: '0800', altPhone: '0801', email: 'a@b.c', address: '1 Street' });
  assert.deepEqual([c.phone, c.altPhone, c.email, c.address], [null, null, null, null]);
  assert.equal(c.fullName, 'Ada');
  assert.equal(withoutContact(undefined), undefined);
});

test('a history without money drops payment, refund, invoice and credit entries and the figures of the rest', () => {
  const kept = historyWithoutMoney([
    { action: 'payment.recorded', metadata: { amount: 5 } },
    { action: 'refund.recorded', metadata: { amount: 5 } },
    { action: 'credit.note', metadata: { amount: 5 } },
    { action: 'invoice.created', metadata: {} },
    { action: 'estimate.approved', metadata: { total: 9, note: 'ok', lines: [{ unitPrice: 1, name: 'a' }] } },
  ]);
  assert.deepEqual(kept.map((e) => e.action), ['estimate.approved']);
  assert.deepEqual(kept[0]!.metadata, { note: 'ok', lines: [{ name: 'a' }] });
  assert.deepEqual(withoutMoneyKeys({ balance: 1, deep: { price: 2, keep: 3 } }), { deep: { keep: 3 } });
});

test('a vehicle links where the person may open it: the lists, the VIN page, own jobs only, or nowhere', () => {
  const v = { id: 'v1', chassisNumber: 'JALFRR90LM7000123' };
  assert.equal(vehicleHrefFor(vehicleAccessFor(may('receptionist'), false), v), '/workshop/vehicles/v1/edit');
  assert.equal(vehicleHrefFor(vehicleAccessFor(may('technician'), true), v), '/vehicles/JALFRR90LM7000123');
  assert.equal(vehicleHrefFor(vehicleAccessFor(may('technician'), true), { id: 'v2', chassisNumber: null }), null, 'no VIN, no link');
  assert.equal(vehicleHrefFor(vehicleAccessFor(may('finance-officer'), false), v), null, 'Accounts opens no vehicle');
});

test('a technician’s menu and pages: only their own work', () => {
  const t = may('technician');
  for (const url of ['/workshop/customers', '/workshop/vehicles', '/workshop/refunds', '/workshop/custody', '/workshop/service-tracker', '/crm', '/fleet', '/workshop/job-cards/[id]/check-in', '/workshop/job-cards/[id]/release']) {
    assert.equal(pageOpens(url, t, principal('technician')), false, url);
  }
  for (const url of ['/workshop/job-cards', '/workshop/job-cards/[id]', '/workshop/job-cards/[id]/examination']) assert.equal(pageOpens(url, t, principal('technician')), true, url);
});

test('the release, refunds and customer lists follow the rules of the brief', () => {
  assert.equal(opensFor('owner', '/workshop/job-cards/[id]/release'), 'yes');
  for (const r of ['front-desk-admin', 'workshop-manager', 'workshop-supervisor', 'finance-officer', 'receptionist', 'technician']) assert.equal(opensFor(r, '/workshop/job-cards/[id]/release'), 'no', r);
  for (const r of ['owner', 'front-desk-admin', 'finance-officer']) assert.equal(opensFor(r, '/workshop/refunds'), 'yes', r);
  for (const r of ['workshop-manager', 'receptionist', 'technician', 'workshop-supervisor']) assert.equal(opensFor(r, '/workshop/refunds'), 'no', r);
  assert.ok(ruleFor('/workshop/refunds')!.any.includes('workshop.refund.record'));
});

test('a page that moves the person on returns a redirect component, never throws one while streaming (React error #310)', () => {
  for (const f of ['app/(app)/data-exchange/new/page.tsx', 'app/(app)/users/page.tsx', 'app/(app)/workshop/customers/page.tsx', 'app/(app)/organisation/check/page.tsx', 'app/(app)/support/assist/page.tsx', 'app/(app)/security/page.tsx']) {
    assert.doesNotMatch(read(f), /\bredirect\(/, `${f} must not throw a redirect`);
  }
  assert.match(read('app/(app)/data-exchange/new/page.tsx'), /<PageRedirect to="\/data-exchange" \/>/);
});

test('"What I can do here" lists only what the person can open, and no link leads to a page that does not exist', async () => {
  const { highlightsFor, guideFor, HIGHLIGHTS } = await import('../lib/help/features');
  const { pageOpens } = await import('../lib/authz/page-areas');
  const { decide } = await import('../lib/authz/catalogue');
  assert.ok(!HIGHLIGHTS.some((h) => h.href === '/crm/customers'), 'Customer 360 links to the customers page that exists');
  for (const slug of ['technician', 'workshop-supervisor', 'receptionist', 'front-desk-admin', 'owner']) {
    const p = principal(slug);
    const allowed = (k: Parameters<typeof decide>[1]) => decide(p, k).allowed;
    for (const h of highlightsFor(p)) assert.ok(pageOpens(h.href, allowed, p), `${slug}: "${h.title}" leads to ${h.href}, which refuses them`);
    for (const g of guideFor(p)) for (const e of g.entries) assert.ok(e.opens, `${slug}: "${e.title}" is listed but its page refuses them`);
  }
  const tech = highlightsFor(principal('technician')).map((h) => h.id);
  for (const id of ['service-tracker', 'custody', 'exit-pass']) assert.ok(!tech.includes(id), `technician is not told about ${id}`);
  const guideTech = guideFor(principal('technician')).flatMap((g) => g.entries).map((e) => e.href);
  for (const h of ['/workshop/service-tracker', '/workshop/custody']) assert.ok(!guideTech.includes(h), `technician's guide leaves out ${h}`);
  // New Vehicle Services are off in this edition: their steps are not offered to anyone, so no role reads steps it cannot carry out.
  for (const slug of ['technician', 'front-desk-admin', 'owner']) {
    const ids = guideFor(principal(slug)).flatMap((g) => g.entries).map((e) => e.id);
    for (const id of ['service-open', 'service-inspection', 'service-estimate']) assert.ok(!ids.includes(id), `${slug}'s guide leaves out ${id} while Vehicle Services are off`);
  }
});
