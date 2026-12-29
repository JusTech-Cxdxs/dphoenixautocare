/**
 * Stage 6 — Purchase Requests (cash for parts and outside jobs) and profit.
 *
 *  31. The older outside-purchase flow, switched on as "Purchase Request",
 *      with a type: Part (bought outside) or Outside job. A part can feed
 *      stock through a goods receipt once Inventory is on (it stays off).
 *  32. Raised from an approved estimate line: that line's selling price is
 *      locked and the expected profit shows at once. Before the customer's
 *      yes only the MD may raise one, with a reason. One approval: the MD.
 *      The Finance review stays behind a setting, off.
 *  33. Cash given: how, and who collected it; the Purchase Slip.
 *  34. Retiring: actual cost, change returned, a receipt photo. A cost above
 *      the cash given needs the MD. Cash not retired is outstanding against
 *      the collector.
 *  35. A cost price on every estimate line, staff only; a purchased line
 *      takes its cost from the retired purchase.
 *  36. The reconciliation on the job card, the MD only.
 *  37. The MD's profit and cash reports (screen, Excel, PDF).
 *
 * And the customer never sees a cost price, a Purchase Request, a profit, or
 * the words Store, External, Internal or Outside job.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import {
  PRICE_LOCKED, PURCHASE_TYPE_LABEL, approveRefusal, changeTopUpRefusal, cleanAmount, cleanMoney, dailyCash, defaultPurchaseType,
  excessRefusal, expectedProfit, feedsStock, firstStatus, holdsPrice, jobProfit, lineCostFor, lineSellingPrice, marginText, monthLabel, outstandingByPerson,
  outstandingOf, priceLockRefusal, profitOf, purchaseCost, purchaseStatusLabel, raiseCheck, reconRow, reportPeriod, retireCheck, sumProfits,
  excessPaymentMethod, givenMethodOf, requestProfit, requestProfitLabel,
} from '../lib/purchase-requests/rules';
import { WORKSHOP_ACTION_LABEL, workshopActionLabel, workshopActionTitle } from '../lib/activity-labels';
import { activityHidden, activityTopic } from '../lib/activity-visibility';
import { humanizeAction } from '../lib/humanize-action';
import { invoiceLinesFrom, jobEstimatePdfProps, letterhead } from '../lib/pdf/document-props';
import { APPROVAL_PERMISSIONS, MD_ONLY_KEYS, PERMISSIONS, PURCHASE_REQUEST_KEYS, ROLE_GRANTS, decide, withheldFor, type PermissionKey } from '../lib/authz/catalogue';

const ROOT = join(__dirname, '..', '..');
const REPO = join(ROOT, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const readRepo = (rel: string) => readFileSync(join(REPO, rel), 'utf8');

function body(src: string, fn: string): string {
  const at = src.search(new RegExp(`(export )?async function ${fn}\\(`));
  assert.ok(at >= 0, `${fn} not found`);
  const next = src.indexOf('\nexport ', at + 10);
  return next === -1 ? src.slice(at) : src.slice(at, next);
}

/** Every .ts/.tsx file under a folder (relative to the repo). */
function filesUnder(rel: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (/\.(ts|tsx)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(relative(REPO, p));
    }
  };
  walk(join(REPO, rel));
  return out;
}

/** The text a person can read in a source file: string literals and JSX text, comments left out. */
function visibleText(src: string): string[] {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  return [...code.matchAll(/'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"|`(?:[^`\\]|\\.)*`|>[^<>{}=]+</g)].map((m) => m[0]);
}
const FORBIDDEN_WORDS = /\b(Store|External|Internal)\b|Outside job|Purchase Request|PURCHASE REQUEST|[Cc]ost price|\b[Pp]rofit\b|\bEPR\b|[Pp]urchase [Ss]lip/;
/** The code that reads a cost price, a Purchase Request's money or the cash movements. */
const COST_IDENTIFIERS = /costAmount|estimateLineCost|purchaseCashMovement|externalProcurementRequest|actualCost|changeReturned|disbursedAmount|finance\.profit|expectedProfit/;

const actions = read('lib/actions/purchase-requests.ts');
const server = read('lib/purchase-requests/server.ts');
const workshop = read('lib/actions/workshop.ts');

// ── 31. The type, and the hook for Inventory ───────────────────────────

test('a Purchase Request is a Part (bought outside) or an Outside job; an outside-job line starts as Outside job', () => {
  assert.deepEqual(PURCHASE_TYPE_LABEL, { PART: 'Part (bought outside)', OUTSIDE_JOB: 'Outside job' });
  assert.equal(defaultPurchaseType('EXTERNAL_JOB'), 'OUTSIDE_JOB');
  assert.equal(defaultPurchaseType('EXTERNAL_PART'), 'PART');
  assert.equal(defaultPurchaseType('LABOUR'), 'PART');
});

test('a part bought outside feeds stock only once Inventory is switched on; Inventory stays off in this edition', () => {
  assert.equal(feedsStock({ purchaseType: 'PART', inventoryOn: true }), true);
  assert.equal(feedsStock({ purchaseType: 'OUTSIDE_JOB', inventoryOn: true }), false, 'an outside job is never stock');
  assert.equal(feedsStock({ purchaseType: 'PART', inventoryOn: false }), false);
  const modules = read('lib/modules.ts');
  assert.match(modules, /externalProcurement: true/);
  assert.match(modules, /key: 'inventory'[^\n]*status: 'DISABLED'/);
  // The goods-received fields are there for that day (additive, unused while Inventory is off).
  const schema = readRepo('packages/database/prisma/schema.prisma');
  for (const f of ['purchaseType', 'goodsReceivedAt', 'goodsReceiptId', 'sellingPrice', 'collectedById', 'actualCost', 'changeReturned', 'receiptPhotoId', 'excessStatus']) {
    assert.match(schema, new RegExp(`\\n\\s+${f}\\s+\\S+\\?`), `${f} is a new optional field`);
  }
  assert.match(schema, /purchaseFinanceReview\s+Boolean\s+@default\(false\)/, 'the Finance step is a setting, off');
});

// ── 32. Raising, the locked selling price, the one approval ────────────

test('the locked selling price: once a request is raised the line keeps its quantity, price and kind until it is rejected', () => {
  const locked = new Set(['l1']);
  const before = { id: 'l1', quantity: 1, unitPrice: 50_000, type: 'EXTERNAL_PART' };
  assert.equal(priceLockRefusal([{ before, after: { quantity: 1, unitPrice: 50_000, type: 'EXTERNAL_PART' } }], [], locked), null, 'unchanged (or a new description) is fine');
  assert.equal(priceLockRefusal([{ before, after: { quantity: 1, unitPrice: 45_000, type: 'EXTERNAL_PART' } }], [], locked), PRICE_LOCKED);
  assert.equal(priceLockRefusal([{ before, after: { quantity: 2, unitPrice: 50_000, type: 'EXTERNAL_PART' } }], [], locked), PRICE_LOCKED);
  assert.equal(priceLockRefusal([{ before, after: { quantity: 1, unitPrice: 50_000, type: 'LABOUR' } }], [], locked), PRICE_LOCKED);
  assert.equal(priceLockRefusal([], [{ id: 'l1' }], locked), PRICE_LOCKED, 'nor removed');
  assert.equal(priceLockRefusal([{ before: { ...before, id: 'l2' }, after: { quantity: 3, unitPrice: 1, type: 'LABOUR' } }], [{ id: 'l3' }], locked), null, 'other lines are free');
  assert.equal(holdsPrice('PENDING_MANAGER_APPROVAL'), true);
  assert.equal(holdsPrice('DISBURSED'), true);
  assert.equal(holdsPrice('REJECTED'), false, 'a rejected request lets the price go');
  // Every way of changing a line on the server checks the lock.
  assert.match(body(workshop, 'saveEstimate'), /priceLockRefusal\([^\n]*await lockedLineIds\(/);
  for (const fn of ['updateEstimateLineItem', 'deleteEstimateLineItem', 'setEstimateLineDiscount']) assert.match(body(workshop, fn), /lockedLineIds\(|PRICE_LOCKED/, `${fn} checks the lock`);
  // The price is copied onto the request when it is raised.
  assert.match(body(actions, 'raisePurchaseRequest'), /sellingPrice/);
});

test('the expected profit shows at once: the selling price less the cash asked for', () => {
  assert.deepEqual(expectedProfit({ sellingPrice: 60_000, amount: 45_000 }), { profit: 15_000, margin: 0.25 });
  assert.equal(marginText(expectedProfit({ sellingPrice: 60_000, amount: 45_000 }).margin), '25.0%');
  assert.equal(lineSellingPrice({ amount: '60000.00', discountAmount: '5000' }), 55_000, 'after the line’s own discount');
  assert.equal(cleanAmount('₦45,000.50'), 45_000.5);
  for (const bad of ['', '0', '-1', 'abc', null]) assert.equal(cleanAmount(bad), null, String(bad));
});

test('profit per request: expected while open, actual once retired, none when turned down', () => {
  const base = { sellingPrice: 60_000, amount: 45_000, cashGiven: null, actualCost: null, retiredAt: null, excessStatus: null };
  assert.deepEqual(requestProfit({ ...base, status: 'PENDING_MANAGER_APPROVAL' }), { kind: 'expected', profit: 15_000, margin: 0.25 });
  assert.deepEqual(requestProfit({ ...base, status: 'DISBURSED', cashGiven: 45_000 }), { kind: 'expected', profit: 15_000, margin: 0.25 }, 'cash given, not retired: still expected');
  const retired = requestProfit({ ...base, status: 'DISBURSED', cashGiven: 45_000, actualCost: 42_000, retiredAt: new Date() });
  assert.deepEqual(retired, { kind: 'actual', profit: 18_000, margin: 0.3 }, 'the selling price less what it actually cost');
  assert.equal(requestProfitLabel(retired!), 'Profit');
  assert.equal(requestProfitLabel(requestProfit({ ...base, status: 'APPROVED' })!), 'Expected profit');
  // Over the cash: approved, the line costs what was spent; declined, only the cash given.
  const over = { ...base, sellingPrice: 40_000, status: 'DISBURSED', cashGiven: 30_000, actualCost: 32_000, retiredAt: new Date() };
  assert.equal(requestProfit({ ...over, excessStatus: 'APPROVED' })!.profit, 8_000);
  assert.equal(requestProfit({ ...over, excessStatus: 'DECLINED' })!.profit, 10_000);
  assert.equal(requestProfit({ ...base, status: 'REJECTED' }), null, 'nothing for a request turned down');
  assert.equal(requestProfit({ ...base, status: 'REJECTED', cashGiven: 45_000, actualCost: 42_000, retiredAt: new Date() }), null);
  assert.equal(requestProfit({ ...base, sellingPrice: null, status: 'APPROVED' }), null);
});

test('only the MD sees profit: expected and actual profit and margin are worked out on the server for finance.profit.view alone', () => {
  // Front Desk keeps the locked selling price and the cash (workshop.cost.view), never the profit.
  assert.doesNotMatch(PERMISSIONS['workshop.cost.view'].label, /expected profit on a Purchase Request/);
  assert.match(PERMISSIONS['finance.profit.view'].label, /profit on a Purchase Request/);
  const job = body(actions, 'getJobPurchases');
  assert.match(job, /allows\('finance\.profit\.view', r\)/);
  assert.match(job, /profit: reconcile \? requestProfit\(q\) : null/);
  const one = body(actions, 'getPurchaseRequest');
  assert.match(one, /expected: reconcile && r\.sellingPrice !== null \? expectedProfit\(/);
  assert.match(one, /profit: reconcile \? requestProfit\(r\) : null/);
  assert.doesNotMatch(one, /seeCost && r\.sellingPrice !== null \? expectedProfit/, 'no longer shown to whoever sees cost prices');
  const list = body(actions, 'listPurchaseRequests');
  assert.match(list, /allows\('finance\.profit\.view'\)/);
  assert.match(list, /profit: seeProfit \? requestProfit\(r\) : null/);
  // The screens show only what the server sent: no profit worked out in the page or the browser for anyone else.
  for (const f of ['app/(app)/workshop/purchase-requests/page.tsx', 'app/(app)/workshop/job-cards/[id]/purchases/page.tsx', 'app/(app)/workshop/purchase-requests/[id]/page.tsx']) {
    assert.doesNotMatch(read(f), /expectedProfit\(/, `${f} works out no profit itself`);
  }
  const raise = read('components/purchase-requests/RaiseForm.tsx');
  assert.match(raise, /const p = showProfit && value !== null/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/purchases/page.tsx'), /showProfit=\{may\.reconcile\}/);
  assert.match(read('components/purchase-requests/ui.tsx'), /\{q\.profit \? <p className="text-xs" data-testid="purchase-row-profit">\{requestProfitLabel\(q\.profit\)\}/);
});

test('row 19: before the customer’s go-ahead the MD or the Front Desk raises one, a warning recorded with the reason if given', () => {
  assert.deepEqual(raiseCheck({ wentAhead: true, mayOverride: false, priced: true }), { ok: true, override: false });
  const other = raiseCheck({ wentAhead: false, mayOverride: false, priced: true });
  assert.equal(other.ok, false, 'a role without the right (Accounts, a technician) cannot raise one before the go-ahead');
  assert.match((other as { reason: string }).reason, /Only the MD or the Front Desk/);
  assert.deepEqual(raiseCheck({ wentAhead: false, mayOverride: true, priced: true }), { ok: true, override: true }, 'no reason needed: warn, do not block');
  assert.equal(raiseCheck({ wentAhead: true, mayOverride: true, priced: false }).ok, false, 'an unpriced line cannot be bought against');
  // The Front Desk holds the right by default; it is no longer the MD's alone. The MD still approves the cash.
  assert.ok(!MD_ONLY_KEYS.includes('procurement.epr.override'));
  assert.ok(ROLE_GRANTS['front-desk-admin']?.['procurement.epr.override'], 'the Front Desk raises before the go-ahead');
  assert.ok(MD_ONLY_KEYS.includes('procurement.epr.approve'));
  // On the server: the right is checked, a continued job counts as gone ahead (never as approved), and the skip is kept.
  const raise = body(actions, 'raisePurchaseRequest');
  assert.match(raise, /authorizeOnJobCard\('procurement\.epr\.request'/);
  assert.match(raise, /refuse\('procurement\.epr\.override'/);
  assert.match(raise, /const approved = job\.directInvoice \|\| goneAhead\(line\.estimate\);/);
  assert.match(raise, /overrideReason: overrideReason \|\| null, overrideById: user\.id, overrideAt: now/);
  assert.match(raise, /if \(check\.override\) await recordSkip\(tx, \{ kind: 'purchase-before-go-ahead'/);
  assert.doesNotMatch(raise, /customerApprovedAt: now|customerApprovedVia: '/, 'raising never records an approval');
  assert.match(read('lib/purchase-requests/server.ts'), /export const goneAhead = \(e: [^)]*\): boolean => wentAhead\(e\) && e\?\.status === 'MANAGER_APPROVED';/);
});

test('MD-only approval: one approval, by the MD; Front Desk and the technician never hold it', () => {
  assert.equal(firstStatus({ financeReview: false, raisedByApprover: false }), 'PENDING_MANAGER_APPROVAL');
  assert.equal(firstStatus({ financeReview: false, raisedByApprover: true }), 'APPROVED', 'the MD’s own request is the MD’s approval');
  assert.equal(firstStatus({ financeReview: true, raisedByApprover: true }), 'PENDING_FINANCE_REVIEW', 'the Finance step only when switched on');
  assert.match(approveRefusal({ mayApprove: false, status: 'PENDING_MANAGER_APPROVAL' }) ?? '', /Only the MD/);
  assert.equal(approveRefusal({ mayApprove: true, status: 'PENDING_MANAGER_APPROVAL' }), null);
  assert.notEqual(approveRefusal({ mayApprove: true, status: 'APPROVED' }), null, 'not twice');
  for (const k of ['procurement.epr.approve', 'procurement.epr.excess_approve', 'finance.profit.view'] as PermissionKey[]) {
    assert.ok(MD_ONLY_KEYS.includes(k), `${k} is the MD's`);
    assert.match(PERMISSIONS[k].label, /\(the MD; another role only if switched on here\)$/, `${k} says so`);
    assert.ok(ROLE_GRANTS.owner![k], `the MD holds ${k}`);
    assert.ok(withheldFor(['front-desk-admin'], {})!.includes(k), `Front Desk never gets ${k}`);
    assert.equal(ROLE_GRANTS.technician![k], undefined, `a technician never gets ${k}`);
    // One approval, by the MD: out of the box no other role holds it (the Workshop Manager included);
    // an organisation can add it to another role on the Roles page.
    const holders = Object.keys(ROLE_GRANTS).filter((slug) => decide({ userId: 'x', isSuperAdmin: false, roleSlugs: [slug], branchId: 'b', departmentId: null, withheld: withheldFor([slug], {}) }, k, { branchId: 'b' }).allowed);
    assert.deepEqual(holders, ['owner'], `only the MD holds ${k}`);
  }
  assert.ok(APPROVAL_PERMISSIONS.includes('procurement.epr.override') && APPROVAL_PERMISSIONS.includes('procurement.epr.excess_approve'));
  // Front Desk raises, gives the cash and retires.
  for (const k of ['procurement.epr.request', 'procurement.epr.disburse', 'workshop.cost.view'] as PermissionKey[]) {
    assert.ok(ROLE_GRANTS['front-desk-admin']![k] && !withheldFor(['front-desk-admin'], {})!.includes(k), `Front Desk holds ${k}`);
  }
  // Checked on the server, not only by hiding the button.
  assert.match(body(actions, 'approvePurchaseRequest'), /authorize\('procurement\.epr\.approve'/);
  assert.match(body(actions, 'rejectPurchaseRequest'), /authorize\('procurement\.epr\.approve'/);
  assert.match(body(actions, 'reviewPurchaseRequest'), /purchaseFinanceReview|financeReview/);
  // The older steps (a technician's request page, Finance, the Manager, Finance paying out) are closed.
  const sourcing = read('lib/actions/sourcing.ts');
  for (const fn of ['requestExternalProcurementBatch', 'sendExternalProcurementToManager', 'approveExternalProcurementRequest', 'disburseExternalProcurementRequest', 'rejectExternalProcurementRequest']) {
    assert.match(body(sourcing, fn), /await purchaseStepsMoved\(/, `${fn} is closed`);
  }
});

// ── 33. The cash given and the Purchase Slip ───────────────────────────

test('the job waits for parts: raising a request moves an in-progress job to Awaiting parts, the EJO 100 way, until each request is retired or turned down', () => {
  // The rule lives in @ejo/database, so the staff portal and the customer website apply the same one.
  const rule = readRepo('packages/database/src/job-parts.ts');
  // Only a job in progress (or already waiting) moves; a job that has moved on is left alone.
  assert.match(rule, /status !== 'IN_PROGRESS' && status !== 'AWAITING_PARTS'\) return null;/);
  assert.match(rule, /job\.status !== 'IN_PROGRESS' && job\.status !== 'AWAITING_PARTS'\)\) return null;/);
  // A Purchase Request is open until turned down or retired (cash given is not yet the part bought).
  assert.match(rule, /status: 'DISBURSED', purchaseType: \{ not: null \}, actualCost: null/);
  assert.match(rule, /status: \{ notIn: \['DISBURSED', 'REJECTED'\] \}/);
  assert.match(rule, /updateMany\(\{ where: \{ id: jobCardId, status: job\.status \}/, 'compare-and-set: a status changed meanwhile wins');
  assert.match(read('lib/job-parts-status.ts'), /settleJobPartsStatus\(prisma, jobCardId\)/);
  // The Store parts requests and the older steps use the same rule.
  assert.match(read('lib/actions/sourcing.ts'), /await syncJobPartsStatus\(jobCardId\)/);
  // Every point that can change it: raised, approved, turned down, cash given, retired, the extra decided…
  for (const fn of ['raisePurchaseRequest', 'approvePurchaseRequest', 'rejectPurchaseRequest', 'givePurchaseCash', 'retirePurchase', 'decidePurchaseExcess']) assert.match(body(actions, fn), /await partsStatus\(/, `${fn} updates the job`);
  // …the customer approving (by phone or WhatsApp, by paying at the counter, by link or in the Client Portal,
  // "approve and pay" included: it is the same answer), and the job moving to In progress.
  assert.match(body(read('lib/actions/customer-approval.ts'), 'recordCustomerApprovalByPhone'), /if \(workStarted\) await syncJobPartsStatusQuietly\(jobCardId/);
  assert.match(body(workshop, 'recordPayment'), /if \(shouldAutoApprove\) await syncJobPartsStatusQuietly\(jobCardId/);
  // …and continuing without the customer (Stage 5: they agreed by phone, or the MD's instruction).
  assert.match(body(read('lib/actions/continue-without-approval.ts'), 'continueWithoutCustomer'), /if \(out\.workStarted\) await syncJobPartsStatusQuietly\(jobCardId/);
  const web = readRepo('apps/website/lib/estimate-approval-core.ts');
  assert.match(web, /workStarted \? await settleJobPartsStatus\(tx, jobCardId\) : null/);
  assert.match(web, /action: 'job_card\.status_updated'/, 'the move is in the job’s history');
  assert.match(body(read('lib/actions/job-flow.ts'), 'startWork'), /await syncJobPartsStatusQuietly\(job\.id/);
  assert.match(read('lib/actions/workshop-form-handlers.ts'), /if \(status === 'IN_PROGRESS'\) await syncJobPartsStatusQuietly\(id/);
  // The quality check is not one of them: a job may go to QC from Awaiting parts, and is never pulled back.
  assert.doesNotMatch(read('lib/actions/quality-check.ts'), /syncJobPartsStatus/);
});

test('giving the cash records how and who collected it (a member of staff); the slip shows the job, item, amount, collector, approver and signatures', () => {
  const give = body(actions, 'givePurchaseCash');
  assert.match(give, /authorize\('procurement\.epr\.disburse'/);
  assert.match(give, /accountType: 'EMPLOYEE'/, 'the collector is a member of staff');
  assert.match(give, /collectedById[\s\S]*collectedByName/);
  assert.match(give, /kind: 'CASH_GIVEN'/);
  const slip = read('app/print/purchase-requests/[id]/page.tsx');
  for (const id of ['slip-job', 'slip-item', 'slip-amount', 'slip-collector', 'slip-approver']) assert.match(slip, new RegExp(`testId="${id}"`));
  assert.equal((slip.match(/<Signature /g) ?? []).length, 3, 'three signature lines');
  assert.match(slip, /r\.status !== 'DISBURSED'/, 'printed once the cash is given');
});

// ── 34. Retiring, the excess, the outstanding cash ─────────────────────

test('an excess cost needs the MD: retiring above the cash given waits for the MD, and only the MD decides', () => {
  assert.deepEqual(retireCheck({ cashGiven: 50_000, actualCost: 46_500, changeReturned: 3_500 }), { ok: true, excess: 0, leftOver: 3_500, shortChange: 0, needsMd: false });
  assert.deepEqual(retireCheck({ cashGiven: 50_000, actualCost: 46_500, changeReturned: 2_000 }), { ok: true, excess: 0, leftOver: 3_500, shortChange: 1_500, needsMd: false });
  const over = retireCheck({ cashGiven: 30_000, actualCost: 32_000, changeReturned: null });
  assert.deepEqual(over, { ok: true, excess: 2_000, leftOver: 0, shortChange: 0, needsMd: true });
  assert.equal(retireCheck({ cashGiven: 30_000, actualCost: 32_000, changeReturned: 100 }).ok, false, 'no change when it cost more');
  assert.equal(retireCheck({ cashGiven: 50_000, actualCost: 40_000, changeReturned: 10_000.01 }).ok, false, 'never more change than was left');
  assert.equal(retireCheck({ cashGiven: 50_000, actualCost: null, changeReturned: 0 }).ok, false);
  assert.match(excessRefusal({ mayDecide: false, excessStatus: 'PENDING' }) ?? '', /Only the MD/);
  assert.equal(excessRefusal({ mayDecide: true, excessStatus: 'PENDING' }), null);
  assert.notEqual(excessRefusal({ mayDecide: true, excessStatus: 'APPROVED' }), null);
  // Declined: the line carries only the cash given.
  assert.equal(purchaseCost({ cashGiven: 30_000, actualCost: 32_000, excessStatus: 'DECLINED' }), 30_000);
  assert.equal(purchaseCost({ cashGiven: 30_000, actualCost: 32_000, excessStatus: 'APPROVED' }), 32_000);
  assert.equal(changeTopUpRefusal({ amount: 600, outstanding: 500 }), 'That is more than the cash still out on this purchase.');
  assert.equal(cleanMoney('0'), 0);
  // On the server.
  assert.match(body(actions, 'retirePurchase'), /excessStatus: [^\n]*'PENDING'/);
  assert.match(body(actions, 'decidePurchaseExcess'), /authorize\('procurement\.epr\.excess_approve'/);
  // The extra is paid the way the MD says (cash or transfer), the way the cash was given unless chosen otherwise:
  // only cash counts in the "Cash only" daily figures.
  assert.equal(givenMethodOf({ method: 'Transfer', movements: [] }), 'TRANSFER');
  assert.equal(givenMethodOf({ method: 'Cash', movements: [{ kind: 'CASH_GIVEN', method: 'TRANSFER' }] }), 'TRANSFER', 'the movement is the record');
  assert.equal(givenMethodOf({ method: null }), 'CASH');
  assert.equal(excessPaymentMethod('', 'TRANSFER'), 'TRANSFER');
  assert.equal(excessPaymentMethod('cash', 'TRANSFER'), 'CASH');
  assert.equal(excessPaymentMethod('CHEQUE', 'CASH'), 'CASH', 'only the two choices used when the cash is given');
  const decide = body(actions, 'decidePurchaseExcess');
  assert.match(decide, /const method = excessPaymentMethod\(methodRaw, givenMethodOf\(r\)\)/);
  assert.match(decide, /kind: 'EXTRA_PAID', [^\n]*method, /);
  assert.doesNotMatch(decide, /kind: 'EXTRA_PAID', [^\n]*method: 'CASH'/, 'no longer always cash');
  assert.match(read('lib/actions/purchase-requests-form-handlers.ts'), /decidePurchaseExcess\(id, decision, str\(f, 'note'\), str\(f, 'method'\)\)/);
  assert.match(read('app/(app)/workshop/purchase-requests/[id]/page.tsx'), /name="method" value=\{v\} defaultChecked=\{v === givenMethodOf\(r\)\}/);
  // The receipt photo reuses the photo storage, hidden from every photo list and from the customer.
  assert.match(body(actions, 'retirePurchase'), /putPhoto\(|photoStorage\(/);
  assert.match(read('lib/actions/job-card-photos.ts'), /stage: \{ not: 'PURCHASE' \}/);
});

test('outstanding cash per collector: cash not retired, and change not yet back, largest first', () => {
  assert.equal(outstandingOf({ cashGiven: 50_000, retired: false }), 50_000, 'not retired: all of it');
  assert.equal(outstandingOf({ cashGiven: 50_000, retired: true, actualCost: 46_500, changeReturned: 3_500 }), 0);
  assert.equal(outstandingOf({ cashGiven: 50_000, retired: true, actualCost: 46_500, changeReturned: 2_000 }), 1_500, 'change still to come back');
  assert.equal(outstandingOf({ cashGiven: 30_000, retired: true, actualCost: 32_000, changeReturned: 0 }), 0, 'an excess is owed to them, not by them');
  assert.equal(outstandingOf({ cashGiven: null, retired: false }), 0);
  const t1 = new Date('2026-11-02T09:00:00Z'), t2 = new Date('2026-11-01T09:00:00Z');
  const rows = outstandingByPerson([
    { personId: 'a', personName: 'Driver', cashGiven: 20_000, retired: false, givenAt: t1 },
    { personId: 'a', personName: 'Driver', cashGiven: 50_000, retired: true, actualCost: 46_500, changeReturned: 2_000, givenAt: t2 },
    { personId: 'b', personName: 'Runner', cashGiven: 40_000, retired: false, givenAt: t1 },
    { personId: 'c', personName: 'Settled', cashGiven: 10_000, retired: true, actualCost: 10_000, changeReturned: 0 },
  ]);
  assert.deepEqual(rows.map((r) => [r.personName, r.amount, r.requests]), [['Runner', 40_000, 1], ['Driver', 21_500, 2]]);
  assert.equal(rows[1]!.oldest?.toISOString(), t2.toISOString());
  assert.match(purchaseStatusLabel({ status: 'DISBURSED', retiredAt: new Date(), outstanding: 1500 }), /change still to come back/);
});

// ── 35–37. Cost prices, the reconciliation, the reports ────────────────

test('profit and margin arithmetic: to the kobo, by group, after the discount and credit notes', () => {
  assert.deepEqual(profitOf(100, 75), { profit: 25, margin: 0.25 });
  assert.deepEqual(profitOf(0, 10), { profit: -10, margin: null });
  assert.equal(profitOf(0.3, 0.1).profit, 0.2, 'no floating-point pennies');
  assert.equal(marginText(null), '—');
  assert.equal(marginText(-0.125), '-12.5%');
  // A line's cost: typed or from the purchase; else the cash given (provisional); else none.
  assert.deepEqual(lineCostFor({ costAmount: 45_000, costSource: 'PURCHASE' }), { cost: 45_000, source: 'PURCHASE' });
  assert.deepEqual(lineCostFor({ costAmount: 1_000 }), { cost: 1_000, source: 'ENTERED' });
  assert.deepEqual(lineCostFor({ costAmount: null, openCashGiven: 30_000 }), { cost: 30_000, source: 'CASH_GIVEN' });
  assert.deepEqual(lineCostFor({}), { cost: 0, source: 'NONE' });
  const p = jobProfit([
    { type: 'EXTERNAL_PART', charged: 60_000, cost: 46_500, costSource: 'PURCHASE' },
    { type: 'EXTERNAL_JOB', charged: 40_000, cost: 30_000, costSource: 'CASH_GIVEN' },
    { type: 'LABOUR', charged: 20_000, cost: 0, costSource: 'NONE' },
    { type: 'SUNDRY', charged: 2_000, cost: 500, costSource: 'ENTERED' },
  ], 2_000);
  assert.deepEqual(p.groups.services, { charged: 100_000, cost: 76_500, profit: 23_500, margin: 0.235 });
  assert.deepEqual(p.groups.labour, { charged: 20_000, cost: 0, profit: 20_000, margin: 1 });
  assert.equal(p.charged, 120_000, '122,000 less the 2,000 discount');
  assert.equal(p.cost, 77_000);
  assert.equal(p.profit, 43_000);
  assert.equal(marginText(p.margin), '35.8%');
  assert.equal(p.missingCost, 1, 'labour with no cost price');
  assert.equal(p.provisional, 1, 'a purchase not yet retired');
  const two = sumProfits([p, p]);
  assert.equal(two.profit, 86_000);
  assert.equal(two.charged, 240_000);
  assert.equal(two.groups.sundry.cost, 1_000);
  const row = reconRow({ lineId: 'l', description: 'Alternator', type: 'EXTERNAL_PART', customerPrice: 60_000, cashGiven: 50_000, actualCost: 46_500, changeReturned: 3_500, cost: 46_500, costSource: 'PURCHASE' });
  assert.deepEqual([row.profit, marginText(row.margin)], [13_500, '22.5%']);
});

test('the daily cash summary: in from customers, out on purchases, change back, a balance per Lagos day', () => {
  const { days, total } = dailyCash([
    { day: '2026-11-02', kind: 'FROM_CUSTOMER', amount: 100_000 },
    { day: '2026-11-02', kind: 'CASH_GIVEN', amount: 50_000 },
    { day: '2026-11-02', kind: 'CHANGE_RETURNED', amount: 3_500 },
    { day: '2026-11-03', kind: 'EXTRA_PAID', amount: 2_000 },
    { day: '2026-11-03', kind: 'REFUND', amount: 1_000 },
  ]);
  assert.deepEqual(days.map((d) => [d.day, d.balance]), [['2026-11-03', -3_000], ['2026-11-02', 53_500]], 'newest first');
  assert.equal(total.balance, 50_500);
  // Lagos days (UTC+1): 23:30 UTC on the 1st is the 2nd in Lagos.
  const per = reportPeriod({ from: '2026-11-02', to: '2026-11-02' });
  assert.equal(per.gte.toISOString(), '2026-11-01T23:00:00.000Z');
  assert.equal(per.lt.toISOString(), '2026-11-02T23:00:00.000Z');
  assert.equal(reportPeriod({}, new Date('2026-11-30T23:30:00Z')).from, '2026-12-01', 'this month so far, in Lagos');
  assert.equal(monthLabel('2026-11'), 'November 2026');
});

test('the reconciliation and the reports are the MD’s, checked on the server; Excel and PDF too', () => {
  assert.match(body(actions, 'getJobReconciliation'), /authorizeOnJobCard\('finance\.profit\.view'/);
  // Phase 1: the page guard returns the refusal in place (layoutGuardRoute and the page table), never a redirect while streaming.
  assert.match(read('app/(app)/workshop/job-cards/[id]/reconciliation/page.tsx'), /const refused = await layoutGuardRoute\('\/workshop\/job-cards\/\[id\]\/reconciliation'\);\s*if \(refused\) return refused;/);
  assert.match(read('app/(app)/workshop/profit/page.tsx'), /const refused = await layoutGuardRoute\('\/workshop\/profit'\);\s*if \(refused\) return refused;/);
  const areas = read('lib/authz/page-areas.ts');
  assert.ok(areas.includes("{ url: '/workshop/profit', needs: ['finance.profit.view'] }"));
  assert.ok(areas.includes("{ url: '/workshop/job-cards/[id]/reconciliation', needs: ['finance.profit.view'] }"));
  assert.match(read('app/api/reports/profit/route.ts'), /decide\(p, 'finance\.profit\.view'\)\.allowed/);
  const kinds = read('lib/exports/kinds.ts');
  for (const k of ['profit', 'daily-cash', 'cash-outstanding']) assert.match(kinds, new RegExp(`key: '${k}'[\\s\\S]{0,400}view: \\['finance\\.profit\\.view'\\]`), `the ${k} export is the MD's`);
  // A cost price is set by staff who may see it; a purchased line is filled from the purchase, not typed over.
  assert.match(body(actions, 'setLineCost'), /authorizeOnJobCard\('workshop\.cost\.view'/);
  assert.match(body(actions, 'setLineCost'), /PURCHASE/);
});

test('a technician sees only their own jobs: no Purchase Request, cost or profit rights, and every list goes through jobReach()', () => {
  const tech = ROLE_GRANTS.technician!;
  for (const k of [...PURCHASE_REQUEST_KEYS, 'procurement.epr.override', 'procurement.epr.excess_approve', 'workshop.cost.view', 'finance.profit.view'] as PermissionKey[]) {
    assert.equal(tech[k], undefined, `a technician does not hold ${k}`);
  }
  assert.match(body(actions, 'listPurchaseRequests'), /jobReach\(\)/);
  assert.match(body(actions, 'getJobPurchases'), /seeJobCard\(/);
  assert.match(body(actions, 'getJobPurchases'), /if \(!raise && !approve && !give && !seeCost\) throw/);
  // The to-do items, the dashboard tile, my numbers and search: on the jobs this person can open.
  assert.match(read('lib/actions/workflow-actions.ts'), /externalProcurementRequest\.findMany\(\{ where: \{[^\n]*jobCard: reachJobs/);
  assert.match(read('lib/actions/dashboard.ts'), /externalProcurementRequest\.count\(\{ where: \{ jobCard: work/);
  assert.match(read('lib/actions/my-work.ts'), /externalProcurementRequest\.count\(\{ where: \{ jobCard: work/);
  assert.match(read('lib/actions/search.ts'), /any\(PURCHASE_REQUEST_KEYS\) \? assignedJobReach\(/);
  assert.match(server, /jobReach|JobReach/);
  // Every screen is guarded.
  for (const [file, url] of [['app/(app)/workshop/purchase-requests/page.tsx', '/workshop/purchase-requests'], ['app/(app)/workshop/purchase-requests/[id]/page.tsx', '/workshop/purchase-requests/[id]'], ['app/(app)/workshop/job-cards/[id]/purchases/page.tsx', '/workshop/job-cards/[id]/purchases']] as const) {
    assert.ok(read(file).includes(`const refused = await layoutGuardRoute('${url}');`), file);
  }
  const areas = read('lib/authz/page-areas.ts');
  assert.ok(areas.includes("{ url: '/workshop/purchase-requests', needs: PURCHASE_REQUEST_KEYS }"));
  assert.ok(areas.includes("{ url: '/workshop/purchase-requests/[id]', needs: PURCHASE_REQUEST_KEYS }"));
  assert.ok(areas.includes("{ url: '/workshop/job-cards/[id]/purchases', needs: ['procurement.epr.request', 'procurement.epr.disburse', 'procurement.epr.approve', 'workshop.cost.view'] }"));
  // The receipt photo is not served to someone who does not work Purchase Requests.
  assert.match(read('app/api/job-cards/[id]/photos/[photoId]/route.ts'), /PURCHASE_REQUEST_KEYS/);
});

// ── The customer never sees cost, profit or a Purchase Request ─────────

test('cost never shown to customers: the PDFs drop it, and only the Purchase Request code reads cost prices', () => {
  const head = letterhead({ name: 'Demo Motors', legalName: null, hqAddress: null, poBox: null, rcNumber: null, hotlines: [], website: null, email: null } as never, { name: 'Ikeja', address: null, hotlines: [], email: null } as never, 'https://portal.example/');
  // Lines as the database would hand them over, with a cost price and a request attached.
  const leaky = { cost: { costAmount: 46_543.21, source: 'PURCHASE' }, costAmount: 46_543.21, purchaseType: 'OUTSIDE_JOB', expectedProfit: 13_456.79, externalProcurementRequests: [{ referenceNumber: 'EPR-2026-000001' }] };
  const lines = [
    { type: 'EXTERNAL_JOB', description: 'Machining', quantity: 1, amount: 60_000, unitOfMeasure: null, ...leaky },
    { type: 'STORE_PART', description: 'Filter', quantity: 1, amount: 5_000, unitOfMeasure: null, ...leaky },
    { type: 'INTERNAL_JOB', description: 'Wash', quantity: 1, amount: 1_000, unitOfMeasure: null, ...leaky },
  ];
  const estimate = JSON.stringify(jobEstimatePdfProps({ letterhead: head, bank: { bankName: 'B', accountName: 'A', accountNumber: '1' }, jobNumber: 'JC-2026-000001', customer: { fullName: 'Ada Obi', address: null }, vehicle: { make: 'Isuzu', model: 'NQR', year: 2024, plateNumber: 'ABC', chassisNumber: null }, lineItems: lines as never }));
  const invoice = JSON.stringify(invoiceLinesFrom(lines.map((l) => ({ ...l, unitPrice: l.amount })) as never));
  for (const [name, doc] of [['estimate', estimate], ['invoice lines', invoice]] as const) {
    assert.ok(!/46[,]?543|13[,]?456|cost|profit|EPR-|purchaseType|OUTSIDE_JOB/i.test(doc), `the ${name} carries no cost, profit or request`);
  }
  assert.ok(!FORBIDDEN_WORDS.test(estimate), 'the estimate shows only Parts & Services, Labour and Sundry');
  // The cost price table, the cash movements and the requests' money are read in three files only, all staff-side.
  const readers = [...filesUnder('apps/portal/lib'), ...filesUnder('apps/portal/app'), ...filesUnder('apps/portal/components')]
    .filter((f) => /costAmount|estimateLineCost|purchaseCashMovement/.test(readRepo(f)))
    .map((f) => f.replace(/^apps\/portal\//, '')).sort();
  assert.deepEqual(readers, ['lib/actions/purchase-requests.ts', 'lib/purchase-requests/rules.ts', 'lib/purchase-requests/server.ts']);
  // The cost lives in its own table, so no customer query that loads estimate lines can carry it by accident.
  assert.match(readRepo('packages/database/prisma/schema.prisma'), /model EstimateLineCost \{[\s\S]*lineItemId\s+String\s+@unique/);
});

test('the customer’s views show no cost, profit or Purchase Request, nor the words Store, External, Internal or Outside job', () => {
  // The Client Portal (apps/website): never reads a cost, a request or a cash movement, and never shows those words.
  for (const f of [...filesUnder('apps/website/app'), ...filesUnder('apps/website/lib'), ...filesUnder('apps/website/components')]) {
    const src = readRepo(f);
    assert.ok(!COST_IDENTIFIERS.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')), `${f} reads no cost or Purchase Request`);
    for (const t of visibleText(src)) assert.ok(!FORBIDDEN_WORDS.test(t), `${f} shows ${t.slice(0, 80)}`);
  }
  // The receipt photos are never among the photos the customer is shown.
  assert.match(readRepo('apps/website/lib/customer-portal/check-in.ts'), /stage === 'WORK' \|\| stage === 'COLLECTION'/);
  // The customer's emails, WhatsApp messages, PDFs and printed copies.
  const customerDocs = [
    ...filesUnder('apps/portal/lib/email-templates').filter((f) => /\/customer-[^/]+\.ts$/.test(f)),
    'apps/portal/lib/whatsapp-messages.ts',
    'apps/portal/lib/pdf/estimate-pdf.tsx', 'apps/portal/lib/pdf/invoice-pdf.tsx', 'apps/portal/lib/pdf/receipt-pdf.tsx', 'apps/portal/lib/pdf/document-props.ts', 'apps/portal/lib/pdf/document-types.ts',
    ...filesUnder('apps/portal/app/print/invoices'), ...filesUnder('apps/portal/app/print/receipts'), ...filesUnder('apps/portal/app/print/refunds'),
  ];
  assert.ok(customerDocs.length > 30);
  for (const f of customerDocs) {
    const src = readRepo(f);
    assert.ok(!COST_IDENTIFIERS.test(src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')), `${f} reads no cost or Purchase Request`);
    for (const t of visibleText(src)) assert.ok(!FORBIDDEN_WORDS.test(t), `${f} shows ${t.slice(0, 80)}`);
  }
  // The printed job card: the Purchase Request references are on the staff copy only.
  const jc = read('app/print/job-cards/[id]/page.tsx');
  const refs = jc.indexOf("'PURCHASE REQUEST REF'");
  const staffOnly = jc.lastIndexOf('{isOrgCopy ? (', refs);
  assert.ok(staffOnly > 0 && staffOnly < refs, 'the references sit inside the staff copy');
  assert.ok(!jc.slice(staffOnly, refs).includes(') : null}\n      </div>'), 'and the staff-copy block has not closed before them');
  // The staff-only screens and documents say so and are never sent to the customer.
  assert.match(read('lib/pdf/money-report-pdf.tsx'), /Staff only/);
  assert.match(read('app/print/purchase-requests/[id]/page.tsx'), /staff only/i);
});

// ── The news bar and the job's history: plain words, and no money for those without it ──

test('the news bar and the activity list leave out cost, price, Purchase Request, profit, payment and credit entries for people without those rights', () => {
  const tech = { profit: false, purchase: false, cost: false, money: false };
  for (const a of ['estimate.line_cost_set', 'part.selling_price_set', 'goods_receipt.line_cost_updated']) assert.equal(activityTopic(a), 'cost', a);
  for (const a of ['purchase_request.excess_approved', 'purchase_request.raised', 'external_procurement.disbursed']) assert.equal(activityTopic(a), 'purchase', a);
  for (const a of ['report.money_downloaded']) assert.equal(activityTopic(a), 'profit', a);
  for (const a of ['payment.recorded', 'payment.approved', 'refund.recorded', 'credit_note.requested', 'credit.closed_over_limit', 'invoice.issued', 'receipt.issued', 'estimate.discount_set', 'job_card.release_payment_override']) assert.equal(activityTopic(a), 'money', a);
  for (const a of ['job_card.sent_to_qc', 'job_card.status_updated', 'estimate.submitted', 'assignment.accepted', 'goods_receipt.recorded', 'estimate.customer_approved']) {
    assert.equal(activityTopic(a), null, `${a} is ordinary work`);
    assert.equal(activityHidden(a, tech), false);
  }
  for (const a of ['estimate.line_cost_set', 'purchase_request.excess_approved', 'payment.recorded', 'credit_note.approved']) assert.equal(activityHidden(a, tech), true, `a technician is not told about ${a}`);
  assert.equal(activityHidden('purchase_request.excess_approved', { ...tech, purchase: true }), false);
  // Applied on the server to the feed (news bar and activity list) and the Job Card's own trail.
  const feed = body(read('lib/actions/notifications.ts'), 'getActivityFeed');
  assert.match(feed, /const may = await activityMayFor\(m\.isMaster\)/);
  assert.match(feed, /if \(activityHidden\(r\.action, may\)\) return \[\];/);
  const may = read('lib/activity-may.ts');
  for (const k of ['finance.profit.view', 'workshop.cost.view', 'workshop.payment.record', 'finance.receivables.view', 'analytics.business.view']) assert.ok(may.includes(`'${k}'`), k);
  assert.match(may, /PURCHASE_REQUEST_KEYS\.map/);
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /auditTrail\.filter\(\(entry\) => !activityHidden\(entry\.action, activityMay\)\)/);
  // A technician holds none of these.
  for (const k of ['finance.profit.view', 'workshop.cost.view', 'workshop.payment.record', 'finance.receivables.view', 'analytics.business.view', ...PURCHASE_REQUEST_KEYS] as PermissionKey[]) assert.equal(ROLE_GRANTS.technician![k], undefined, k);
});

test('history entries in plain workshop English: no codes, underscores or short forms', () => {
  assert.equal(workshopActionTitle('purchase_request.excess_approved', 'EPR-2026-000005'), 'Extra spend approved on EPR-2026-000005');
  assert.equal(workshopActionLabel('purchase_request.excess_approved'), 'Extra spend approved');
  assert.equal(workshopActionTitle('job_card.sent_to_qc', 'JC-2026-000010'), 'Job Card sent for quality check — JC-2026-000010');
  assert.equal(workshopActionTitle('purchase_request.raised', 'EPR-2026-000001'), 'Purchase Request EPR-2026-000001 raised');
  assert.equal(workshopActionLabel('purchase_request.raised'), 'Purchase Request raised');
  assert.equal(workshopActionLabel('estimate.line_cost_set'), 'Cost price entered');
  for (const [k, v] of Object.entries(WORKSHOP_ACTION_LABEL)) {
    const words = workshopActionLabel(k)!;
    assert.doesNotMatch(words, /[_{}]|\b(qc|md|hod|epr|prs|jc)\b/, `${k}: ${v}`);
    assert.match(words, /^[A-Z"]/, `${k} starts with a capital`);
  }
  // Anything without a label still reads as words.
  assert.equal(humanizeAction('job_card.sent_to_qc'), 'Job Card sent to quality check');
  assert.equal(humanizeAction('estimate.revision_md_approved'), 'Estimate revision MD approved');
  assert.equal(humanizeAction('part.warranty_policy_set'), 'Part warranty policy set');
  // WhatsApp is always spelled that way in the ticker ("Whatsapp prepared" was seen there).
  assert.equal(humanizeAction('whatsapp.prepared'), 'WhatsApp prepared');
  for (const code of ['whatsapp.prepared', 'whatsapp.sent', 'whatsapp.failed', 'whatsapp.test_sent', 'whatsapp.test_failed', 'user.whatsapp_updated']) {
    const t = workshopActionTitle(code, 'JC-2026-000010')!;
    assert.match(t, /WhatsApp/, code);
    assert.doesNotMatch(t, /Whatsapp|whatsapp/, code);
  }
  for (const f of [...filesUnder('apps/portal/lib'), ...filesUnder('apps/portal/components')]) {
    for (const m of readRepo(f).matchAll(/'[^'\n]*\bWhatsapp\b[^'\n]*'/g)) assert.fail(`${f}: ${m[0]} (spell it WhatsApp)`);
  }
  // Every workshop entry written in the code has its words (the news bar, the activity list and the Job Card's trail).
  const security = read('lib/security-labels.ts');
  const codes = new Set<string>();
  for (const f of [...filesUnder('apps/portal/lib'), ...filesUnder('apps/website/lib')]) {
    for (const m of readRepo(f).matchAll(/action: '((?:job_card|estimate|purchase_request|external_procurement|vehicle_service|service_estimate|vehicle_inspection|part_request_slip|payment|refund|invoice|credit_note|credit|receipt|assignment|cancellation|close)\.[a-z_]+)'/g)) codes.add(m[1]!);
  }
  assert.ok(codes.size > 60, `found ${codes.size}`);
  const missing = [...codes].filter((c) => !WORKSHOP_ACTION_LABEL[c] && !security.includes(`'${c}':`));
  assert.deepEqual(missing, [], 'every workshop history entry has plain words');
  // The feed uses them, with the request or record number.
  assert.match(body(read('lib/actions/notifications.ts'), 'getActivityFeed'), /title: activityTitle\(historyActionOf\(r\), number\)/);
  assert.match(security, /SECURITY_ACTION_LABEL\[action\] \?\? workshopActionLabel\(action\) \?\? humanizeAction\(action\)/);
});

// ── The reports' look: the dates, the PDF and the Excel total ─────────

test('the profit page starts its date boxes with the period shown, prints days as dd/mm/yyyy, and the PDF and Excel carry whole names and a total', () => {
  const page = read('app/(app)/workshop/profit/page.tsx');
  assert.match(page, /const period = reportPeriod\(\{ from: sp\.from, to: sp\.to \}\)/);
  assert.match(page, /id="from" name="from" type="date" defaultValue=\{period\.from\}/);
  assert.match(page, /id="to" name="to" type="date" defaultValue=\{period\.to\}/);
  assert.doesNotMatch(page, /formatDateTimeCompact/, 'no "7 Dec 2026" style dates on the money page');
  assert.match(read('lib/utils/format-date.ts'), /export function formatDayAndTime[\s\S]{0,300}formatDateOnly\(date\)/);
  // The PDF wraps names at spaces only, never mid-word.
  const pdf = read('lib/pdf/money-report-pdf.tsx');
  assert.match(pdf, /export const wholeWords = \(word: string\): string\[\] => \[word\];/);
  assert.equal((pdf.match(/hyphenationCallback=\{wholeWords\}/g) ?? []).length, 3, 'headers, rows and the total');
  // The Excel files end with a total row, as the PDF does.
  const kinds = read('lib/exports/kinds.ts');
  assert.match(kinds, /const total: ProfitExportRow = \{ key: 'total', label: 'Total'[^\n]*profit: r\.total/);
  assert.match(kinds, /const total: OutstandingExportRow = \{ personId: 'total', personName: 'Total'/);
});

test('the request cards: the whole card opens the request (a thumb-sized target), with the state and the cash neatly on the right', () => {
  for (const f of ['app/(app)/workshop/purchase-requests/page.tsx', 'app/(app)/workshop/job-cards/[id]/purchases/page.tsx']) {
    const src = read(f);
    assert.match(src, /<li key=\{q\.id\} className="relative /, `${f}: the card holds the link`);
    assert.match(src, /after:absolute after:inset-0/, `${f}: the link covers the card`);
    assert.match(src, /<PurchaseFigures q=\{q\} \/>/);
  }
  assert.match(read('components/purchase-requests/ui.tsx'), /sm:flex-col sm:items-end sm:text-right/);
});

// ── Phase 5: Stage 6 brought up to date with Phases 1 to 4 ─────────────

test('the Purchase Request pages refuse in place (the page table), and the hub card follows the page rule', () => {
  for (const f of ['app/(app)/workshop/purchase-requests/page.tsx', 'app/(app)/workshop/purchase-requests/[id]/page.tsx', 'app/(app)/workshop/job-cards/[id]/purchases/page.tsx', 'app/(app)/workshop/job-cards/[id]/reconciliation/page.tsx', 'app/(app)/workshop/profit/page.tsx']) {
    const src = read(f);
    assert.doesNotMatch(src, /guardPage\(|guardAnyPage\(/, `${f}: a redirect thrown while streaming gives React error #310`);
    assert.match(src, /const refused = await layoutGuardRoute\('[^']+'\);\s*if \(refused\) return refused;/, f);
  }
  const hub = read('app/(app)/workshop/page.tsx');
  assert.ok(hub.includes("href: '/workshop/profit'"));
  assert.match(hub, /if \(!pageOpens\(s\.href, allowed, principal\)\) return null;/);
  // The printed slip checks the person, and a slip they may not see is "Page not found".
  const slip = read('app/print/purchase-requests/[id]/page.tsx');
  assert.match(slip, /printGuard\(\{ any: PURCHASE_REQUEST_KEYS \}/);
  assert.match(slip, /orNotFound\(Promise\.all\(\[getPurchaseRequest\(id\), getOrganisation\(\)\]\)\)/);
});

test('the Purchase Requests list and the profit lists page at 25 or 50 with a search', () => {
  const list = read('app/(app)/workshop/purchase-requests/page.tsx');
  assert.ok(list.includes('readPaging(sp)'));
  assert.ok(list.includes('<ListPager basePath="/workshop/purchase-requests"'));
  assert.ok(list.includes('<LiveSearchInput id="purchase-q"'));
  const get = body(read('lib/actions/purchase-requests.ts'), 'listPurchaseRequests');
  const profit = read('app/(app)/workshop/profit/page.tsx');
  assert.match(get, /rows: pageOf\(rows, paging\)/);
  // A private client's request is found by its own numbers or P-number only, without customer.private.find (the shared rule).
  assert.match(get, /const row = \{ isPrivate: r\.job\.private, privateNumber: r\.job\.privateNumber, own: \[r\.referenceNumber, r\.description, r\.job\.jobNumber, r\.job\.ref, r\.job\.workshopNumber, r\.collectedByName\], open: \[r\.job\.plate, r\.job\.vehicle, r\.job\.customer\] \};/);
  assert.match(get, /return searchRowMatches\(q, row, find\) \|\| words\.every\(\(w\) => searchRowMatches\(w, row, find\)\);/);
  assert.match(profit, /const found = search \? r\.rows\.filter\(\(row\) => searchRowMatches\(search, r\.by === 'month' \? \{ isPrivate: false, open: \[row\.label, monthLabel\(row\.label\)\] \} : row\.search, find\)\) : r\.rows;/);
  assert.match(body(read('lib/purchase-requests/server.ts'), 'profitReport'), /\{ isPrivate: c\.isPrivate \|\| v\.isPrivate, privateNumber: c\.privateNumber \?\? null, own: \[o\.by === 'job' \? i\.jobCard\.jobNumber : null, o\.by === 'job' \? i\.invoiceNumber : null, v\.workshopNumber\], open: \[plate, who, v\.make, v\.model\] \}/);
  for (const id of ['profit-pager', 'cash-pager', 'outstanding-pager']) assert.ok(profit.includes(`testId="${id}"`), id);
  assert.ok(profit.includes('<LiveSearchInput id="profit-q"'));
  assert.doesNotMatch(profit, /entries\.slice\(0, 200\)/, 'every movement can be reached, a page at a time');
});

test('private customers on Purchase Requests and the profit reports follow Phase 2', () => {
  const server = read('lib/purchase-requests/server.ts');
  assert.match(server, /customer: customerName\(r\.jobCard\.customer, reveal\)/);
  assert.match(server, /plate: vehicleTag\(r\.jobCard\.vehicle, reveal\)/);
  assert.match(body(server, 'profitReport'), /const reveal = await canRevealPrivate\(\);/);
  assert.match(body(server, 'profitReport'), /const who = customerName\(i\.jobCard\.customer, reveal\);/);
  const page = read('app/(app)/workshop/job-cards/[id]/purchases/page.tsx');
  assert.ok(page.includes('{vehicleTag(jobCard.vehicle, reveal) ?? \'no plate\'} · {customerName(jobCard.customer, reveal)}'));
});

test('every Purchase Request form shows it is saving and cannot be sent twice', () => {
  const one = read('app/(app)/workshop/purchase-requests/[id]/page.tsx');
  assert.doesNotMatch(one, /<form\b/);
  for (const a of ['reviewPurchaseRequestFormAction', 'approvePurchaseRequestFormAction', 'givePurchaseCashFormAction', 'decidePurchaseExcessFormAction', 'recordPurchaseChangeFormAction', 'rejectPurchaseRequestFormAction']) assert.ok(one.includes(`<SaveForm action={${a}}`), a);
  assert.ok(read('components/purchase-requests/RaiseForm.tsx').includes('<SaveForm action={raisePurchaseRequestFormAction}'));
  assert.ok(read('app/(app)/workshop/job-cards/[id]/purchases/page.tsx').includes('<SaveForm action={saveLineCostsFormAction}'));
  const retire = read('components/purchase-requests/RetireForm.tsx');
  assert.match(retire, /if \(sending\.current\) return;\s*sending\.current = true;/);
  assert.match(retire, /disabled=\{busy \|\| !hydrated\}/);
});

test('the parts rule is shared, and its "work resumed" notice stays behind the organisation setting', () => {
  const sync = read('lib/job-parts-status.ts');
  assert.match(sync, /await tellCustomerWorkResumed\(jobCardId, move\);/);
  assert.match(sync, /if \(move\.to !== 'IN_PROGRESS'\) return;/);
  assert.match(sync, /customerHearsInternalSteps === true/);
  assert.match(body(read('lib/actions/sourcing.ts'), 'syncJobCardSourcingStatus'), /await syncJobPartsStatus\(jobCardId\);/);
});

// ── Every total is complete (the tester's HIGH 3, Stage 6 part) ──

test('every-row: reads past any number of pages, by id, and stops on a short page', async () => {
  const { everyRow, inGroups } = await import('../lib/every-row');
  const all = Array.from({ length: 2_345 }, (_, i) => ({ id: `r${String(i).padStart(5, '0')}` }));
  const asked: { take: number; cursor?: string; skip?: number }[] = [];
  const got = await everyRow(async (page) => {
    asked.push({ take: page.take, cursor: page.cursor?.id, skip: page.skip });
    assert.deepEqual(page.orderBy, { id: 'asc' });
    const from = page.cursor ? all.findIndex((r) => r.id === page.cursor!.id) + (page.skip ?? 0) : 0;
    return all.slice(from, from + page.take);
  });
  assert.equal(got.length, 2_345, 'every row, none twice');
  assert.equal(new Set(got.map((r) => r.id)).size, 2_345);
  assert.deepEqual(asked.map((a) => a.cursor), [undefined, 'r00999', 'r01999']);
  assert.ok(asked.slice(1).every((a) => a.skip === 1), 'the cursor row is not read twice');
  // A full last page asks once more and gets nothing.
  const exact = Array.from({ length: 2_000 }, (_, i) => ({ id: `x${String(i).padStart(5, '0')}` }));
  let calls = 0;
  const g2 = await everyRow(async (page) => { calls++; const from = page.cursor ? exact.findIndex((r) => r.id === page.cursor!.id) + 1 : 0; return exact.slice(from, from + page.take); });
  assert.equal(g2.length, 2_000);
  assert.equal(calls, 3);
  assert.deepEqual(inGroups([1, 2, 3, 4, 5], 2), [[1, 2], [3, 4], [5]]);
  assert.deepEqual(inGroups([], 2), []);
});

test('the profit, daily cash and cash-outstanding reports, and the Purchase Requests list, read every row', () => {
  const src = read('lib/purchase-requests/server.ts');
  for (const fn of ['profitReport', 'dailyCashReport', 'outstandingReport', 'purchasesAll']) {
    const b = body(src, fn);
    assert.doesNotMatch(b, /\btake:\s*[\d_]+/, `${fn}: no cap`);
    assert.match(b, /everyRow\(\(page\) => prisma\.\w+\.findMany\(/, `${fn}: read in pages`);
  }
  assert.equal((body(src, 'dailyCashReport').match(/everyRow\(/g) ?? []).length, 3, 'payments, refunds and purchase cash');
  assert.match(body(src, 'profitReport'), /invoices\.sort\(\(a, b\) => b\.issuedAt\.getTime\(\) - a\.issuedAt\.getTime\(\)/, 'newest first, as before');
  assert.match(body(src, 'outstandingReport'), /rows\.sort\(\(a, b\) => \(a\.disbursedAt\?\.getTime\(\) \?\? 0\) - \(b\.disbursedAt\?\.getTime\(\) \?\? 0\)/, 'oldest cash first, as before');
  assert.match(body(src, 'openCashByLine'), /inGroups\(\[\.\.\.new Set\(lineIds\)\]\)/, 'long id lists in groups');
  assert.match(read('lib/actions/purchase-requests.ts'), /const all = await purchasesAll\(\{ jobCard: reach \}\);/, 'the list counts and pages every request');
  // Credit notes count up to the invoice total, as on Owed and the job card.
  assert.match(src, /Number\(i\.discountAmount\) \+ creditedOn\(Number\(i\.total\), i\.creditNotes\)/);
});
