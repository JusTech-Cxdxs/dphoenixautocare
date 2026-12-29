/**
 * Stage 5, the tester's third round: what was found, and what each fix now holds.
 *  1. A charged job never leaves without its invoice, and no refusal claims an approval that did not happen.
 *  2. A free rework names what does work (a new job card), never "Extra work found".
 *  3. The Vehicle Service refunds box takes off what the customer still owes, as a Job Card's does.
 *  4. What a person typed is saved as typed; the cleaned copy only decides whether it is blank.
 *  5. The close request's words match the release rule.
 *  6. Phone targets of 44 px. 7. The MD checks a Vehicle Service out. 8. Imports use the same blank check.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');

test('1. the invoice gate: a charged job never leaves without its invoice; free reworks and cancelled jobs are never held', async () => {
  const { invoiceIssuesItself, invoiceMissing, INVOICE_FIRST, REWORK_UNDECIDED_FIRST } = await import('../lib/invoice-gate-core');
  const at = new Date('2026-12-01T09:00:00Z');
  const job = (o: Partial<Parameters<typeof invoiceMissing>[0]> = {}) => ({ status: 'READY_FOR_COLLECTION', reworkOfId: null, reworkCharge: null, invoiced: false, estimate: { customerApprovedAt: at, customerApprovedVia: 'PORTAL' }, ...o });
  // Issues itself only where the price is settled.
  assert.equal(invoiceIssuesItself(job()), true, 'the customer approved');
  assert.equal(invoiceIssuesItself(job({ estimate: { customerApprovedAt: null, customerApprovedVia: null } })), false, 'no approval: a person prepares it');
  assert.equal(invoiceIssuesItself(job({ estimate: null })), false);
  assert.equal(invoiceIssuesItself(job({ reworkOfId: 'r', reworkCharge: 'FREE', estimate: { customerApprovedAt: at, customerApprovedVia: 'FREE_REWORK' } })), true, 'a free rework');
  assert.equal(invoiceIssuesItself(job({ reworkOfId: 'r', reworkCharge: 'CHARGED' })), true, 'charged, and the customer approved');
  assert.equal(invoiceIssuesItself(job({ reworkOfId: 'r', reworkCharge: 'CHARGED', estimate: { customerApprovedAt: null, customerApprovedVia: null } })), false);
  assert.equal(invoiceIssuesItself(job({ reworkOfId: 'r', reworkCharge: null })), false, 'undecided');
  // What holds the vehicle.
  assert.equal(invoiceMissing(job({ invoiced: true })), null);
  assert.equal(invoiceMissing(job({ status: 'CANCELLED' })), null, 'a cancelled job is handed back');
  assert.equal(invoiceMissing(job({ reworkOfId: 'r', reworkCharge: 'FREE' })), null, 'a free rework');
  assert.equal(invoiceMissing(job({ reworkOfId: 'r', reworkCharge: null })), REWORK_UNDECIDED_FIRST);
  assert.equal(invoiceMissing(job()), INVOICE_FIRST, 'charged and not invoiced: held, however much is paid');
  assert.match(INVOICE_FIRST, /Prepare the invoice/);

  // Every way out asks the gate, and the app issues an invoice by itself only where it issues itself.
  const ws = read('lib/actions/workshop.ts');
  const gateCalls = ws.match(/const noInvoice = await invoiceBeforeLeaving\(/g) ?? [];
  assert.equal(gateCalls.length, 4, 'check-out, the close request, the close decision and leaving on credit');
  assert.match(ws, /status === JobCardStatus\.CHECKED_OUT\s*&& jobCard\.status !== JobCardStatus\.CANCELLED\s*\) \{\s*\/\/[^\n]*\n\s*const noInvoice = await invoiceBeforeLeaving\(id, user\.id\);/);
  assert.match(ws, /const issuesItself = status === JobCardStatus\.COMPLETED && priorStatus !== JobCardStatus\.COMPLETED \? await gateJobOf\(id\)\.then\(\(g\) => Boolean\(g && invoiceIssuesItself\(g\)\)\) : false;\s*if \(issuesItself\) \{/);
  const rel = read('lib/actions/release.ts');
  assert.match(rel, /const noInvoice = await invoiceBeforeLeaving\(job\.id, user\.id\);\s*if \(noInvoice\) throw new ReleaseError\(noInvoice\);\s*const view = await getReleaseView\(job\.id\);/);
  assert.match(rel, /const blockers = \(invoiceFirst \? \[invoiceFirst\] : \[\]\)\.concat\(releaseBlockers\(/, 'the release page says so before the MD presses');
  assert.match(read('lib/actions/rework.ts'), /\(INVOICEABLE_STATUSES as readonly string\[\]\)\.includes\(String\(j\.status\)\) && gate && invoiceIssuesItself\(gate\)/);
  const inv = read('lib/invoices.ts');
  assert.match(inv, /if \(!missing \|\| missing !== INVOICE_FIRST \|\| !invoiceIssuesItself\(j\)\) return missing;/);
});

test('1. no refusal says "the customer approved" unless they did, at a price on record', async () => {
  const { priceVerdict, agreementOf } = await import('../lib/approved-price-core');
  const at = new Date('2026-12-01T09:00:00Z');
  const base = { rework: true, status: 'COMPLETED', workStartedAt: at as Date | null, approvedAt: at as Date | null, approvedVia: 'PHONE' as string | null, approvedTotal: null as unknown };
  assert.equal(agreementOf(base), 'notKept');
  assert.equal(agreementOf({ ...base, approvedAt: null }), 'none');
  assert.equal(agreementOf({ ...base, approvedVia: 'FREE_REWORK', approvedTotal: 0 }), 'free');
  assert.equal(agreementOf({ ...base, approvedTotal: '10000.00' }), 'approved');
  // The tester's case: approved at the real price before the price was kept, then Charged: the invoice is refused, truthfully.
  const invoice = priceVerdict(base, { beforeKobo: 1_000_000, afterKobo: 1_000_000, change: 'invoice' });
  assert.ok(!invoice.ok);
  assert.doesNotMatch(invoice.reason, /approved ₦0/);
  assert.match(invoice.reason, /no price the customer agreed to is on record/);
  const none = priceVerdict({ ...base, approvedAt: null, approvedVia: null }, { beforeKobo: 0, afterKobo: 1_000_000, change: 'invoice' });
  assert.ok(!none.ok && !/the customer approved/.test(none.reason));
  // A real approval keeps its figure in the words.
  const real = priceVerdict({ ...base, approvedTotal: 5_000 }, { beforeKobo: 1_000_000, afterKobo: 1_000_000, change: 'invoice' });
  assert.ok(!real.ok && real.reason.includes('the customer approved ₦5,000.00'));
  for (const how of [{ approvedAt: null, approvedVia: null }, { approvedTotal: null }, { approvedVia: 'FREE_REWORK', approvedTotal: 0 }]) {
    const v = priceVerdict({ ...base, ...how }, { beforeKobo: 0, afterKobo: 1_750_000, change: 'line' });
    assert.ok(!v.ok && !/approved ₦0/.test(v.reason), JSON.stringify(how));
  }
});

test('2. a line on a free rework names what works (a new job card), never "Extra work found", which is refused there', async () => {
  const { priceVerdict, REWORK_STARTED_ABOVE_APPROVED } = await import('../lib/approved-price-core');
  const at = new Date('2026-12-01T09:00:00Z');
  // Approved at a price, then made free by the MD: a line moved to the customer once the work started.
  const v = priceVerdict({ rework: true, free: true, status: 'IN_PROGRESS', workStartedAt: at, approvedAt: at, approvedVia: 'PORTAL', approvedTotal: 0 }, { beforeKobo: 0, afterKobo: 1_500_000, change: 'line' });
  assert.ok(!v.ok);
  assert.doesNotMatch(v.reason, /Extra work found/);
  assert.match(v.reason, /Open a new job card/);
  for (const how of ['none', 'free', 'notKept'] as const) assert.doesNotMatch(REWORK_STARTED_ABOVE_APPROVED(0, 100, how), /Extra work found/, how);
  assert.match(REWORK_STARTED_ABOVE_APPROVED(1_000_000, 1_500_000, 'approved', false), /Extra work found/, 'a charged rework the customer approved still can ask');
  assert.match(read('lib/approved-price.ts'), /free: j\.reworkCharge === 'FREE'/);
  assert.match(read('lib/actions/estimate-revisions.ts'), /This rework is free, so no extra work is added to it\. Open a new job card/);
});

test('3. the Vehicle Service refunds box takes off what is still owed, as a Job Card’s does', () => {
  const page = read('app/(app)/workshop/vehicle-service/[id]/page.tsx');
  assert.match(page, /target=\{\{ vehicleServiceId: service\.id \}\}[\s\S]{0,700}customerOwes=\{service\.status === 'CANCELLED' \|\| approvedCancellation \? 0 : estimateTotal\}/);
  assert.match(read('components/RefundsPanel.tsx'), /const remaining = Math\.max\(0, Math\.round\(\(paid - refunded - \(isCancelled \? 0 : customerOwes\)\) \* 100\) \/ 100\);/);
});

test('4. what was typed is saved as typed; only the blank check uses the cleaned copy', async () => {
  const { typedText, visibleText, withoutStrayMarks } = await import('@ejo/utils/customer-name');
  const cases: [string, string, string][] = [
    ['a zero-width space inside a word goes without leaving a space', 'Ade\u200Bbayo', 'Adebayo'],
    ['a soft hyphen inside a word goes the same way', 'Ade\u00ADbayo', 'Adebayo'],
    ['a joined emoji stays joined (zero-width joiners)', 'Family 👨\u200D👩\u200D👧', 'Family 👨\u200D👩\u200D👧'],
    ['the red heart keeps its colour (variation selector)', 'Thanks ❤\uFE0F', 'Thanks ❤\uFE0F'],
    ['Persian keeps its zero-width non-joiner', 'می\u200Cخواهم', 'می\u200Cخواهم'],
    ['Hindi keeps its joiner', 'क्\u200Dष', 'क्\u200Dष'],
    ['a word joiner is a joiner: kept', 'A\u2060B', 'A\u2060B'],
    ['spaces collapse and the ends are trimmed, as before', '  Chidi   Okafor \n', 'Chidi Okafor'],
    ['tones and apostrophes as typed', 'Ọlá O’Neil-Àdìsà', 'Ọlá O’Neil-Àdìsà'],
  ];
  for (const [name, raw, want] of cases) assert.equal(typedText(raw), want, name);
  // Blank: only invisible or filler characters, as before.
  for (const blank of ['\u200B\u200B', '\u3164', '\u2800 \u200D', '  ', '\uFE0F']) assert.equal(typedText(blank), '', JSON.stringify(blank));
  assert.equal(visibleText('Ade\u200Bbayo'), 'Ade bayo', 'the cleaned copy (for the blank check) is unchanged');
  assert.equal(withoutStrayMarks('a\u200Bb\u00ADc\uFEFF'), 'abc');
  // Capped by whole characters: an emoji is never cut in half.
  assert.equal(typedText('ab😀c', 3), 'ab😀');

  // Saved as typed wherever a name or reason is saved.
  assert.match(read('lib/crm.ts'), /const squash = \(s: string\) => typedText\(s\);/);
  assert.match(read('lib/actions/estimate-revisions.ts'), /const clean = \(s: unknown, max: number\) => typedText\(s, max\);/);
  assert.match(read('lib/actions/credit-notes.ts'), /const reason = typedText\(reasonRaw, 300\);/);
  assert.match(read('lib/actions/release.ts'), /const overrideReason = typedText\(input\.paymentOverrideReason, 300\);/);
  assert.match(read('lib/actions/workshop.ts'), /reason: typedText\(skipReason, 300\) \}/);

  // Search finds a name saved with one: the zero-width space is gone from the name and from the search box alike.
  const { planSearch } = await import('../lib/search-plan');
  assert.equal(planSearch('Ade\u200Bbayo').q, 'Adebayo');
  assert.equal(planSearch(typedText('Ade\u200Bbayo')).q, typedText('Ade\u200Bbayo'));
  assert.equal(planSearch('می\u200Cخواهم').q, 'می\u200Cخواهم', 'a joiner typed in the search box matches a name saved with it');
});

test('5. a close asked for before the balance is paid says what the rule is: paid, or the MD releases from the set share', () => {
  const ws = read('lib/actions/workshop.ts');
  assert.doesNotMatch(ws, /must be paid in full before the vehicle is released/);
  assert.match(ws, /The MD can release it with part paid once the share set for release is paid \(Release\)/);
  assert.equal((ws.match(/refusal: await payBeforeLeaving\((id|jobCardId)\),/g) ?? []).length, 2, 'check-out and the close request');
  // Stage 5: at a 100% release share nothing leaves part paid, so the refusal never offers it.
  assert.match(ws, /return share >= 100 \? 'The balance must be paid in full before the vehicle leaves: record the payment under Payments first\.' : PAY_BEFORE_LEAVING;/);
});

test('6. phone targets of 44 px: On account numbers, names on Owed, back links', () => {
  assert.match(read('app/(app)/crm/customers/[id]/page.tsx'), /className="inline-flex min-h-11 items-center font-medium text-\[var\(--ejo-primary\)\] hover:underline">\{i\.invoiceNumber\}<\/a> <Link href=\{`\/workshop\/job-cards\/\$\{i\.jobCardId\}`\} prefetch=\{false\} className="inline-flex min-h-11 items-center/);
  const owed = read('app/(app)/workshop/owed/page.tsx');
  assert.match(owed, /<CustomerLink id=\{c\.customerId\} name=\{c\.name\} canView=\{canSeeCustomers\} className="inline-flex min-h-11 items-center font-medium" \/>/);
  assert.match(owed, /className="inline-flex min-h-11 items-center text-\[var\(--ejo-primary\)\] hover:underline">\{r\.invoiceNumber\}<\/a>/);
  const header = read('components/ui/PageHeader.tsx');
  assert.equal((header.match(/inline-flex min-h-11 items-center gap-1\.5/g) ?? []).length, 2, 'BackLink and the header’s back link');
  assert.match(read('app/(app)/workshop/job-cards/[id]/page.tsx'), /href="\/workshop\/job-cards" className="inline-flex min-h-11 items-center/);
  assert.match(read('app/(app)/fleet/jobs/page.tsx'), /className="inline-flex min-h-11 items-center text-sm[^"]*">← \{company/);
});

test('7. the MD checks a Vehicle Service out (old records); nothing else changes', () => {
  const vs = read('lib/actions/vehicle-service.ts');
  assert.match(vs, /: isSupervisor \|\| isTechnician \|\| isManager \|\| \(await allows\('workshop\.vehicle\.release', \{ branchId: service\.branchId \}\)\);/);
  assert.match(vs, /step === 'SIGN_OFF' \? isSupervisor \|\| isManager/, 'sign-off unchanged');
  assert.match(read('app/(app)/workshop/vehicle-service/[id]/page.tsx'), /nextAction\?\.status === 'COLLECTED'\s*\? isApprover \|\| isAssignedTechnician \|\| isEligibleManager \|\| \(await can\('workshop\.vehicle\.release', \{ branchId: service\.branchId \}\)\)\.allowed/);
});

test('8. names brought in by import use the same blank check, and are kept as written', async () => {
  const { checkStaffRow } = await import('../lib/data-exchange/check-staff');
  const { checkSupplierRow } = await import('../lib/data-exchange/check-inventory');
  const staff = (name: string) => checkStaffRow([name, 'person@example.com', 'Victoria Island'], { fullName: 0, email: 1, branch: 2 });
  assert.ok(staff('\u200B\u3164').issues.some((i) => i.field === 'fullName' && i.level === 'error'), 'a name of invisible characters is no name');
  assert.equal(staff('Ade\u200Bbayo  Okafor').values?.fullName, 'Adebayo Okafor');
  assert.equal(staff('Family 👨\u200D👩\u200D👧').values?.fullName, 'Family 👨\u200D👩\u200D👧');
  const supplier = (name: string) => checkSupplierRow([name], { name: 0 });
  assert.ok(supplier('\u2800\u200B').issues.some((i) => i.field === 'name' && i.level === 'error'));
  assert.equal(supplier('Parts\u200B Hub').values?.name, 'Parts Hub');
  assert.match(read('lib/data-exchange/check-history.ts'), /const custName = typedText\(get\(cells, mapping, 'customerName'\), 160\) \|\| null;/);
  assert.match(read('lib/data-exchange/check.ts'), /fullName = cleanName\(/, 'customers already used the app’s check (lib/crm cleanName)');
});
