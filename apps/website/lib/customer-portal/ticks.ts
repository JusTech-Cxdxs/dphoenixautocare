import { prisma } from '@ejo/database';

/**
 * Phase 3: the check-in tick boxes on the customer's own Job Card (kept on
 * the Job Card with their wording as it stood at check-in). The customer may
 * tick a box that is not ticked yet; a ticked box stays ticked. No staff
 * names: a box ticked at the counter reads "Ticked at the workshop".
 */
export type CustomerTick = { position: number; text: string; required: boolean; tickedAt: Date | null; byYou: boolean };

export async function customerTicks(jobCardId: string, customerId: string): Promise<CustomerTick[]> {
  const rows = await prisma.jobCardCheckInTick.findMany({
    where: { jobCardId, jobCard: { customerId } },
    orderBy: { position: 'asc' },
    select: { position: true, text: true, required: true, tickedAt: true, tickedByCustomer: true },
  });
  return rows.map((r) => ({ position: r.position, text: r.text, required: r.required, tickedAt: r.tickedAt, byYou: Boolean(r.tickedAt) && r.tickedByCustomer }));
}
