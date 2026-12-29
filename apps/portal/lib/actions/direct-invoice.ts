'use server';

import { prisma } from '@ejo/database';
import { discountNeedsManager, shownMatches, toKobo, wholeQuantity } from '@ejo/utils/billing';
import { authorize, getPrincipal, orgWhere, refuseDuringAssist } from '@/lib/authz/server';
import { DIRECT_INVOICE, givesFinalEstimateWord } from '@/lib/authz/catalogue';
import { lockExisting } from '@/lib/integrity';
import { isUniqueClashOn, retryOnNumberClash } from '@/lib/integrity-core';
import { getWorkshopBranchId, writeAuditLog } from '@/lib/workshop-core';
import { BILLING_SETTINGS_SELECT } from '@/lib/estimate-billing';
import { cleanEntry, entryTotals, EstimateEntryError, lineTotal } from '@/lib/estimate-entry';
import { issueInvoiceIn, sendInvoiceEmail } from '@/lib/invoices';
import { generateJobNumber } from '@/lib/job-number';
import { creditStandingAdding } from '@/lib/credit';
import { jobCardActive } from '@/lib/custody';
import { DIRECT_CHANGED, DIRECT_SOURCE, directInvoiceToken, overLimitWords } from '@/lib/direct-invoice-core';
import { requireUser, type VehicleSearchResult } from './workshop';
import { CrmInputError } from '@/lib/crm';
import { registerVehicleCore } from '@/lib/register-customer';
import { cleanColour } from '@/lib/vehicle-colours';
import { canRevealPrivate } from '@/lib/private-customers';

/**
 * Phase 5: the direct invoice. The MD or the Front Desk (or a role the MD switches on) picks a customer and a
 * vehicle, writes the items and issues the invoice at once: no check-in, inspection, QC or release. It is a
 * Job Card (directInvoice), CLOSED with its invoice from the start, so the invoice numbers, payments, refunds,
 * credit notes, Owed, the reminders and the history are the ones every job uses. It never counts as a vehicle in
 * the workshop, and it never closes, releases or changes another job of that vehicle.
 */

class DirectInvoiceError extends Error {}

type Answer =
  | { ok: true; jobCardId: string; invoiceNumber: string; repeat: boolean }
  | { ok: false; error: string; confirm?: 'zero' | 'over-limit' };

/** What the page needs: VAT, whether a discount can be given here, and the person's right to be here at all. */
export async function directInvoiceSettings(): Promise<{ vat: { vatEnabled: boolean; vatRate: number }; discountNeedsMd: boolean; discountApprovalPercent: number | null }> {
  await authorize(DIRECT_INVOICE, undefined, 'directInvoice.settings');
  const branchId = await getWorkshopBranchId();
  const org = await prisma.branch.findUniqueOrThrow({ where: { id: branchId }, select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } });
  const s = org.businessUnit.organisation;
  const p = await getPrincipal();
  return {
    vat: { vatEnabled: Boolean(s.vatEnabled), vatRate: Number(s.vatRate ?? 0) },
    discountNeedsMd: !givesFinalEstimateWord(p, s.estimateNeedsMdApproval),
    discountApprovalPercent: s.discountApprovalPercent === null || s.discountApprovalPercent === undefined ? null : Number(s.discountApprovalPercent),
  };
}

/**
 * The vehicle chosen: its open job in the workshop, if any (said on the page with a link; the direct invoice goes on,
 * and that job keeps its own steps and release), and whether the customer is over a credit limit already.
 */
export async function directInvoiceVehicle(vehicleId: string): Promise<{ openJob: { id: string; jobNumber: string } | null }> {
  await authorize(DIRECT_INVOICE, undefined, 'directInvoice.vehicle');
  const v = await prisma.customerVehicle.findFirst({ where: { id: String(vehicleId ?? ''), customer: await orgWhere() }, select: { id: true } });
  if (!v) return { openJob: null };
  const open = await prisma.jobCard.findFirst({ where: { vehicleId: v.id, ...jobCardActive() }, orderBy: { createdAt: 'desc' }, select: { id: true, jobNumber: true } });
  return { openJob: open };
}

/**
 * Row 20 (flexible steps): the customer has no vehicle on record (or not this one): add it here, without leaving the
 * invoice. Make and model are enough; the plate and the colour are optional, and with no plate the vehicle gets the
 * workshop's own number, as everywhere else (createVehicle: the same checks, rights and history).
 */
export async function addDirectInvoiceVehicle(input: { customerId: string; make: string; model: string; colour?: string; plateNumber?: string }): Promise<{ ok: true; vehicle: VehicleSearchResult } | { ok: false; message: string }> {
  await authorize(DIRECT_INVOICE, undefined, 'directInvoice.addVehicle');
  await authorize('workshop.customer.manage', undefined, 'createVehicle');
  const user = await requireUser();
  const owner = await prisma.customer.findFirst({ where: { id: String(input.customerId ?? ''), ...(await orgWhere()) }, select: { id: true, isPrivate: true } });
  // A private customer's vehicles are added only by someone who may see that customer.
  if (!owner || (owner.isPrivate && !(await canRevealPrivate()))) return { ok: false, message: 'That customer could not be found.' };
  try {
    const v = await registerVehicleCore(user.id, { customerId: owner.id, make: input.make, model: input.model, plateNumber: input.plateNumber || undefined }, cleanColour(input.colour));
    return { ok: true, vehicle: { id: v.id, plateNumber: v.plateNumber, workshopNumber: v.workshopNumber, isPrivate: v.isPrivate, chassisNumber: v.chassisNumber, make: v.make, model: v.model, year: v.year, vehicleType: v.vehicleType } };
  } catch (err) {
    if (err instanceof CrmInputError) return { ok: false, message: err.message };
    throw err;
  }
}

/**
 * Issue it. `token` is the page's own (one per page): a second tap, or the same page sent twice, gives back the same
 * invoice. `shownTotalKobo` is the total on the screen: the invoice is issued for exactly that. A ₦0 invoice and one
 * that takes a company over its credit limit are each confirmed once (never refused: the debt is recorded).
 */
export async function issueDirectInvoice(input: { token: string; customerId: string; vehicleId: string; entry: unknown; shownTotalKobo: string; confirmZero?: boolean; confirmOverLimit?: boolean }): Promise<Answer> {
  try {
    return await issueNow(input);
  } catch (err) {
    if (err instanceof DirectInvoiceError || err instanceof EstimateEntryError) return { ok: false, error: err.message };
    throw err;
  }
}

async function issueNow(input: { token: string; customerId: string; vehicleId: string; entry: unknown; shownTotalKobo: string; confirmZero?: boolean; confirmOverLimit?: boolean }): Promise<Answer> {
  await refuseDuringAssist('directInvoice.issue');
  const branchId = await getWorkshopBranchId();
  await authorize(DIRECT_INVOICE, { branchId }, 'directInvoice.issue', 'You cannot issue a direct invoice.');
  const user = await requireUser();
  const p = await getPrincipal();
  const token = directInvoiceToken(input.token);
  if (!token) throw new DirectInvoiceError('This page is out of date — refresh it and enter the invoice again.');

  // A repeat of the same page (a double tap, or the answer lost on the way back): the same invoice, nothing new.
  const before = await prisma.jobCard.findFirst({ where: { externalSource: DIRECT_SOURCE, externalId: token }, select: { id: true, invoice: { select: { invoiceNumber: true } } } });
  if (before?.invoice) return { ok: true, jobCardId: before.id, invoiceNumber: before.invoice.invoiceNumber, repeat: true };

  // The vehicle belongs to this organisation, and to the customer chosen (the invoice is filed under its owner).
  const vehicle = await prisma.customerVehicle.findFirst({ where: { id: String(input.vehicleId ?? ''), customer: await orgWhere() }, select: { id: true, customerId: true } });
  if (!vehicle) throw new DirectInvoiceError('Choose the vehicle from the customer’s vehicles.');
  if (vehicle.customerId !== input.customerId) throw new DirectInvoiceError('That vehicle belongs to a different customer — choose the customer again.');

  const entry = cleanEntry(input.entry);
  if (entry.lines.some((l) => l.unitPrice === null)) throw new DirectInvoiceError('Every item needs a price before the invoice is issued.');
  const org = await prisma.branch.findUniqueOrThrow({ where: { id: branchId }, select: { businessUnit: { select: { organisation: { select: BILLING_SETTINGS_SELECT } } } } });
  const settings = org.businessUnit.organisation;
  const vatRate = entry.vatOn && settings.vatEnabled ? Number(settings.vatRate) : 0;
  // The editor's own figures (lib/estimate-entry); the invoice is then issued only if it comes out at exactly this.
  const t = entryTotals(entry, { vatEnabled: Boolean(settings.vatEnabled), vatRate: settings.vatRate });
  if (!shownMatches(input.shownTotalKobo, t.total)) throw new DirectInvoiceError(DIRECT_CHANGED);
  if ((entry.lines.length === 0 || toKobo(t.total) === 0) && !input.confirmZero) return { ok: false, error: 'This invoice is for ₦0.00. Tick “Issue it at ₦0.00” if that is right.', confirm: 'zero' };
  if (entry.discountAmount > 0 && discountNeedsManager({ subtotal: t.subtotal, discountAmount: t.discountAmount }, settings.discountApprovalPercent) && !givesFinalEstimateWord(p, settings.estimateNeedsMdApproval)) {
    throw new DirectInvoiceError('This discount needs the MD’s approval: ask the MD to issue the invoice, or lower the discount.');
  }
  // A company on credit: going over its limit is shown before it is issued, and recorded; never refused.
  const credit = await creditStandingAdding(vehicle.customerId, t.total);
  const overLimit = credit.onCredit && !credit.withinLimit;
  if (overLimit && !input.confirmOverLimit) return { ok: false, error: overLimitWords(credit), confirm: 'over-limit' };

  const now = new Date();
  let made: { jobCardId: string; jobNumber: string; invoiceId: string; invoiceNumber: string; repeat: boolean };
  try {
    made = await retryOnNumberClash('jobNumber', () => retryOnNumberClash('invoiceNumber', () => prisma.$transaction(async (tx) => {
      // The customer's row is the lock: two taps of the same page wait for each other, and the second finds the first.
      await lockExisting(tx, 'customer', [vehicle.customerId], 'That customer could not be found.');
      const again = await tx.jobCard.findFirst({ where: { externalSource: DIRECT_SOURCE, externalId: token }, select: { id: true, jobNumber: true, invoice: { select: { id: true, invoiceNumber: true } } } });
      if (again?.invoice) return { jobCardId: again.id, jobNumber: again.jobNumber, invoiceId: again.invoice.id, invoiceNumber: again.invoice.invoiceNumber, repeat: true };
      const job = await tx.jobCard.create({
        data: {
          jobNumber: await generateJobNumber(tx),
          branchId,
          customerId: vehicle.customerId,
          vehicleId: vehicle.id,
          createdById: user.id,
          status: 'CLOSED',
          closedAt: now,
          directInvoice: true,
          externalSource: DIRECT_SOURCE,
          externalId: token,
          approvalStatus: 'APPROVED', approvedById: user.id, approvedAt: now,
          estimate: {
            create: {
              createdById: user.id,
              status: 'MANAGER_APPROVED', submittedAt: now, approvedAt: now, approvedById: user.id, managerApprovedAt: now, managerApprovedById: user.id,
              // Issued and sent to the customer at once: their portal shows the items (it shows only what they were sent).
              customerNotifiedAt: now,
              vatRate, vatExempt: !entry.vatOn,
              ...(entry.discountAmount > 0 ? { discountAmount: entry.discountAmount, discountReason: entry.discountReason, discountApprovedById: user.id, discountApprovedAt: now } : {}),
              lineItems: {
                create: entry.lines.map((l, i) => ({
                  type: l.type, description: l.description, quantity: wholeQuantity(l.quantity), exactQuantity: l.quantity, unitPrice: l.unitPrice, amount: lineTotal(l) ?? 0,
                  unitOfMeasure: l.unitOfMeasure ?? null, section: l.section ?? null, position: i + 1, enteredById: user.id, billTo: 'CUSTOMER' as const,
                })),
              },
            },
          },
        },
        select: { id: true, jobNumber: true },
      });
      const issued = await issueInvoiceIn(tx, job.id, user.id, { totalKobo: Number(input.shownTotalKobo), changed: DIRECT_CHANGED });
      if (!issued) throw new DirectInvoiceError('This invoice could not be issued — refresh the page and try again.');
      return { jobCardId: job.id, jobNumber: job.jobNumber, invoiceId: issued.invoice.id, invoiceNumber: issued.invoice.invoiceNumber, repeat: false };
    }, { timeout: 20_000 })));
  } catch (err) {
    if (err instanceof Error && err.message === DIRECT_CHANGED) throw new DirectInvoiceError(DIRECT_CHANGED);
    // The same page twice at the same instant: the other one won; hand back its invoice.
    if (isUniqueClashOn(err, 'jobCardId')) {
      const won = await prisma.jobCard.findFirst({ where: { externalSource: DIRECT_SOURCE, externalId: token }, select: { id: true, invoice: { select: { invoiceNumber: true } } } });
      if (won?.invoice) return { ok: true, jobCardId: won.id, invoiceNumber: won.invoice.invoiceNumber, repeat: true };
    }
    throw err;
  }
  if (made.repeat) return { ok: true, jobCardId: made.jobCardId, invoiceNumber: made.invoiceNumber, repeat: true };

  await writeAuditLog({
    userId: user.id, action: 'invoice.direct_issued', entityType: 'JobCard', entityId: made.jobCardId,
    metadata: { invoiceNumber: made.invoiceNumber, invoiceId: made.invoiceId, jobNumber: made.jobNumber, total: t.total, lines: entry.lines.length, ...(overLimit ? { overCreditLimit: true, owedIncludingThis: credit.owedIncludingThis, creditLimit: credit.limit } : {}) },
  });
  await writeAuditLog({ userId: user.id, action: 'invoice.issued', entityType: 'JobCard', entityId: made.jobCardId, metadata: { invoiceNumber: made.invoiceNumber, invoiceId: made.invoiceId, direct: true } });
  if (overLimit) {
    await writeAuditLog({ userId: user.id, action: 'credit.direct_invoice_over_limit', entityType: 'Customer', entityId: vehicle.customerId, metadata: { invoiceNumber: made.invoiceNumber, owedIncludingThis: credit.owedIncludingThis, creditLimit: credit.limit } });
  }
  await sendInvoiceEmail(made.invoiceId);
  return { ok: true, jobCardId: made.jobCardId, invoiceNumber: made.invoiceNumber, repeat: false };
}
