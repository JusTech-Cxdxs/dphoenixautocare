'use server';

import { cleanVehiclePrefix } from '@ejo/utils/vehicle-ref';
import { prisma } from '@ejo/database';
import { requireUser } from './workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { allows, authorize, getPrincipal, inMyOrganisation } from '@/lib/authz/server';

// Not exported: a 'use server' file may only export async functions and
// types (exporting a class breaks the build). Callers catch it as Error.
class OrganisationActionError extends Error {}

/** The signed-in person's OWN organisation (its name and contacts head every
 * page and document). The platform team, who belong to none, see the first. */
export async function getOrganisation() {
  const user = await requireUser();
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { organisationId: true } });
  if (me?.organisationId) {
    const own = await prisma.organisation.findUnique({ where: { id: me.organisationId } });
    if (own) return own;
  }
  return prisma.organisation.findFirst({ orderBy: { createdAt: 'asc' } });
}

export type UpdateOrganisationInput = {
  name: string;
  legalName?: string;
  website?: string;
  email?: string;
  hotlines?: string[];
  hqAddress?: string;
  poBox?: string;
  rcNumber?: string;
};

/** Edits the organisation's printed identity, shown on every receipt.
 * Organisation-wide, not per branch. */
export async function updateOrganisation(organisationId: string, input: UpdateOrganisationInput): Promise<void> {
  const user = await requireUser();
  // The organisation's own administrators (admin.organisation.manage), and
  // only for their own organisation.
  await authorize('admin.organisation.manage', undefined, 'organisation.update', 'You do not have permission to edit organisation details.');
  const [me, principal] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { organisationId: true } }), getPrincipal()]);
  if (!principal.isSuperAdmin && me?.organisationId !== organisationId) {
    throw new OrganisationActionError('Organisation not found.');
  }
  const trimmedName = input.name?.trim();
  if (!trimmedName) {
    throw new OrganisationActionError('Organisation name is required.');
  }
  // Hotlines in the order entered, empty rows dropped.
  const hotlines = (input.hotlines ?? []).map((h) => h.trim()).filter(Boolean);
  await prisma.organisation.update({
    where: { id: organisationId },
    data: {
      name: trimmedName,
      legalName: input.legalName?.trim() || null,
      website: input.website?.trim() || null,
      email: input.email?.trim() || null,
      hotlines,
      hqAddress: input.hqAddress?.trim() || null,
      poBox: input.poBox?.trim() || null,
      rcNumber: input.rcNumber?.trim() || null,
    },
  });
  await writeAuditLog({
    userId: user.id,
    action: 'organisation.updated',
    entityType: 'Organisation',
    entityId: organisationId,
    metadata: { name: trimmedName },
  });
}

export type UpdateBillingSettingsInput = {
  vatEnabled: boolean;
  /** Percent, e.g. 7.5. */
  vatRate: number;
  vatNumber?: string;
  /** Whole percent; null = every discount needs the Manager. */
  discountApprovalPercent: number | null;
  /** A deposit before work starts, for individual customers only (never organisations). Off by default. */
  depositRequired?: boolean;
  /** Whole percent, 1–100; used only while depositRequired is on. */
  depositPercent?: number;
  /** Stage 4: print a workmanship warranty line on the invoice. Off by default. */
  invoiceWarrantyOn?: boolean;
  /** Its wording; blank = the standard line (DEFAULT_WARRANTY_TEXT). */
  invoiceWarrantyText?: string;
  /** Stage 5: the share of the invoice an individual pays before release, 1–100 (100 = in full). */
  releaseMinPaidPercent?: number;
};

/** Billing & tax: VAT on or off, its rate, the TIN printed on invoices,
 * when a discount needs the Manager, and the deposit before work starts
 * (individual customers only). Same people as the organisation's
 * details, for their own organisation only; every change is audited. */
export async function updateBillingSettings(organisationId: string, input: UpdateBillingSettingsInput): Promise<void> {
  const user = await requireUser();
  await authorize('admin.organisation.manage', undefined, 'organisation.billing', 'You do not have permission to change billing and tax settings.');
  const [me, principal] = await Promise.all([prisma.user.findUnique({ where: { id: user.id }, select: { organisationId: true } }), getPrincipal()]);
  if (!principal.isSuperAdmin && me?.organisationId !== organisationId) {
    throw new OrganisationActionError('Organisation not found.');
  }
  const vatRate = Math.round(Number(input.vatRate) * 100) / 100;
  if (!Number.isFinite(vatRate) || vatRate < 0 || vatRate > 100) {
    throw new OrganisationActionError('Enter a VAT rate between 0 and 100.');
  }
  const threshold = input.discountApprovalPercent;
  if (threshold !== null && (!Number.isInteger(threshold) || threshold < 0 || threshold > 100)) {
    throw new OrganisationActionError('Enter the discount limit as a whole percentage between 0 and 100, or leave it blank.');
  }
  const vatNumber = input.vatNumber?.trim() || null;
  if (input.vatEnabled && !vatNumber) {
    throw new OrganisationActionError('Enter the Tax ID (TIN) to print on invoices before switching VAT on.');
  }
  const before = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { vatEnabled: true, vatRate: true, vatNumber: true, discountApprovalPercent: true, depositRequired: true, depositPercent: true, invoiceWarrantyOn: true, invoiceWarrantyText: true, releaseMinPaidPercent: true } });
  if (!before) throw new OrganisationActionError('Organisation not found.');
  const depositRequired = input.depositRequired ?? before.depositRequired;
  const depositPercent = input.depositPercent ?? before.depositPercent;
  if (!Number.isInteger(depositPercent) || depositPercent < 1 || depositPercent > 100) {
    throw new OrganisationActionError('Enter the deposit as a whole percentage between 1 and 100.');
  }
  const releaseMinPaidPercent = input.releaseMinPaidPercent ?? before.releaseMinPaidPercent;
  // The share paid before release is the MD's alone (finance.release_rule.set, owner-only): anyone else's form
  // shows it as text, and a change sent anyway is refused (the same value, sent back unchanged, is not a change).
  if (releaseMinPaidPercent !== before.releaseMinPaidPercent && !(await allows('finance.release_rule.set'))) {
    throw new OrganisationActionError('Only the MD changes the share an individual customer pays before release.');
  }
  if (!Number.isInteger(releaseMinPaidPercent) || releaseMinPaidPercent < 1 || releaseMinPaidPercent > 100) {
    throw new OrganisationActionError('Enter the share paid before release as a whole percentage between 1 and 100 (100 = in full).');
  }
  const invoiceWarrantyOn = input.invoiceWarrantyOn ?? before.invoiceWarrantyOn;
  const invoiceWarrantyText = input.invoiceWarrantyText === undefined ? before.invoiceWarrantyText : input.invoiceWarrantyText.replace(/\s+/g, ' ').trim().slice(0, 400) || null;
  await prisma.organisation.update({
    where: { id: organisationId },
    data: { vatEnabled: input.vatEnabled, vatRate, vatNumber, discountApprovalPercent: threshold, depositRequired, depositPercent, invoiceWarrantyOn, invoiceWarrantyText, releaseMinPaidPercent },
  });
  await writeAuditLog({
    userId: user.id,
    action: 'organisation.billing_updated',
    entityType: 'Organisation',
    entityId: organisationId,
    metadata: {
      from: { vatEnabled: before.vatEnabled, vatRate: Number(before.vatRate), vatNumber: before.vatNumber, discountApprovalPercent: before.discountApprovalPercent, depositRequired: before.depositRequired, depositPercent: before.depositPercent, invoiceWarrantyOn: before.invoiceWarrantyOn, invoiceWarrantyText: before.invoiceWarrantyText, releaseMinPaidPercent: before.releaseMinPaidPercent },
      to: { vatEnabled: input.vatEnabled, vatRate, vatNumber, discountApprovalPercent: threshold, depositRequired, depositPercent, invoiceWarrantyOn, invoiceWarrantyText, releaseMinPaidPercent },
    },
  });
}

export type WorkshopRulesInput = { estimateNeedsMdApproval: boolean; frontDeskSeesMoney: boolean; frontDeskActsAsSupervisor?: boolean; qcBy?: string; /** Stage 4: tell customers about internal steps (QC, road test, rework, parts). Off in this edition. */ customerHearsInternalSteps?: boolean };

/**
 * How the workshop runs, for a two-person business: whether an estimate
 * waits for the MD before it goes to the customer, and whether the Front
 * Desk sees the business's money totals. Changed by the Owner / MD only
 * (and the platform team): the Front Desk never lifts a check on itself.
 */
export async function updateWorkshopRules(organisationId: string, input: WorkshopRulesInput): Promise<void> {
  const user = await requireUser();
  await authorize('admin.organisation.manage', undefined, 'organisation.workshop_rules', 'You do not have permission to change how the workshop runs.');
  const principal = await getPrincipal();
  if (!(await inMyOrganisation(organisationId))) throw new OrganisationActionError('Organisation not found.');
  if (!principal.isSuperAdmin && !principal.roleSlugs.includes('owner')) throw new OrganisationActionError('Only the Owner / MD can change these settings.');
  const before = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { estimateNeedsMdApproval: true, frontDeskSeesMoney: true, frontDeskActsAsSupervisor: true, qcBy: true, customerHearsInternalSteps: true } });
  if (!before) throw new OrganisationActionError('Organisation not found.');
  const to = { estimateNeedsMdApproval: input.estimateNeedsMdApproval === true, frontDeskSeesMoney: input.frontDeskSeesMoney === true, frontDeskActsAsSupervisor: input.frontDeskActsAsSupervisor ?? before.frontDeskActsAsSupervisor, qcBy: input.qcBy === 'FRONT_DESK' || input.qcBy === 'MD' ? input.qcBy : before.qcBy, customerHearsInternalSteps: input.customerHearsInternalSteps ?? before.customerHearsInternalSteps };
  if (before.estimateNeedsMdApproval === to.estimateNeedsMdApproval && before.frontDeskSeesMoney === to.frontDeskSeesMoney && before.frontDeskActsAsSupervisor === to.frontDeskActsAsSupervisor && before.qcBy === to.qcBy && before.customerHearsInternalSteps === to.customerHearsInternalSteps) return;
  await prisma.organisation.update({ where: { id: organisationId }, data: to });
  await writeAuditLog({ userId: user.id, action: 'organisation.workshop_rules_updated', entityType: 'Organisation', entityId: organisationId, metadata: { from: before, to } });
}

/**
 * The prefix of the workshop's own vehicle numbers ("DPX" gives DPX-V-0012), for vehicles registered without a plate.
 * The Owner / MD sets it; a number already given keeps the prefix it was given with. Blank goes back to the
 * organisation's initials.
 */
export async function updateVehicleNumberPrefix(organisationId: string, raw: string): Promise<void> {
  const user = await requireUser();
  await authorize('admin.organisation.manage', undefined, 'organisation.vehicle_prefix', 'You do not have permission to change the vehicle number prefix.');
  const principal = await getPrincipal();
  if (!(await inMyOrganisation(organisationId))) throw new OrganisationActionError('Organisation not found.');
  if (!principal.isSuperAdmin && !principal.roleSlugs.includes('owner')) throw new OrganisationActionError('Only the Owner / MD can change this.');
  const typed = raw.trim();
  const prefix = typed ? cleanVehiclePrefix(typed) : null;
  if (typed && !prefix) throw new OrganisationActionError('Use 2 to 6 letters or digits for the prefix, for example DPX.');
  const before = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { vehicleNumberPrefix: true } });
  if (!before) throw new OrganisationActionError('Organisation not found.');
  if ((before.vehicleNumberPrefix ?? null) === prefix) return;
  await prisma.organisation.update({ where: { id: organisationId }, data: { vehicleNumberPrefix: prefix } });
  await writeAuditLog({ userId: user.id, action: 'organisation.vehicle_prefix_updated', entityType: 'Organisation', entityId: organisationId, metadata: { from: before.vehicleNumberPrefix, to: prefix } });
}
