/**
 * The daily demo pulse — a working day at the Victoria Island Workshop,
 * dated today (Lagos), added at most once per Lagos day to the demo
 * organisation, so the demo looks alive whenever someone signs in (the
 * workshop demo, lib/workshop/demo, is the seven months before):
 *
 *   Workshop   3 vehicles checked in this morning (1 on Saturday), two
 *              accepted by their supervisor; earlier pulse job cards move on
 *              one safe step a day — the technician accepts and writes the
 *              estimate, the supervisor approves it two days later — and wait
 *              there for the demo Manager's approval; one nobody moved for a
 *              week is cancelled (the customer did not come back)
 *   Services   one service Job Card (Service ticked) checked in today, and a
 *              service booked for the next working day (an appointment)
 *   Security   two visitors expected today (one in by now), earlier ones
 *              signed out
 *   Schedule   the morning workshop meeting (weekdays)
 *   Support    two new requests from demo customers with the automatic
 *              acknowledgement; yesterday's answered; a week-old one resolved
 *   Broadcast  on Mondays, "This week in the workshop" (never emailed)
 *
 * Never money: nothing here writes a payment, an invoice or a refund, and
 * nothing is ever emailed.
 *
 * Only for an organisation marked as a demo (organisations.isDemo) that has
 * its workshop demo loaded, and only while DEMO_DAILY_ACTIVITY is not "off".
 * Once a day: the run's first write, inside its one transaction, claims the
 * day's marker row in demo_records (model DemoPulse, "<org>:<YYYY-MM-DD>",
 * unique). A second run — another server at the same moment, or later the
 * same day — finds it taken and adds nothing; a failed run rolls the claim
 * back with everything else, so the next try runs again. A fresh demo load
 * claims its own day (today is already in the story).
 *
 * Every record it makes is listed in demo_records, so a reset removes it with
 * the rest of the demo. Called by the deploy (scripts/demo-ensure.ts), the
 * daily 07:00 UTC job (app/api/cron/pricing-alerts) and lazily after a
 * dashboard is shown (ensureDemoPulse: never blocks or fails the page).
 */
import { randomUUID } from 'node:crypto';
import { Prisma, prisma, setAuditActor } from '@ejo/database';
import { DEMO_CUSTOMERS, DEMO_STAFF } from './people';
import { REAL_ORG_SLUG } from './organisation';
import { loadServiceTracking } from '../vehicle-service-cycle';
import { COMMERCIAL_COMPLAINTS, JOB_LINES, PASSENGER_COMPLAINTS, SERVICE_TEXTS } from '../workshop/demo/catalogue';
import { Numbers, demoWorkshopBranch, highestInUse } from '../workshop/demo/load';
import {
  PULSE_AGENT_REPLY, PULSE_AGE_OUT_DAYS, PULSE_AI_ACK, PULSE_JOB, PULSE_MODEL, PULSE_SERVICE, PULSE_TICKET, PULSE_TICKETS, PULSE_VISIT, PULSE_VISITORS,
  dayRandom, happenedAt, lagosAt, nextWorkingDay, pulseDay, pulseDayId, pulseEnabled,
} from './pulse-core';

type Tx = Prisma.TransactionClient;
export type PulseResult = { ran: boolean; reason: 'added' | 'already' | 'off' | 'not-demo' | 'not-loaded'; dayKey: string; counts: Record<string, number> };

const DAY = 86_400_000;
const staff = (prefix: string) => DEMO_STAFF.find((s) => s.email.startsWith(`${prefix}@`))!.email;
const OPEN_JOB = ['CHECKED_IN', 'AWAITING_CUSTOMER_APPROVAL', 'IN_PROGRESS', 'AWAITING_PARTS', 'QUALITY_CHECK', 'COMPLETED', 'READY_FOR_COLLECTION'] as const;
const OPEN_SERVICE = ['SCHEDULED', 'CHECKED_IN', 'IN_SERVICE', 'COMPLETED', 'READY_FOR_COLLECTION'] as const;

/** Whether the pulse already ran (or the demo was loaded) on this Lagos day. */
export async function pulseRanOn(organisationId: string, dayKey: string): Promise<boolean> {
  return Boolean(await prisma.demoRecord.findUnique({ where: { model_recordId: { model: PULSE_MODEL, recordId: pulseDayId(organisationId, dayKey) } }, select: { id: true } }));
}

/**
 * A vehicle the Service Tracker shows as due soon or overdue is the front
 * desk's to remind, so the demo's own daily check-ins never keep one in the
 * workshop: any still only checked in is closed off (the customer did not
 * come back), and the tracker offers its reminder again. Only the pulse's own
 * job cards are touched, only while checked in, each with its approved
 * cancellation and audit entries, listed in demo_records. Returns how many.
 */
export async function releaseDueVehicles(organisationId: string, now: Date = new Date()): Promise<number> {
  const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { isDemo: true, slug: true } });
  if (!org?.isDemo || org.slug === REAL_ORG_SLUG) return 0;
  const workshop = await demoWorkshopBranch(organisationId);
  if (!workshop) return 0;
  const due = new Set((await loadServiceTracking({ branchId: workshop.id })).filter((t) => t.status !== 'ON_TRACK').map((t) => t.vehicleId));
  if (!due.size) return 0;
  const pulseJobs = (await prisma.demoRecord.findMany({ where: { organisationId, model: PULSE_JOB }, select: { recordId: true } })).map((r) => r.recordId);
  const held = await prisma.jobCard.findMany({ where: { id: { in: pulseJobs }, status: 'CHECKED_IN', vehicleId: { in: [...due] } }, select: { id: true } });
  if (!held.length) return 0;
  const people = new Map((await prisma.user.findMany({ where: { organisationId, email: { in: [staff('frontdesk'), staff('manager')] } }, select: { id: true, email: true } })).map((u) => [u.email, u.id]));
  const frontdesk = people.get(staff('frontdesk'));
  const manager = people.get(staff('manager'));
  if (!frontdesk || !manager) return 0;
  setAuditActor(null, 'demo:pulse', organisationId);
  let released = 0;
  await prisma.$transaction(async (tx) => {
    const registry: { organisationId: string; model: string; recordId: string }[] = [];
    for (const j of held) {
      if ((await tx.jobCard.updateMany({ where: { id: j.id, status: 'CHECKED_IN' }, data: { status: 'CANCELLED' } })).count !== 1) continue;
      const requestId = randomUUID();
      await tx.cancellationRequest.create({ data: { id: requestId, jobCardId: j.id, reason: 'The customer did not come back to approve the work.', requestedById: frontdesk, requestedAt: now, status: 'APPROVED', decidedById: manager, decidedAt: now, decisionNotes: 'Closed off; the customer can book again.', createdAt: now } });
      const audits = [randomUUID(), randomUUID()];
      await tx.auditLog.createMany({ data: [
        { id: audits[0]!, organisationId, userId: frontdesk, action: 'cancellation.requested', entityType: 'JobCard', entityId: j.id, createdAt: now },
        { id: audits[1]!, organisationId, userId: manager, action: 'cancellation.approved', entityType: 'JobCard', entityId: j.id, createdAt: now },
      ] });
      registry.push({ organisationId, model: 'CancellationRequest', recordId: requestId }, ...audits.map((id) => ({ organisationId, model: 'AuditLog', recordId: id })));
      released += 1;
    }
    if (registry.length) await tx.demoRecord.createMany({ data: registry });
  }, { timeout: 60_000, maxWait: 20_000 });
  return released;
}

/** Adds today's working day to one demo organisation, once per Lagos day. Throws only on a database failure (then nothing is left half-written). */
export async function runDemoPulse(organisationId: string, now: Date = new Date(), env: Record<string, string | undefined> = process.env): Promise<PulseResult> {
  const day = pulseDay(now);
  const result = (reason: PulseResult['reason'], counts: Record<string, number> = {}): PulseResult => ({ ran: reason === 'added', reason, dayKey: day.dayKey, counts });
  if (!pulseEnabled(env)) return result('off');
  const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { isDemo: true, slug: true } });
  if (!org?.isDemo || org.slug === REAL_ORG_SLUG) return result('not-demo');
  if (await pulseRanOn(organisationId, day.dayKey)) return result('already');
  if (!(await prisma.demoRecord.count({ where: { organisationId, model: 'JobCard' } }))) return result('not-loaded');
  const workshop = await demoWorkshopBranch(organisationId);
  if (!workshop) return result('not-loaded');
  const people = new Map((await prisma.user.findMany({ where: { organisationId, email: { in: DEMO_STAFF.map((s) => s.email) } }, select: { id: true, email: true } })).map((u) => [u.email, u.id]));
  const by = (email: string) => { const id = people.get(email); if (!id) throw new Error(`Demo pulse: no demo person ${email}`); return id; };
  const dept = (slug: string) => workshop.departments.find((d) => d.slug === slug)?.id ?? null;
  setAuditActor(null, 'demo:pulse', organisationId);

  // Earlier check-ins holding a vehicle that is now due go first (releaseDueVehicles).
  await releaseDueVehicles(organisationId, now).catch((e) => console.error('Demo pulse: releasing due vehicles failed:', e instanceof Error ? e.message : e));
  // What is free to come in today: demo vehicles with no open job card or
  // service, and never one the Service Tracker shows as due soon or overdue:
  // those stay out so the front desk always has someone to remind.
  const reserved = (await loadServiceTracking({ branchId: workshop.id }).catch(() => [])).filter((t) => t.status !== 'ON_TRACK').map((t) => t.vehicleId);
  const vehicles = await prisma.customerVehicle.findMany({
    where: { externalSource: 'EJO-DEMO', id: { notIn: reserved }, customer: { organisationId, isActive: true }, jobCards: { none: { status: { in: [...OPEN_JOB] } } }, vehicleServices: { none: { status: { in: [...OPEN_SERVICE] } } } },
    orderBy: { id: 'asc' }, select: { id: true, customerId: true, vehicleType: true, mileage: true, make: true, model: true, plateNumber: true },
  });
  const rnd = dayRandom(day.dayKey, organisationId);
  const take = <T,>(xs: T[], n: number): T[] => { const pool = [...xs]; const out: T[] = []; while (out.length < n && pool.length) out.push(pool.splice(Math.floor(rnd() * pool.length), 1)[0]!); return out; };
  const chosen = take(vehicles, day.jobCards + day.servicesToday + day.servicesBooked);
  const numbers = new Numbers(highestInUse);
  const counts: Record<string, number> = {};
  const add = (k: string, n = 1) => { counts[k] = (counts[k] ?? 0) + n; };
  const frontdesk = by(staff('frontdesk'));
  const manager = by(staff('manager'));
  const care = by(staff('care'));

  // Numbers are worked out before the transaction (reads only); the writes are all in it.
  // Today's check-ins: repairs, then the services (a Job Card with Service ticked); the bookings are for the next working day.
  const arrivals = day.jobCards + day.servicesToday;
  const jobPlans = await Promise.all(chosen.slice(0, arrivals).map(async (v, i) => ({ v, at: happenedAt(day.dayKey, now, i, arrivals), service: i >= day.jobCards, number: '' })));
  for (const p of jobPlans) p.number = await numbers.take('JC', p.at);
  const bookingPlans: { v: (typeof chosen)[number]; at: Date; number: string }[] = [];
  for (const [i, v] of chosen.slice(arrivals).entries()) bookingPlans.push({ v, at: lagosAt(nextWorkingDay(day.dayKey), 8 + (i % 3), 30), number: await numbers.take('APT', now) });
  const visitorPlans = await Promise.all(PULSE_VISITORS.slice(0, day.visitors).map(async (t, i) => {
    const expectedAt = lagosAt(day.dayKey, t.hh, t.mm);
    const checkedIn = expectedAt.getTime() + 5 * 60_000 <= now.getTime();
    return { t, i, expectedAt, checkedIn };
  }));
  const visitNumbers: { visit: string; pass: string | null }[] = [];
  for (const v of visitorPlans) visitNumbers.push({ visit: await numbers.take('VIS', now), pass: v.checkedIn ? await numbers.take('VP', now) : null });
  const ticketCustomers = await prisma.customer.findMany({ where: { organisationId, externalSource: 'EJO-DEMO', isActive: true }, orderBy: { id: 'asc' }, select: { id: true, fullName: true, email: true, phone: true } });
  const ticketPlans: { c: (typeof ticketCustomers)[number]; t: (typeof PULSE_TICKETS)[number]; at: Date; number: string }[] = [];
  for (let i = 0; i < day.tickets; i += 1) {
    const portal = DEMO_CUSTOMERS[Math.floor(rnd() * DEMO_CUSTOMERS.length)]!;
    const c = (i === 0 ? ticketCustomers.find((x) => x.email === portal.email) : null) ?? take(ticketCustomers, 1)[0];
    if (!c) continue;
    const at = happenedAt(day.dayKey, now, i, day.tickets);
    ticketPlans.push({ c, t: PULSE_TICKETS[Math.floor(rnd() * PULSE_TICKETS.length)]!, at, number: await numbers.take('SUP', at) });
  }
  const meetingNumber = day.meeting ? await numbers.take('APT', now) : null;
  const broadcastNumber = day.broadcast ? await numbers.take('BC', now) : null;
  const queue = await prisma.supportQueue.findFirst({ where: { organisationId, isDefault: true }, select: { id: true } }) ?? await prisma.supportQueue.findFirst({ where: { organisationId }, select: { id: true } });
  const room = await prisma.meetingRoom.findFirst({ where: { branchId: workshop.id, isActive: true }, orderBy: { name: 'asc' }, select: { id: true } });

  // Earlier pulse records to move on (the ones the pulse itself made, before today).
  const earlier = async (model: string) => (await prisma.demoRecord.findMany({ where: { organisationId, model }, select: { recordId: true } })).map((r) => r.recordId);
  const todayStart = lagosAt(day.dayKey, 0);
  const [oldJobIds, oldVisitIds, oldTicketIds] = await Promise.all([earlier(PULSE_JOB), earlier(PULSE_VISIT), earlier(PULSE_TICKET)]);
  const [oldJobs, oldVisits, oldTickets] = await Promise.all([
    prisma.jobCard.findMany({ where: { id: { in: oldJobIds }, createdAt: { lt: todayStart }, status: 'CHECKED_IN' }, select: { id: true, createdAt: true, isService: true, technicianAcceptanceStatus: true, assignedTechnicianId: true, supervisorId: true, departmentId: true, mileageAtCheckIn: true, vehicle: { select: { vehicleType: true } }, estimate: { select: { id: true, status: true } } } }),
    prisma.visit.findMany({ where: { id: { in: oldVisitIds }, expectedAt: { lt: todayStart }, status: { in: ['EXPECTED', 'CHECKED_IN'] } }, select: { id: true, status: true, expectedAt: true, checkedInAt: true, expectedDurationMinutes: true, passNumber: true } }),
    prisma.supportTicket.findMany({ where: { id: { in: oldTicketIds }, createdAt: { lt: todayStart }, status: { in: ['OPEN', 'WAITING_ON_CUSTOMER'] } }, select: { id: true, status: true, createdAt: true, firstResponseAt: true } }),
  ]);
  const passNumbers = new Map<string, string>();
  for (const v of oldVisits) if (!v.passNumber) passNumbers.set(v.id, await numbers.take('VP', v.expectedAt!));

  const registry: { model: string; recordId: string }[] = [];
  const reg = (model: string, id: string) => { registry.push({ model, recordId: id }); return id; };
  const audits: Prisma.AuditLogCreateManyInput[] = [];
  const audit = (userId: string, action: string, entityType: string, entityId: string, at: Date, metadata?: Record<string, unknown>) => audits.push({ id: reg('AuditLog', randomUUID()), organisationId, userId, action, entityType, entityId, metadata: metadata as Prisma.InputJsonValue | undefined, createdAt: at });

  try {
    await prisma.$transaction(async (tx: Tx) => {
      // The claim first: a second run finds the row taken (unique) and stops here.
      await tx.demoRecord.create({ data: { organisationId, model: PULSE_MODEL, recordId: pulseDayId(organisationId, day.dayKey) } });

      // ── Today's check-ins ──
      for (const [i, p] of jobPlans.entries()) {
        const commercial = p.v.vehicleType === 'COMMERCIAL';
        const service = p.service || rnd() < 0.25;
        const row = (commercial ? COMMERCIAL_COMPLAINTS : PASSENGER_COMPLAINTS)[Math.floor(rnd() * 10)]!;
        const complaint = service ? SERVICE_TEXTS[Math.floor(rnd() * SERVICE_TEXTS.length)]! : row[0];
        const sup = by(staff(commercial ? 'supervisor.fleet' : 'supervisor.cars'));
        const tech = by(staff(commercial ? 'tech.3' : i % 2 ? 'tech.2' : 'tech.1'));
        const accepted = i < 2 && p.at.getTime() + 40 * 60_000 <= now.getTime();
        const id = reg('JobCard', randomUUID());
        await tx.jobCard.create({ data: {
          id, jobNumber: p.number, branchId: workshop.id, customerId: p.v.customerId, vehicleId: p.v.id, departmentId: dept(commercial ? 'workshop-commercial' : 'workshop-passenger'), complaint, isService: service, mileageAtCheckIn: (p.v.mileage ?? 0) + 400 + Math.floor(rnd() * 2_000),
          assignedTechnicianId: tech, technicianAcceptanceStatus: 'PENDING', supervisorId: sup, createdById: frontdesk, status: 'CHECKED_IN', notes: service ? null : `Customer reports: ${row[0].toLowerCase()}.`,
          approvalStatus: accepted ? 'APPROVED' : 'PENDING', approvedById: accepted ? sup : null, approvedAt: accepted ? new Date(p.at.getTime() + 35 * 60_000) : null, createdAt: p.at,
          complaints: { create: [{ id: reg('JobCardComplaint', randomUUID()), sequenceNumber: 1, description: complaint, createdAt: p.at }] },
        } });
        registry.push({ model: service ? PULSE_SERVICE : PULSE_JOB, recordId: id });
        if (service) registry.push({ model: PULSE_JOB, recordId: id });
        audit(frontdesk, 'job_card.created', 'JobCard', id, p.at, { jobNumber: p.number, isService: service });
        if (accepted) audit(sup, 'job_card.approved', 'JobCard', id, new Date(p.at.getTime() + 35 * 60_000), { jobNumber: p.number });
        add(p.service ? 'servicesToday' : 'jobCards');
      }
      // A service booked for the next working day: on the calendar, with the customer's vehicle.
      for (const p of bookingPlans) {
        const id = reg('Appointment', randomUUID());
        const vehicle = [p.v.make, p.v.model, p.v.plateNumber].filter(Boolean).join(' ');
        await tx.appointment.create({ data: {
          id, appointmentNumber: p.number, branchId: workshop.id, status: 'SCHEDULED', title: `Service booking: ${vehicle}`, agenda: 'Booked by the front desk; open a Job Card with Service ticked when the vehicle arrives.',
          ownerId: frontdesk, createdById: frontdesk, startsAt: p.at, endsAt: new Date(p.at.getTime() + 60 * 60_000), location: 'Front desk', createdAt: new Date(Math.min(now.getTime(), lagosAt(day.dayKey, 11, 0).getTime())),
        } });
        add('servicesBooked');
      }

      // ── Earlier pulse job cards move on one safe step ──
      for (const j of oldJobs) {
        const ageDays = (now.getTime() - j.createdAt.getTime()) / DAY;
        const at = happenedAt(day.dayKey, now, 0, 3);
        if (ageDays >= PULSE_AGE_OUT_DAYS && (!j.estimate || ['DRAFT', 'SUBMITTED', 'APPROVED'].includes(j.estimate.status))) {
          // Compare-and-set: only a job card still checked in is cancelled (someone may have moved it today).
          if ((await tx.jobCard.updateMany({ where: { id: j.id, status: 'CHECKED_IN' }, data: { status: 'CANCELLED' } })).count !== 1) continue;
          await tx.cancellationRequest.create({ data: { id: reg('CancellationRequest', randomUUID()), jobCardId: j.id, reason: 'The customer did not come back to approve the work within the week.', requestedById: frontdesk, requestedAt: at, status: 'APPROVED', decidedById: manager, decidedAt: new Date(at.getTime() + 20 * 60_000), decisionNotes: 'Closed off; the customer can book again.', createdAt: at } });
          audit(frontdesk, 'cancellation.requested', 'JobCard', j.id, at); audit(manager, 'cancellation.approved', 'JobCard', j.id, new Date(at.getTime() + 20 * 60_000));
          add('cancelled');
          continue;
        }
        if (j.technicianAcceptanceStatus !== 'ACCEPTED' && j.assignedTechnicianId) {
          const kind = j.vehicle.vehicleType === 'COMMERCIAL' ? COMMERCIAL_COMPLAINTS[Math.floor(rnd() * 10)]! : PASSENGER_COMPLAINTS[Math.floor(rnd() * 10)]!;
          const lines = j.isService ? JOB_LINES[j.vehicle.vehicleType === 'COMMERCIAL' ? 'service-diesel' : 'service']! : JOB_LINES[kind[2]] ?? JOB_LINES.service!;
          const accepted = await tx.jobCard.updateMany({ where: { id: j.id, status: 'CHECKED_IN', technicianAcceptanceStatus: { not: 'ACCEPTED' }, estimate: null }, data: { technicianAcceptanceStatus: 'ACCEPTED', technicianRespondedAt: at, diagnosis: j.isService ? 'Service per schedule; no further faults found on the check.' : kind[1], approvalStatus: 'APPROVED', approvedById: j.supervisorId, approvedAt: j.createdAt } });
          if (accepted.count !== 1) continue;
          const estimateId = reg('Estimate', randomUUID());
          await tx.estimate.create({ data: {
            id: estimateId, jobCardId: j.id, status: 'SUBMITTED', submittedAt: new Date(at.getTime() + 60 * 60_000), createdById: j.assignedTechnicianId, createdAt: at,
            lineItems: { create: lines.map((l) => ({ id: reg('EstimateLineItem', randomUUID()), type: l.type, description: l.description, quantity: l.qty ?? 1, unitPrice: l.price, amount: (l.qty ?? 1) * l.price, unitOfMeasure: l.uom ?? null, enteredById: j.assignedTechnicianId!, createdAt: at })) },
          } });
          audit(j.assignedTechnicianId, 'assignment.accepted', 'JobCard', j.id, at); audit(j.assignedTechnicianId, 'estimate.submitted', 'JobCard', j.id, new Date(at.getTime() + 60 * 60_000));
          add('estimatesWritten');
        } else if (j.estimate?.status === 'SUBMITTED' && ageDays >= 2 && j.supervisorId) {
          if ((await tx.estimate.updateMany({ where: { id: j.estimate.id, status: 'SUBMITTED' }, data: { status: 'APPROVED', approvedAt: at, approvedById: j.supervisorId } })).count !== 1) continue;
          audit(j.supervisorId, 'estimate.approved', 'JobCard', j.id, at);
          add('estimatesApproved');
        }
      }
      // ── Security ──
      const gate = by(staff('gate'));
      for (const [k, p] of visitorPlans.entries()) {
        const id = reg('Visit', randomUUID());
        const host = by(staff(p.i === 0 ? 'supervisor.fleet' : 'manager'));
        await tx.visit.create({ data: {
          id, visitNumber: visitNumbers[k]!.visit, passNumber: visitNumbers[k]!.pass, branchId: workshop.id, status: p.checkedIn ? 'CHECKED_IN' : 'EXPECTED', visitorName: p.t.name, company: p.t.company || null, phone: `0800 000 07${String(10 + p.i)}`,
          vehicleType: p.t.vehicle, vehiclePlate: p.t.vehicle === 'ON_FOOT' ? null : `EKY ${700 + p.i} DM`, purpose: p.t.purpose, hostUserId: host, expectedAt: p.expectedAt, expectedDurationMinutes: p.t.minutes, registeredById: frontdesk,
          receivedAt: p.checkedIn ? new Date(p.expectedAt.getTime() + 5 * 60_000) : null, receivedById: p.checkedIn ? gate : null, checkedInAt: p.checkedIn ? new Date(p.expectedAt.getTime() + 5 * 60_000) : null, checkedInById: p.checkedIn ? gate : null, createdAt: new Date(Math.min(now.getTime(), p.expectedAt.getTime()) - 3 * 3_600_000),
        } });
        registry.push({ model: PULSE_VISIT, recordId: id });
        add('visitors');
      }
      for (const v of oldVisits) {
        const inAt = v.checkedInAt ?? new Date(v.expectedAt!.getTime() + 5 * 60_000);
        const out = await tx.visit.updateMany({ where: { id: v.id, status: v.status }, data: { status: 'CHECKED_OUT', passNumber: v.passNumber ?? passNumbers.get(v.id) ?? null, receivedAt: inAt, receivedById: gate, checkedInAt: inAt, checkedInById: gate, checkedOutAt: new Date(inAt.getTime() + v.expectedDurationMinutes * 60_000), checkedOutById: gate } });
        if (out.count === 1) add('visitorsOut');
      }

      // ── Schedule ──
      if (meetingNumber) {
        const startsAt = lagosAt(day.dayKey, 8, 15); const endsAt = lagosAt(day.dayKey, 8, 45);
        const id = reg('Appointment', randomUUID());
        await tx.appointment.create({ data: {
          id, appointmentNumber: meetingNumber, branchId: workshop.id, status: endsAt <= now ? 'COMPLETED' : 'SCHEDULED', title: 'Morning workshop meeting', agenda: 'Yesterday’s carry-overs, today’s check-ins, parts waiting, approvals.', ownerId: manager, createdById: manager, startsAt, endsAt,
          roomId: room?.id ?? null, location: room ? null : 'Workshop office', completedAt: endsAt <= now ? endsAt : null, createdAt: new Date(startsAt.getTime() - DAY),
          participants: { create: ['supervisor.cars', 'supervisor.fleet', 'finance', 'frontdesk'].map((k) => ({ id: reg('AppointmentParticipant', randomUUID()), userId: by(staff(k)) })) },
        } });
        add('meetings');
      }

      // ── Support ──
      for (const p of ticketPlans) {
        const id = reg('SupportTicket', randomUUID());
        const portal = Boolean(p.c.email);
        await tx.supportTicket.create({ data: {
          id, organisationId, branchId: workshop.id, number: p.number, channel: portal ? 'CUSTOMER_PORTAL' : 'WEBSITE', customerId: p.c.id, contactName: p.c.fullName, contactPhone: p.c.phone, contactEmail: p.c.email, subject: p.t.subject, summary: p.t.summary,
          status: 'OPEN', priority: p.t.priority, queueId: queue?.id ?? null, senderKind: portal ? 'customer' : 'public', lastCustomerAt: p.at, dueFirstResponseAt: new Date(p.at.getTime() + 4 * 3_600_000), dueResolutionAt: new Date(p.at.getTime() + 48 * 3_600_000), tags: ['demo'], createdAt: p.at,
          replies: { create: [{ id: reg('SupportReply', randomUUID()), body: PULSE_AI_ACK, kind: 'AI', aiDrafted: true, createdAt: new Date(p.at.getTime() + 60_000) }] },
        } });
        registry.push({ model: PULSE_TICKET, recordId: id });
        add('tickets');
      }
      for (const t of oldTickets) {
        const at = happenedAt(day.dayKey, now, 2, 3);
        if ((now.getTime() - t.createdAt.getTime()) / DAY >= PULSE_AGE_OUT_DAYS) { if ((await tx.supportTicket.updateMany({ where: { id: t.id, status: t.status }, data: { status: 'RESOLVED', resolvedAt: at } })).count === 1) add('ticketsResolved'); continue; }
        if (t.status === 'OPEN' && !t.firstResponseAt) {
          if ((await tx.supportTicket.updateMany({ where: { id: t.id, status: 'OPEN', firstResponseAt: null }, data: { status: 'WAITING_ON_CUSTOMER', firstResponseAt: at, lastAgentAt: at, assignedToId: care, pendingSince: at } })).count !== 1) continue;
          await tx.supportReply.create({ data: { id: reg('SupportReply', randomUUID()), ticketId: t.id, authorUserId: care, body: PULSE_AGENT_REPLY, kind: 'AGENT', createdAt: at } });
          add('ticketsAnswered');
        }
      }

      // ── Monday's notice (never emailed) ──
      if (broadcastNumber) {
        const open = await tx.jobCard.count({ where: { branchId: workshop.id, status: { in: [...OPEN_JOB] } } });
        await tx.broadcast.create({ data: {
          id: reg('Broadcast', randomUUID()), broadcastNumber, organisationId, category: 'ANNOUNCEMENT', title: 'This week in the workshop', message: `${open} job cards are open in the workshop this Monday. Supervisors: clear the estimates waiting for approval before Wednesday; front desk: confirm this week’s service bookings with the customers.`,
          audience: 'BRANCH', audienceIds: [workshop.id], startsAt: lagosAt(day.dayKey, 7, 30), endsAt: lagosAt(nextWorkingDay(nextWorkingDay(nextWorkingDay(nextWorkingDay(day.dayKey)))), 18), sendEmail: false, createdById: by(staff('manager')), createdAt: lagosAt(day.dayKey, 7, 30),
        } });
        add('broadcasts');
      }

      audit(by(staff('admin')), 'demo.pulse', 'Organisation', organisationId, now, { day: day.dayKey, counts });
      if (audits.length) await tx.auditLog.createMany({ data: audits });
      await tx.demoRecord.createMany({ data: registry.map((x) => ({ organisationId, model: x.model, recordId: x.recordId })) });
    }, { timeout: 120_000, maxWait: 20_000 });
  } catch (e) {
    // Someone else claimed today first (unique marker): that run added the day.
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') return result('already');
    throw e;
  }
  return result('added', counts);
}

/** Every demo organisation's day (the daily job and the deploy). */
export async function runDemoPulseForAll(now: Date = new Date(), env: Record<string, string | undefined> = process.env): Promise<PulseResult[]> {
  if (!pulseEnabled(env)) return [];
  const orgs = await prisma.organisation.findMany({ where: { isDemo: true }, select: { id: true } });
  const out: PulseResult[] = [];
  for (const o of orgs) out.push(await runDemoPulse(o.id, now, env));
  return out;
}

/** After a dashboard is shown: today's day, if it is not there yet. Never throws (the page must not care). */
export async function ensureDemoPulse(organisationId: string | null | undefined): Promise<void> {
  if (!organisationId || !pulseEnabled()) return;
  try {
    const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { isDemo: true } });
    if (!org?.isDemo) return;
    await runDemoPulse(organisationId);
  } catch (e) {
    console.error('Demo pulse failed (the page was not affected):', e instanceof Error ? e.message : e);
  }
}
