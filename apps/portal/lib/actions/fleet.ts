'use server';

import { assertMayContactCustomer } from '@/lib/private-customers';
import { prisma } from '@ejo/database';
import { allows, authorize, getPrincipal, orgWhere, reachWhere, refuseDuringAssist, NOT_AVAILABLE } from '@/lib/authz/server';
import { writeAuditLog, workshopContactFor, getWorkshopBranchId } from '@/lib/workshop-core';
import { sendEmail } from '@/lib/email';
import { logFailure } from '@/lib/log';
import { friendlyError } from '@/lib/errors';
import { websiteBaseUrl } from '@/lib/portal-url';
import { whatsAppShareUrlFor } from '@ejo/utils/whatsapp';
import { listFleetNames, listFleets, listFleetsWithData, openFleet, type FleetSummary } from '@/lib/fleet-access';
import { fleetReportPdf, fleetReportXlsx, reportOf } from '@/lib/fleet-report';
import { fleetReminderMessage, jobShowIsMoney, jobsBehind, jobsTotal, reminderLines, reportPeriod, sortVehicles, vehicleMatches, vehicleShows, vehiclesToRemind, type FleetJob, type FleetVehicleRow, type JobListLine, type JobShow, type VehicleShow, type VehicleSort } from '@/lib/fleet';
import { renderFleetReminderEmail, renderFleetReportEmail } from '@/lib/email-templates/fleet';
import { requireUser } from './workshop';
import { creditTermsHistory } from '@/lib/actions/crm';

/**
 * Fleet: each client company (an organisation customer) with its vehicles
 * in one view. Read by the people who see customers, their spend and
 * history (crm.view), inside their own organisation and the branches they
 * reach. Money figures are left out for a Front Desk person while
 * "Front Desk sees money totals" is switched off (Organisation → How the
 * workshop runs).
 *
 *   getFleets, getFleet        crm.view
 *   sendFleetServiceReminder   crm.view + workshop.customer.notify (the people who send reminders)
 *   emailFleetReport           crm.view, and money totals in view
 *
 * Nothing is sent by itself: a person presses the button, as with every
 * other service reminder.
 */

class FleetError extends Error {}

/** Whether this person sees money totals in the Fleet area. */
async function seesMoney(): Promise<boolean> {
  const p = await getPrincipal();
  return !(p.withheld ?? []).includes('money.totals.view');
}

const withoutMoney = (f: FleetSummary): FleetSummary => ({
  ...f,
  rows: f.rows.map((r) => ({ ...r, totalSpent: 0 })),
  totals: { ...f.totals, spentThisMonth: 0, spentThisYear: 0, spentAllTime: 0, outstanding: 0 },
});

export async function canSeeFleet(): Promise<boolean> {
  try {
    await requireUser();
    return await allows('crm.view');
  } catch {
    return false;
  }
}

/** Every client company with vehicles: the ones with vehicles overdue or due first. */
export async function getFleets() {
  await requireUser();
  await authorize('crm.view', undefined, 'getFleets');
  const money = await seesMoney();
  const fleets = await listFleets(await orgWhere(), await reachWhere('crm.view', { lens: false }));
  return { money, fleets: money ? fleets : fleets.map(withoutMoney) };
}

/** One fleet: its vehicles with their figures, its own totals, the contact, and its full job history. */
export async function getFleet(customerId: string) {
  await requireUser();
  await authorize('crm.view', undefined, 'getFleet');
  const reach = await reachWhere('crm.view', { lens: false });
  const fleet = await openFleet(customerId, await orgWhere(), reach);
  if (!fleet) return null;
  const money = await seesMoney();
  const shown = money ? fleet : { ...fleet, ...withoutMoney(fleet) };
  const paid = (j: FleetJob) => j.payments.reduce((s, p) => s + p.amount, 0) - j.refunds.reduce((s, p) => s + p.amount, 0);
  const plate = new Map(fleet.rows.map((r) => [r.id, r.plate]));
  return {
    id: fleet.id, name: fleet.name, active: fleet.active, contact: fleet.contact, contacts: fleet.contacts,
    company: fleet.company,
    rows: shown.rows, totals: shown.totals, money,
    history: fleet.data.jobs.map((j) => ({
      id: j.id, number: j.number, source: j.source, plate: (j.vehicleId && plate.get(j.vehicleId)) || '—', openedAt: j.openedAt, finishedAt: j.finishedAt,
      status: j.status, open: j.open, cancelled: j.cancelled, service: j.service, mileage: j.mileage, summary: j.summary,
      billed: money ? j.billed : 0, paid: money ? Math.round(paid(j) * 100) / 100 : 0,
    })),
    toRemind: vehiclesToRemind(fleet.rows).length,
    // The MD reads every change to the credit terms here (creditTermsHistory is the MD's alone).
    creditHistory: await creditTermsHistory(fleet.id),
    can: { remind: await allows('workshop.customer.notify'), report: money, manage: await allows('crm.manage'), credit: await allows('finance.credit_terms.set'), owed: await allows('finance.receivables.view') },
  };
}
export type FleetView = NonNullable<Awaited<ReturnType<typeof getFleet>>>;

export type FleetVehicleListRow = FleetVehicleRow & { fleetId: string; fleetName: string };

/**
 * The fleets a list reads: every fleet, or the one company asked for (read
 * as its own page reads it, so the list and that page's figures agree).
 */
async function fleetsFor(company: string | undefined) {
  const fence = await orgWhere();
  const reach = await reachWhere('crm.view', { lens: false });
  if (!company) {
    const fleets = await listFleetsWithData(fence, reach);
    return { fleets, companies: fleets.map((f) => ({ id: f.id, name: f.name })).sort((a, b) => a.name.localeCompare(b.name)) };
  }
  const [one, companies] = await Promise.all([openFleet(company, fence, reach), listFleetNames(fence)]);
  if (one && !companies.some((c) => c.id === one.id)) companies.push({ id: one.id, name: one.name });
  return { fleets: one ? [one] : [], companies };
}

/**
 * The vehicles behind a figure on the Fleet pages, across every fleet or one
 * company's: searched by plate, make, model or company, sorted as asked.
 * Picked with vehicleShows, the rule the figure is counted with.
 */
export async function getFleetVehicles(opts: { show: VehicleShow; company?: string; q?: string; sort: VehicleSort }) {
  await requireUser();
  await authorize('crm.view', undefined, 'getFleetVehicles');
  const money = await seesMoney();
  const { fleets, companies } = await fleetsFor(opts.company);
  const rows: FleetVehicleListRow[] = fleets
    .flatMap((f) => f.rows.map((r) => ({ ...r, totalSpent: money ? r.totalSpent : 0, fleetId: f.id, fleetName: f.name })))
    .filter((r) => vehicleShows(r, opts.show) && vehicleMatches(r, opts.q ?? ''));
  return { money, companies, company: opts.company ? companies.find((c) => c.id === opts.company) ?? null : null, rows: sortVehicles(rows, opts.sort) };
}

export type FleetJobListRow = JobListLine & { fleetId: string; fleetName: string; plate: string };

/**
 * The jobs behind a figure ("Open jobs", the spend figures, "Still owed"),
 * with the amount each adds to it: jobsBehind, the rule the figure is worked
 * out with. Money lists need money totals in view.
 */
export async function getFleetJobs(opts: { show: JobShow; company?: string }) {
  await requireUser();
  await authorize('crm.view', undefined, 'getFleetJobs');
  const money = await seesMoney();
  const { fleets, companies } = await fleetsFor(opts.company);
  const company = opts.company ? companies.find((c) => c.id === opts.company) ?? null : null;
  if (jobShowIsMoney(opts.show) && !money) return { money, companies, company, rows: [] as FleetJobListRow[], total: 0, hidden: true };
  const now = new Date();
  const rows: FleetJobListRow[] = fleets
    .flatMap((f) => {
      const plate = new Map(f.rows.map((r) => [r.id, r.plate]));
      return jobsBehind(f.data.jobs, f.data.past, opts.show, now).map((l) => ({ ...l, amount: money ? l.amount : 0, fleetId: f.id, fleetName: f.name, plate: (l.vehicleId && plate.get(l.vehicleId)) || '—' }));
    })
    .sort((a, b) => (opts.show === 'owed' ? +a.at - +b.at : +b.at - +a.at));
  return { money, companies, company, rows, total: jobsTotal(rows), hidden: false };
}

/**
 * One fleet vehicle's own page: its figures (mileage, last and next service,
 * open job), its full service history and the documents of its jobs
 * (approved estimates, invoices, receipts).
 */
export async function getFleetVehicle(vehicleId: string) {
  await requireUser();
  await authorize('crm.view', undefined, 'getFleetVehicle');
  const v = await prisma.customerVehicle.findUnique({ where: { id: vehicleId }, select: { id: true, customerId: true, chassisNumber: true } }).catch(() => null);
  if (!v) return null;
  const fleet = await openFleet(v.customerId, await orgWhere(), await reachWhere('crm.view', { lens: false }));
  const row = fleet?.rows.find((r) => r.id === vehicleId);
  if (!fleet || !row) return null;
  const money = await seesMoney();
  const paid = (j: FleetJob) => j.payments.reduce((t, p) => t + p.amount, 0) - j.refunds.reduce((t, p) => t + p.amount, 0);
  const jobs = fleet.data.jobs.filter((j) => j.vehicleId === vehicleId);
  const pastInvoices = fleet.data.past.filter((p) => p.vehicleId === vehicleId);
  const cardIds = jobs.filter((j) => j.source === 'JOB_CARD').map((j) => j.id);
  const [estimates, invoices, receipts] = cardIds.length
    ? await Promise.all([
      prisma.estimate.findMany({ where: { jobCardId: { in: cardIds }, status: 'MANAGER_APPROVED' }, select: { jobCardId: true, updatedAt: true } }),
      prisma.invoice.findMany({ where: { jobCardId: { in: cardIds } }, select: { id: true, invoiceNumber: true, jobCardId: true, createdAt: true } }),
      prisma.payment.findMany({ where: { jobCardId: { in: cardIds } }, orderBy: { createdAt: 'desc' }, take: 50, select: { id: true, receiptNumber: true, jobCardId: true, createdAt: true } }),
    ])
    : [[], [], []];
  const number = new Map(jobs.map((j) => [j.id, j.number]));
  const documents = [
    ...estimates.map((e) => ({ kind: 'ESTIMATE' as const, id: e.jobCardId, label: `Estimate for ${number.get(e.jobCardId) ?? 'the job'}`, at: e.updatedAt })),
    ...invoices.map((i) => ({ kind: 'INVOICE' as const, id: i.id, label: `Invoice ${i.invoiceNumber ?? ''}`.trim(), at: i.createdAt })),
    ...receipts.map((r) => ({ kind: 'RECEIPT' as const, id: r.id, label: `Receipt ${r.receiptNumber ?? ''}`.trim(), at: r.createdAt })),
  ].sort((a, b) => +b.at - +a.at);
  return {
    fleet: { id: fleet.id, name: fleet.name },
    vehicle: { ...row, totalSpent: money ? row.totalSpent : 0, chassisNumber: v.chassisNumber },
    money,
    history: jobs
      .map((j) => ({ id: j.id, number: j.number, source: j.source, openedAt: j.openedAt, finishedAt: j.finishedAt, status: j.status, open: j.open, cancelled: j.cancelled, service: j.service, mileage: j.mileage, summary: j.summary, billed: money ? j.billed : 0, paid: money ? Math.round(paid(j) * 100) / 100 : 0 }))
      .sort((a, b) => +b.openedAt - +a.openedAt),
    pastInvoices: money ? pastInvoices : [],
    documents: money ? documents : documents.filter((d) => d.kind === 'ESTIMATE'),
  };
}
export type FleetVehicleView = NonNullable<Awaited<ReturnType<typeof getFleetVehicle>>>;

export type FleetSent = { ok: true; at: number; emailed: boolean; to: string | null; whatsAppUrl: string | null; note: string } | { ok: false; message: string };

/**
 * The service reminder to the fleet contact: one message naming every
 * vehicle due soon or overdue (never one already in the workshop). Emailed
 * when the contact has an email; the same words come back as a WhatsApp
 * message for the colleague to send from their own phone. Each vehicle's
 * reminder is recorded, as a reminder sent from the vehicle's own page is.
 */
export async function sendFleetServiceReminder(customerId: string): Promise<FleetSent> {
  try {
    const user = await requireUser();
    await refuseDuringAssist('sendFleetServiceReminder');
    await authorize('crm.view', undefined, 'sendFleetServiceReminder');
    await authorize('workshop.customer.notify', undefined, 'sendFleetServiceReminder', 'Only the people who send customers their reminders can do this.');
    await assertMayContactCustomer(customerId);
    const reach = await reachWhere('crm.view', { lens: false });
    const fleet = await openFleet(customerId, await orgWhere(), reach);
    if (!fleet) throw new FleetError(NOT_AVAILABLE);
    const due = vehiclesToRemind(fleet.rows);
    if (due.length === 0) throw new FleetError('No vehicle of this fleet is due for service right now.');
    const lines = reminderLines(fleet.rows);
    const overdue = due.filter((r) => r.due === 'OVERDUE').length;
    const branchId = typeof reach.branchId === 'string' ? reach.branchId : await getWorkshopBranchId().catch(() => null);
    const workshop = await workshopContactFor(branchId);
    const contact = fleet.contact;
    const whatsAppUrl = whatsAppShareUrlFor([contact.phone, fleet.company.phone, fleet.company.altPhone], fleetReminderMessage({ contactName: contact.name, contactTitle: contact.title, organisation: contact.organisation, fleetName: fleet.name, lines, workshop }));
    if (!contact.email && !whatsAppUrl) throw new FleetError('This fleet has no email address or mobile number on file. Add a fleet contact on the customer’s page first.');

    let emailed = false;
    if (contact.email) {
      try {
        const mail = renderFleetReminderEmail({ contactName: contact.name, contactTitle: contact.title, organisation: contact.organisation, fleetName: fleet.name, companyName: workshop.name, logoUrl: `${websiteBaseUrl()}/images/logo/email-logo.png`, workshopPhone: workshop.phone, lines, overdue });
        await sendEmail(contact.email, mail.subject, mail.html);
        emailed = true;
      } catch (err) {
        logFailure('Failed to email the fleet service reminder', customerId, err);
      }
    }
    if (!emailed && !whatsAppUrl) throw new FleetError('The email could not be sent just now, and there is no mobile number for WhatsApp. Try again in a moment.');

    // Each vehicle's reminder is kept, so its own page and the reminders list know it was sent.
    const services = new Map(fleet.data.services.map((s) => [s.vehicleId, s]));
    const earlier = await prisma.serviceReminderLog.findMany({ where: { vehicleId: { in: due.map((r) => r.id) } }, select: { vehicleId: true, sentAt: true } });
    await prisma.serviceReminderLog.createMany({
      data: due.map((r) => {
        const s = services.get(r.id);
        const sentThisCycle = earlier.filter((l: { vehicleId: string; sentAt: Date }) => l.vehicleId === r.id && (!s?.lastServiceDate || l.sentAt >= s.lastServiceDate)).length;
        return {
          vehicleId: r.id, reminderNumber: r.due === 'OVERDUE' ? 4 : Math.min(3, sentThisCycle + 1), trigger: 'FLEET',
          estimatedDueOdometer: r.nextDue?.odometer ?? null, estimatedDueDate: r.nextDue?.date ?? null, recordedOdometerAtSend: r.mileage,
          deliveryStatus: emailed ? 'SENT' : 'PREPARED',
        };
      }),
    });
    for (const r of due) await writeAuditLog({ userId: user.id, organisationId: fleet.organisationId, action: 'vehicle.service_reminder_sent', entityType: 'CustomerVehicle', entityId: r.id, metadata: { fleet: true, emailed } });
    await writeAuditLog({ userId: user.id, organisationId: fleet.organisationId, action: 'fleet.service_reminder_sent', entityType: 'Customer', entityId: fleet.id, metadata: { vehicles: due.length, overdue, emailed, whatsApp: Boolean(whatsAppUrl) } });
    const count = due.length === 1 ? '1 vehicle' : `${due.length} vehicles`;
    return {
      ok: true, at: Date.now(), emailed, to: emailed ? contact.email : null, whatsAppUrl,
      note: emailed ? `Reminder about ${count} emailed to ${contact.name}.${whatsAppUrl ? ' You can send it on WhatsApp too.' : ''}` : `No email went out${contact.email ? ' (it could not be sent just now)' : ' (no email address on file)'}. Send the reminder about ${count} on WhatsApp.`,
    };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not send the reminder.', 'fleet') };
  }
}

/**
 * The fleet report for a period, emailed to the fleet contact with the PDF
 * and the Excel file attached. For people who see money totals.
 */
export async function emailFleetReport(customerId: string, input: { preset?: string | null; from?: string | null; to?: string | null }): Promise<FleetSent> {
  try {
    const user = await requireUser();
    await refuseDuringAssist('emailFleetReport');
    await authorize('crm.view', undefined, 'emailFleetReport');
    await assertMayContactCustomer(customerId);
    if (!(await seesMoney())) throw new FleetError('The fleet report shows money totals, which are switched off for the Front Desk. The Owner / MD can send it.');
    const reach = await reachWhere('crm.view', { lens: false });
    const fleet = await openFleet(customerId, await orgWhere(), reach);
    if (!fleet) throw new FleetError(NOT_AVAILABLE);
    const contact = fleet.contact;
    if (!contact.email) throw new FleetError('This fleet has no email address on file. Add a fleet contact on the customer’s page, or download the report and send it yourself.');
    const period = reportPeriod(input);
    const report = reportOf(fleet, period, true);
    const [pdf, xlsx] = await Promise.all([fleetReportPdf(fleet, report, reach), fleetReportXlsx(fleet, report, reach)]);
    const branchId = typeof reach.branchId === 'string' ? reach.branchId : await getWorkshopBranchId().catch(() => null);
    const workshop = await workshopContactFor(branchId);
    const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    const t = report.totals;
    const mail = renderFleetReportEmail({
      contactName: contact.name, contactTitle: contact.title, organisation: contact.organisation, fleetName: fleet.name, companyName: workshop.name, logoUrl: `${websiteBaseUrl()}/images/logo/email-logo.png`, workshopPhone: workshop.phone, periodLabel: period.label,
      figures: [
        `${t.vehicles} ${t.vehicles === 1 ? 'vehicle' : 'vehicles'}: ${t.overdue} overdue for service, ${t.dueSoon} due soon, ${t.inWorkshop} in the workshop now.`,
        `${t.jobs} ${t.jobs === 1 ? 'job' : 'jobs'} in the period, billed ${naira(t.billed)}; paid in the period ${naira(t.spent)}.`,
        t.outstanding > 0 ? `Still owed today: ${naira(t.outstanding)}.` : 'Nothing is owed today.',
      ],
    });
    await sendEmail(contact.email, mail.subject, mail.html, [
      { filename: pdf.fileName, content: pdf.content, contentType: pdf.contentType },
      { filename: xlsx.fileName, content: xlsx.content, contentType: xlsx.contentType },
    ]);
    await writeAuditLog({ userId: user.id, organisationId: fleet.organisationId, action: 'fleet.report_sent', entityType: 'Customer', entityId: fleet.id, metadata: { from: period.fromDay, to: period.toDay, jobs: t.jobs } });
    return { ok: true, at: Date.now(), emailed: true, to: contact.email, whatsAppUrl: null, note: `Report for ${period.label} emailed to ${contact.name} (${contact.email}), as PDF and Excel.` };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not send the report.', 'fleet') };
  }
}
