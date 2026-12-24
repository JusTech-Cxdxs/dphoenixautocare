import { canRevealPrivate, withoutPrivateCustomers } from '@/lib/private-customers';
import { prisma } from '@ejo/database';
import { loadFleetData, type FleetData } from '@/lib/fleet-server';
import { fleetContactOf, fleetTotals, fleetVehicleRows, type FleetContact, type FleetTotals, type FleetVehicleRow } from '@/lib/fleet';
import { awaitingCreditLimit, isOnCredit } from '@/lib/credit-core';

/**
 * The fleets a person may open, and one fleet opened. A fleet is a client
 * company (an organisation customer) of the person's own organisation; its
 * jobs and money are read within the branches the person reaches.
 *
 * The callers do the permission check (lib/actions/fleet.ts and the report
 * route: authorize('crm.view')) and pass the fences they worked out:
 *   fence  the organisation fence for customers (orgWhere())
 *   reach  the branches in reach for jobs (reachWhere('crm.view'))
 */
export type Fence = { organisationId?: string };
export type Reach = { branchId?: string | { in: string[] } };

const COMPANY_SELECT = {
  id: true, fullName: true, email: true, phone: true, altPhone: true, organisationId: true, isActive: true, isPrivate: true, privateNumber: true,
  customerCompany: { select: { companyName: true, paymentTermsDays: true, creditLimit: true, creditApprovedAt: true } },
  contacts: { orderBy: { createdAt: 'asc' as const }, select: { id: true, title: true, name: true, email: true, phone: true, role: true } },
} as const;

type Company = { id: string; isPrivate: boolean; privateNumber: number | null; fullName: string; email: string | null; phone: string | null; altPhone: string | null; organisationId: string; isActive: boolean; customerCompany: { companyName: string; paymentTermsDays: number | null; creditLimit: unknown; creditApprovedAt: Date | null } | null; contacts: { id: string; title?: string | null; name: string; email: string | null; phone: string | null; role: string | null }[] };

export type FleetSummary = { id: string; name: string; contact: FleetContact; rows: FleetVehicleRow[]; totals: FleetTotals; active: boolean; isPrivate: boolean; privateNumber: number | null };

function summarise(c: Company, d: FleetData, now: Date): FleetSummary {
  const rows = fleetVehicleRows(d.vehicles, d.services, d.jobs, d.past);
  return { id: c.id, name: c.customerCompany?.companyName?.trim() || c.fullName, contact: fleetContactOf(c, c.contacts), rows, totals: fleetTotals(rows, d.jobs, d.past, now), active: c.isActive, isPrivate: c.isPrivate, privateNumber: c.privateNumber };
}

/** Every client company with at least one vehicle, the ones needing attention first. */
export async function listFleets(fence: Fence, reach: Reach, now: Date = new Date()): Promise<FleetSummary[]> {
  return (await listFleetsWithData(fence, reach, now)).map((f) => ({ id: f.id, name: f.name, contact: f.contact, rows: f.rows, totals: f.totals, active: f.active, isPrivate: f.isPrivate, privateNumber: f.privateNumber }));
}

/** The same, each fleet with what it was worked out from (its vehicles' rows and its jobs), for the lists behind the figures. */
export async function listFleetsWithData(fence: Fence, reach: Reach, now: Date = new Date()): Promise<(FleetSummary & { data: FleetData })[]> {
  const companies = (await prisma.customer.findMany({
    where: { ...fence, ...(await withoutPrivateCustomers()), customerType: 'ORGANIZATION', vehicles: { some: {} } },
    orderBy: { fullName: 'asc' },
    take: 500,
    select: COMPANY_SELECT,
  })) as Company[];
  if (companies.length === 0) return [];
  // One organisation's customers at a time (the platform team sees several).
  const byOrg = new Map<string, Company[]>();
  for (const c of companies) byOrg.set(c.organisationId, [...(byOrg.get(c.organisationId) ?? []), c]);
  const out: (FleetSummary & { data: FleetData })[] = [];
  for (const [organisationId, list] of byOrg) {
    const data = await loadFleetData(list.map((c) => c.id), organisationId, reach);
    for (const c of list) out.push({ ...summarise(c, data.get(c.id)!, now), data: data.get(c.id)! });
  }
  const urgency = (f: FleetSummary) => f.totals.overdue * 1000 + f.totals.dueSoon * 10 + f.totals.inWorkshop;
  return out.sort((a, b) => urgency(b) - urgency(a) || a.name.localeCompare(b.name));
}

/** The names of the fleets listFleets reads (the same companies), for a company filter. Nothing else is read. */
export async function listFleetNames(fence: Fence): Promise<{ id: string; name: string }[]> {
  const companies = await prisma.customer.findMany({
    where: { ...fence, ...(await withoutPrivateCustomers()), customerType: 'ORGANIZATION', vehicles: { some: {} } },
    orderBy: { fullName: 'asc' },
    take: 500,
    select: { id: true, fullName: true, customerCompany: { select: { companyName: true } } },
  });
  return companies
    .map((c: { id: string; fullName: string; customerCompany: { companyName: string } | null }) => ({ id: c.id, name: c.customerCompany?.companyName?.trim() || c.fullName }))
    .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
}

export type FleetOpened = FleetSummary & { data: FleetData; organisationId: string; company: { email: string | null; phone: string | null; altPhone: string | null; paymentTermsDays: number | null; creditLimit: number | null; onCredit: boolean; awaitingLimit: boolean }; contacts: Company['contacts'] };

/** One fleet, or null when it is not a client company the person can see. */
export async function openFleet(customerId: string, fence: Fence, reach: Reach, now: Date = new Date()): Promise<FleetOpened | null> {
  if (!customerId) return null;
  const c = (await prisma.customer.findFirst({ where: { id: customerId, ...fence, ...((await canRevealPrivate()) ? {} : { isPrivate: false }), customerType: 'ORGANIZATION' }, select: COMPANY_SELECT })) as Company | null;
  if (!c) return null;
  const data = (await loadFleetData([c.id], c.organisationId, reach)).get(c.id)!;
  return {
    ...summarise(c, data, now), data, organisationId: c.organisationId, contacts: c.contacts,
    company: { email: c.email, phone: c.phone, altPhone: c.altPhone, paymentTermsDays: c.customerCompany?.paymentTermsDays ?? null, creditLimit: c.customerCompany?.creditLimit == null ? null : Number(c.customerCompany.creditLimit), onCredit: isOnCredit('ORGANIZATION', c.customerCompany), awaitingLimit: awaitingCreditLimit('ORGANIZATION', c.customerCompany) },
  };
}
