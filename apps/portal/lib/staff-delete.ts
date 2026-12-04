/**
 * Deleting a staff account permanently (the platform administrator only, from
 * the Recycle bin; the rules are in lib/actions/users-admin.ts,
 * deleteStaffPermanently). The person's row stays so their name stays on the
 * work they did; everything that let them sign in, and every personal
 * detail, goes.
 */
import { prisma, Prisma } from '@ejo/database';

/** The placeholder sign-in email of a deleted account (never deliverable: .invalid is reserved). */
export const erasedEmail = (userId: string): string => `deleted-${userId}@deleted.invalid`;

/**
 * Deletes a staff account permanently while keeping the history whole: the
 * person can never sign in again, and everything personal is erased (email,
 * phone, company email, photo, sessions, sign-in records, roles, employee
 * profile and its documents, notification state, their own reminders, Enyo
 * conversations and memory, mailbox and writing samples). The row itself
 * stays with only the name, so past job cards, estimates, history and audit
 * records still say who did the work. Who deleted it, when and why are kept
 * on the row. Its Recycle bin entry is closed (its saved copy, which holds the
 * personal details, is removed). One transaction; the caller checks WHO may.
 */
export async function eraseStaffAccount(userId: string, by: { actorId: string; reason: string; now?: Date }): Promise<{ binItemId: string | null }> {
  const now = by.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true, fullName: true } });
    if (!user) throw new Error('That person no longer exists — refresh the page.');
    // Sign-in: sessions, passwords and any pending reset or verification links.
    await tx.session.deleteMany({ where: { userId } });
    await tx.account.deleteMany({ where: { userId } });
    await tx.verification.deleteMany({ where: { OR: [{ identifier: user.email }, { identifier: { endsWith: `:${user.email}` } }, { value: userId }] } });
    // What was theirs alone.
    await tx.userRole.deleteMany({ where: { userId } });
    await tx.employeeProfile.deleteMany({ where: { userId } }); // its documents cascade
    await tx.notificationRead.deleteMany({ where: { userId } });
    await tx.notificationPreference.deleteMany({ where: { userId } });
    await tx.enyoConversation.deleteMany({ where: { userId } }); // messages cascade
    await tx.enyoMemory.deleteMany({ where: { userId } });
    await tx.reminder.deleteMany({ where: { ownerId: userId } });
    await tx.reminderDelegate.deleteMany({ where: { OR: [{ ownerId: userId }, { delegateId: userId }] } });
    await tx.mailStyleSample.deleteMany({ where: { userId } });
    await tx.mailAccount.deleteMany({ where: { userId } }); // its messages cascade
    await tx.supportQueueMember.deleteMany({ where: { userId } });
    // The row keeps the name only.
    await tx.user.update({
      where: { id: userId },
      data: {
        email: erasedEmail(userId), emailVerified: false, image: null, phone: null, photoUrl: null, companyEmail: null,
        whatsappOptIn: false, whatsappOptInAt: null, whatsappOptInById: null, lastLoginAt: null, invitedAt: null,
        isActive: false, binnedAt: now, erasedAt: now, erasedById: by.actorId, erasedReason: by.reason,
      },
    });
    // The Recycle bin entry: its saved copy held the personal details, so it goes; the line stays, by name.
    const item = await tx.recycleBinItem.findFirst({ where: { entityType: 'User', entityId: userId, restoredAt: null, purgedAt: null }, select: { id: true } });
    if (item) {
      const label = `${user.fullName} (deleted permanently)`;
      await tx.recycleBinItem.update({ where: { id: item.id }, data: { snapshot: Prisma.DbNull, label, reference: label, purgedAt: now, purgedById: by.actorId } });
    }
    return { binItemId: item?.id ?? null };
  }, { timeout: 20_000 });
}
