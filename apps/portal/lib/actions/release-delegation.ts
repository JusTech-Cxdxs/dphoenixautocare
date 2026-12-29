'use server';

import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { allows, myOrganisationId, refuse, refuseDuringAssist } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { requireUser } from './workshop';
import { releaseRightHolders } from '@/lib/release-delegation';

/**
 * Row 27 (flexible but documented): the MD gives the right to release (an ordinary release only) to a named staff
 * member for the days he is not around, and takes it back at any time: one tap each way, both kept in the history.
 * The MD alone (workshop.vehicle.release); the server reads it on every release, so it takes effect at once.
 */

class DelegationError extends Error {}

async function releaseMdOf(where: string): Promise<{ userId: string; organisationId: string }> {
  await refuseDuringAssist(where);
  const user = await requireUser();
  if (!(await allows('workshop.vehicle.release'))) await refuse('workshop.vehicle.release', where, 'Giving the right to release is the MD’s.');
  const organisationId = await myOrganisationId();
  if (!organisationId) throw new DelegationError('Choose your organisation first.');
  return { userId: user.id, organisationId };
}

export type ReleaseRightPage = {
  holders: { id: string; userId: string; name: string; givenAt: Date; active: boolean }[];
  staff: { id: string; name: string }[];
};

export async function getReleaseRightPage(): Promise<ReleaseRightPage | null> {
  const user = await requireUser();
  if (!(await allows('workshop.vehicle.release'))) return null;
  const organisationId = await myOrganisationId();
  if (!organisationId) return { holders: [], staff: [] };
  const holders = await releaseRightHolders(organisationId);
  const held = new Set(holders.map((h) => h.userId));
  const staff = await prisma.user.findMany({
    where: { organisationId, isActive: true, id: { not: user.id } },
    select: { id: true, fullName: true },
    orderBy: { fullName: 'asc' },
    take: 200,
  });
  return { holders, staff: staff.filter((u) => !held.has(u.id)).map((u) => ({ id: u.id, name: u.fullName })) };
}

/** Give the right to a named, active staff member of the MD's organisation (once: a second tap changes nothing). */
export async function giveReleaseRight(userId: string): Promise<void> {
  const md = await releaseMdOf('releaseDelegation.give');
  const person = await prisma.user.findFirst({ where: { id: userId, organisationId: md.organisationId, isActive: true }, select: { id: true, fullName: true } });
  if (!person) throw new DelegationError('Choose a staff member of your organisation who is active.');
  if (person.id === md.userId) throw new DelegationError('You already hold the right to release.');
  const made = await prisma.$transaction(async (tx) => {
    const open = await tx.releaseDelegation.findFirst({ where: { organisationId: md.organisationId, userId: person.id, takenBackAt: null }, select: { id: true } });
    if (open) return null;
    return tx.releaseDelegation.create({ data: { organisationId: md.organisationId, userId: person.id, givenById: md.userId }, select: { id: true } });
  }, { isolationLevel: 'Serializable' }).catch((err: { code?: string }) => {
    if (err?.code === 'P2034') return null;
    throw err;
  });
  if (made) await writeAuditLog({ userId: md.userId, action: 'release.right_given', entityType: 'User', entityId: person.id, metadata: { to: person.fullName, delegationId: made.id } });
  revalidatePath('/workshop/release-right');
}

/** Take the right back, at once (a page already open is refused on its next press). */
export async function takeBackReleaseRight(delegationId: string): Promise<void> {
  const md = await releaseMdOf('releaseDelegation.takeBack');
  const d = await prisma.releaseDelegation.findFirst({ where: { id: delegationId, organisationId: md.organisationId }, select: { id: true, userId: true } });
  if (!d) throw new DelegationError('Not found.');
  const r = await prisma.releaseDelegation.updateMany({ where: { id: d.id, takenBackAt: null }, data: { takenBackAt: new Date(), takenBackById: md.userId } });
  if (r.count) {
    const person = await prisma.user.findUnique({ where: { id: d.userId }, select: { fullName: true } });
    await writeAuditLog({ userId: md.userId, action: 'release.right_taken_back', entityType: 'User', entityId: d.userId, metadata: { from: person?.fullName ?? null, delegationId: d.id } });
  }
  revalidatePath('/workshop/release-right');
}
