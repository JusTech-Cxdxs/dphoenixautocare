'use server';
import { CUSTOMER_CREDIT_METHOD } from '@ejo/utils/billing';

import { canRevealPrivate, hiddenCustomerIds } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { prisma } from '@ejo/database';
import { requireUser } from './workshop';
import { allows, orgWhere, reachWhere } from '@/lib/authz/server';
import { computeMasterAnalytics, type Job } from '@/lib/master-analytics';
import { billingOf, jobCardTotals, JOB_CARD_BILLING_SELECT } from '@/lib/estimate-billing';
import { lagosYmd } from '@/lib/nigeria-calendar';
import { featureOn, moduleIsOn } from '@/lib/modules';

const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));

export async function canSeeMasterAnalytics(): Promise<boolean> {
  await requireUser();
  // The Authorization Catalogue: Administrator (organisation-wide), Workshop
  // Manager and Finance Officer (their branch), Master Admin — plus any grant
  // added on the Roles page.
  return allows('analytics.business.view');
}

const PERIODS = ['today', 'this_month', 'last_month', 'last_30', 'this_quarter', 'this_year', 'custom'] as const;
type PeriodKey = (typeof PERIODS)[number];

function periodRange(key: PeriodKey, now: Date, custom?: { from?: string; to?: string }): { from: Date; to: Date; label: string } {
  const ymd = lagosYmd(now);
  const y = Number(ymd.slice(0, 4)), m = Number(ymd.slice(5, 7));
  const at = (yy: number, mm: number) => new Date(`${yy}-${String(mm).padStart(2, '0')}-01T00:00:00+01:00`);
  const tomorrow = new Date(`${ymd}T00:00:00+01:00`); tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  if (key === 'today') return { from: new Date(`${ymd}T00:00:00+01:00`), to: tomorrow, label: 'Today' };
  if (key === 'custom' && custom?.from && /^\d{4}-\d{2}-\d{2}$/.test(custom.from)) {
    const f = new Date(`${custom.from}T00:00:00+01:00`);
    const t = custom.to && /^\d{4}-\d{2}-\d{2}$/.test(custom.to) && custom.to >= custom.from ? new Date(new Date(`${custom.to}T00:00:00+01:00`).getTime() + 86400000) : tomorrow;
    const fmt = (d: Date) => d.toLocaleDateString('en-NG', { timeZone: 'Africa/Lagos', day: 'numeric', month: 'short', year: 'numeric' });
    return { from: f, to: t, label: `${fmt(f)} – ${fmt(new Date(t.getTime() - 86400000))}` };
  }
  if (key === 'last_month') { const ly = m === 1 ? y - 1 : y, lm = m === 1 ? 12 : m - 1; return { from: at(ly, lm), to: at(y, m), label: at(ly, lm).toLocaleDateString('en-NG', { timeZone: 'Africa/Lagos', month: 'long', year: 'numeric' }) }; }
  if (key === 'last_30') return { from: new Date(+tomorrow - 30 * 86400000), to: tomorrow, label: 'Last 30 days' };
  if (key === 'this_quarter') { const qm = Math.floor((m - 1) / 3) * 3 + 1; return { from: at(y, qm), to: tomorrow, label: `Q${Math.floor((m - 1) / 3) + 1} ${y} to date` }; }
  if (key === 'this_year') return { from: at(y, 1), to: tomorrow, label: `${y} to date` };
  return { from: at(y, m), to: tomorrow, label: `${at(y, m).toLocaleDateString('en-NG', { timeZone: 'Africa/Lagos', month: 'long', year: 'numeric' })} to date` };
}

const SLIP_JOB = { slipLine: { select: { slip: { select: { jobCardId: true, vehicleServiceId: true } } } } } as const;

/** `opts.history` false: leave out the invoices from SAP before EJO (EJO's own figures only). */
export async function getMasterAnalytics(periodKey?: string, custom?: { from?: string; to?: string }, opts: { history?: boolean } = {}) {
  const reveal = await canRevealPrivate();
  if (!(await canSeeMasterAnalytics())) throw new Error('The master dashboard is for the Master Admin, Administrators, the Manager and Finance.');
  const now = new Date();
  const key = ((PERIODS as readonly string[]).includes(periodKey ?? '') ? periodKey : 'this_month') as PeriodKey;
  const { from, to, label } = periodRange(key, now, custom);
  const since = new Date(Math.min(+from - (+to - +from), +now - 100 * 86400000) - 86400000);
  // Branch-aware: a branch-scoped viewer sees exactly their branch's business.
  const reach = await reachWhere('analytics.business.view');
  const viaJob = reach.branchId ? { OR: [{ jobCard: reach }, { vehicleService: reach }] } : {};
  // Claims belong to the organisation through their customer (a claim need not have a job).
  const claimsMine = reach.branchId && typeof reach.branchId === 'string' ? viaJob : { customer: await orgWhere() };
  // Store (goods receipts, parts issued), outside purchases (EPR) and warranty
  // settlements only where they are part of this edition (lib/modules.ts):
  // otherwise not queried, and the parts cost is said plainly to be not tracked.
  const storeOn = moduleIsOn('inventory'), eprOn = featureOn('externalProcurement'), warrantyOn = moduleIsOn('warranty');
  const partsCostNote = eprOn ? null : storeOn ? 'Outside parts cost not tracked' : 'Parts cost not tracked';

  const [jcs, svs, grn, claims] = await Promise.all([
    prisma.jobCard.findMany({
      where: { ...reach, OR: [{ createdAt: { gte: since } }, { status: { notIn: ['CHECKED_OUT', 'CANCELLED', 'CLOSED'] } }, { checkedOutAt: { gte: since } }, { completedAt: { gte: since } }, { closedAt: { gte: since } }, { payments: { some: { recordedAt: { gte: since } } } }, { refunds: { some: { recordedAt: { gte: since } } } }] },
      select: { id: true, jobNumber: true, status: true, directInvoice: true, createdAt: true, completedAt: true, checkedOutAt: true, closedAt: true, customerId: true, cancellationRequests: { where: { status: 'APPROVED' }, orderBy: { decidedAt: 'desc' }, take: 1, select: { decidedAt: true } }, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, fullName: true, customerType: true } }, invoice: { select: { dueDate: true, total: true, creditNotes: { where: { status: 'APPROVED' }, select: { amount: true } } } }, estimate: { select: { discountAmount: true, vatRate: true, lineItems: { select: { type: true, amount: true, billTo: true, discountAmount: true } } } }, ...JOB_CARD_BILLING_SELECT, payments: { select: { amount: true, recordedAt: true, method: true } }, refunds: { select: { amount: true, recordedAt: true, method: true } } },
    }),
    prisma.vehicleService.findMany({
      where: { ...reach, OR: [{ createdAt: { gte: since } }, { status: { notIn: ['COLLECTED', 'CANCELLED', 'ESCALATED'] } }, { collectedAt: { gte: since } }, { completedAt: { gte: since } }, { closedAt: { gte: since } }, { payments: { some: { recordedAt: { gte: since } } } }, { refunds: { some: { recordedAt: { gte: since } } } }] },
      select: { id: true, serviceNumber: true, status: true, createdAt: true, checkedInAt: true, completedAt: true, collectedAt: true, closedAt: true, cancelledAt: true, customerId: true, customer: { select: { id: true, title: true, isPrivate: true, privateNumber: true, customerType: true, fullName: true } }, serviceEstimate: { select: { lineItems: { select: { type: true, amount: true } } } }, payments: { select: { amount: true, recordedAt: true, method: true } }, refunds: { select: { amount: true, recordedAt: true, method: true } } },
    }),
    storeOn ? prisma.goodsReceiptLine.findMany({ where: { goodsReceipt: { ...reach, receivedAt: { gte: since } } }, select: { totalCost: true, goodsReceipt: { select: { receivedAt: true } } } }) : [],
    warrantyOn ? prisma.warrantyClaim.findMany({ where: { ...claimsMine, settledAt: { gte: since } }, select: { settledAt: true, settledAmount: true } }) : [],
  ]);

  // Parts and sublet cost of EXACTLY the jobs loaded above — whenever the parts
  // were issued (a job opened months ago still carries all of its cost) and
  // nothing for jobs outside the window.
  const jcIds = jcs.map((j: { id: string }) => j.id);
  const svIds = svs.map((v: { id: string }) => v.id);
  const ofLoadedJobs = { OR: [{ jobCardId: { in: jcIds } }, { vehicleServiceId: { in: svIds } }] };
  const [qty, batch, serial, eprs] = jcIds.length + svIds.length === 0 ? [[], [], [], []] as const : await Promise.all([
    storeOn ? prisma.partQuantityConsumption.findMany({ where: { slipLine: { slip: ofLoadedJobs } }, select: { quantityTaken: true, goodsReceiptLine: { select: { unitCost: true } }, ...SLIP_JOB } }) : [],
    storeOn ? prisma.partBatchConsumption.findMany({ where: { slipLine: { slip: ofLoadedJobs } }, select: { quantityTaken: true, batch: { select: { goodsReceiptLine: { select: { unitCost: true } } } }, ...SLIP_JOB } }) : [],
    storeOn ? prisma.partSerial.findMany({ where: { issuedToSlipLine: { slip: ofLoadedJobs } }, select: { goodsReceiptLine: { select: { unitCost: true } }, issuedToSlipLine: { select: { slip: { select: { jobCardId: true, vehicleServiceId: true } } } } } }) : [],
    eprOn ? prisma.externalProcurementRequest.findMany({ where: { jobCardId: { in: jcIds }, disbursedAmount: { not: null } }, select: { jobCardId: true, disbursedAmount: true } }) : [],
  ]);

  // Parts cost per job (actual goods-receipt cost), and issues with no cost.
  const cost = new Map<string, number>();
  const uncosted = new Map<string, number>();
  const add = (job: { jobCardId: string | null; vehicleServiceId: string | null } | undefined | null, qtyTaken: number, unitCost: unknown) => {
    const k = job?.jobCardId ? `JC:${job.jobCardId}` : job?.vehicleServiceId ? `SV:${job.vehicleServiceId}` : null;
    if (!k) return;
    if (unitCost === null || unitCost === undefined) uncosted.set(k, (uncosted.get(k) ?? 0) + 1);
    else cost.set(k, (cost.get(k) ?? 0) + qtyTaken * Number(unitCost));
  };
  for (const q of qty) add(q.slipLine.slip, Number(q.quantityTaken), q.goodsReceiptLine?.unitCost);
  for (const b of batch) add(b.slipLine.slip, Number(b.quantityTaken), b.batch.goodsReceiptLine?.unitCost);
  for (const s of serial) add(s.issuedToSlipLine?.slip, 1, s.goodsReceiptLine?.unitCost);
  const sublet = new Map<string, number>();
  for (const e of eprs) sublet.set(e.jobCardId, (sublet.get(e.jobCardId) ?? 0) + num(e.disbursedAmount));

  const jcCancelled = (j: { status: string; completedAt: Date | null; cancellationRequests: { decidedAt: Date | null }[] }) => {
    if (j.status === 'CANCELLED') return true;
    const c = j.cancellationRequests[0]?.decidedAt;
    return Boolean(c && (!j.completedAt || +new Date(c) > +new Date(j.completedAt)));
  };
  const pay = (xs: { amount: unknown; recordedAt: Date; method: string }[]) => xs.map((p) => ({ at: p.recordedAt, amount: num(p.amount), credit: p.method === CUSTOMER_CREDIT_METHOD }));
  const jobs: Job[] = [
    ...jcs.map((j: (typeof jcs)[number]) => ({
      kind: 'JC' as const, id: j.id, number: j.jobNumber, customer: customerName(j.customer, reveal), customerId: j.customerId, status: j.status, openedAt: j.createdAt, direct: j.directInvoice,
      // A cancelled hand-back (latest approved cancellation after its last
      // completion — even if it was later "checked out" to return the car)
      // earns nothing and owes nothing; its payments / refunds still count
      // as cash movements.
      finishedAt: jcCancelled(j) ? null : j.completedAt ?? j.checkedOutAt ?? j.closedAt ?? null,
      cancelled: jcCancelled(j),
      lines: (j.estimate?.lineItems ?? []).map((l: { type: string; amount: unknown; billTo: string }) => ({ type: l.type, amount: num(l.amount), billTo: l.billTo })),
      partsCost: cost.get(`JC:${j.id}`) ?? 0, partsIssuedWithoutCost: uncosted.get(`JC:${j.id}`) ?? 0, subletCost: sublet.get(j.id) ?? 0,
      payments: pay(j.payments), refunds: pay(j.refunds),
      organisation: j.customer.customerType === 'ORGANIZATION', dueDate: j.invoice?.dueDate ?? null,
      // Invoiced: owed by the one balance rule (the invoice's total less its approved credit notes, as Owed reads it).
      invoice: j.invoice ? { total: num(j.invoice.total), credited: j.invoice.creditNotes.reduce((s: number, c: { amount: unknown }) => s + num(c.amount), 0) } : null,
      // Not invoiced yet: the job's real total, discounts and VAT included (the one shared calculation).
      billed: jobCardTotals(j.estimate, billingOf(j)).total,
    })),
    // Escalated services moved to a Job Card — counted there, not twice.
    ...svs.filter((v: (typeof svs)[number]) => v.status !== 'ESCALATED').map((v: (typeof svs)[number]) => ({
      kind: 'SV' as const, id: v.id, number: v.serviceNumber, customer: customerName(v.customer, reveal), customerId: v.customerId, status: v.status,
      // A booking is not open work until the vehicle is actually received.
      openedAt: v.checkedInAt ?? v.createdAt,
      finishedAt: v.status === 'CANCELLED' || v.cancelledAt ? null : v.completedAt ?? v.collectedAt ?? v.closedAt ?? null,
      cancelled: v.status === 'CANCELLED' || Boolean(v.cancelledAt),
      lines: (v.serviceEstimate?.lineItems ?? []).map((l: { type: string; amount: unknown }) => ({ type: l.type, amount: num(l.amount), billTo: 'CUSTOMER' })),
      partsCost: cost.get(`SV:${v.id}`) ?? 0, partsIssuedWithoutCost: uncosted.get(`SV:${v.id}`) ?? 0, subletCost: 0,
      payments: pay(v.payments), refunds: pay(v.refunds),
    })),
  ];
  const analytics = computeMasterAnalytics({
    jobs,
    purchases: grn.map((g: (typeof grn)[number]) => ({ at: g.goodsReceipt.receivedAt, cost: num(g.totalCost) })),
    settlements: claims.map((c: (typeof claims)[number]) => ({ at: c.settledAt as Date, amount: num(c.settledAmount) })),
    from, to, now,
  });
  // Invoices from SAP (or, with no SAP link, from the previous system through Data Exchange) before EJO 100 (v-A3): read-only history, reported beside EJO's own figures (never mixed into
  // sales, margins or projections, which are EJO's) and added to the top customers, marked.
  const day = (d: Date) => new Date(`${lagosYmd(d)}T00:00:00.000Z`);
  const prevFrom = new Date(+from - (+to - +from));
  const fence = await orgWhere();
  const withHistory = opts.history !== false;
  const sapRows = fence.organisationId && withHistory
    ? await prisma.historicalInvoice.groupBy({
        by: ['customerId'],
        where: { organisationId: fence.organisationId, voidedAt: null, invoiceDate: { gte: day(from), lt: day(to) }, ...(reach.branchId ? { branchId: reach.branchId } : {}) },
        _sum: { amount: true }, _count: { _all: true },
      })
    : [];
  const sapPrev = fence.organisationId && withHistory
    ? await prisma.historicalInvoice.aggregate({ where: { organisationId: fence.organisationId, voidedAt: null, invoiceDate: { gte: day(prevFrom), lt: day(from) }, ...(reach.branchId ? { branchId: reach.branchId } : {}) }, _sum: { amount: true } })
    : null;
  const sapTotal = sapRows.reduce((t, r) => t + num(r._sum.amount), 0);
  const sapHistory = { invoices: sapRows.reduce((t, r) => t + r._count._all, 0), amount: Math.round(sapTotal * 100) / 100, previous: Math.round(num(sapPrev?._sum.amount) * 100) / 100 };
  // The biggest-customers list leaves private customers out for anyone who may not find them (their money still counts in the totals).
  const hiddenIds = new Set(await hiddenCustomerIds(fence.organisationId ?? null));
  let topCustomers: { id: string | null; name: string; value: number; fromSap?: number }[] = analytics.diagnostic.topCustomers.filter((c) => !c.id || !hiddenIds.has(c.id));
  if (sapRows.length) {
    const by = new Map(topCustomers.map((c) => [c.id ?? c.name, { ...c, fromSap: 0 }]));
    const names = new Map((await prisma.customer.findMany({ where: { id: { in: sapRows.map((r) => r.customerId) } }, select: { id: true, fullName: true } })).map((c) => [c.id, c.fullName]));
    for (const r of sapRows) {
      const amount = num(r._sum.amount);
      const e = by.get(r.customerId) ?? { id: r.customerId, name: names.get(r.customerId) ?? 'Customer', value: 0, fromSap: 0 };
      e.value = Math.round((e.value + amount) * 100) / 100; e.fromSap = Math.round((e.fromSap + amount) * 100) / 100;
      by.set(r.customerId, e);
    }
    topCustomers = [...by.values()].filter((c) => !c.id || !hiddenIds.has(c.id)).sort((a, b) => b.value - a.value).slice(0, 8);
  }
  return { ...analytics, diagnostic: { ...analytics.diagnostic, topCustomers }, sapHistory, partsCostNote, periodKey: key, periodLabel: label };
}
