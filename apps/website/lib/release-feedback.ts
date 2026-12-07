'use server';

import { headers } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { prisma } from '@ejo/database';
import { clientIp } from '@/lib/customer-audit';
import { logCustomerError } from '@/lib/error-events';

/**
 * The customer's feedback after their vehicle is released (the link sent a
 * day later): 1 to 5 stars and an optional comment. The unguessable link IS
 * the permission (like an unsubscribe link); nothing changes on opening it,
 * only when the person presses Send. They can change their answer.
 */

const TOKEN = /^[A-Za-z0-9_-]{24,64}$/;
export type FeedbackState = { ok: boolean; message: string } | null;

const hits = new Map<string, number[]>();
function tooMany(key: string): boolean {
  const now = Date.now();
  const list = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  if (hits.size > 5000) hits.clear();
  hits.set(key, list);
  return list.length > 10;
}

export async function sendReleaseFeedback(_prev: FeedbackState, f: FormData): Promise<FeedbackState> {
  const token = String(f.get('token') ?? '');
  const rating = Number(f.get('rating'));
  const comment = String(f.get('comment') ?? '').trim().slice(0, 1000);
  if (!TOKEN.test(token)) return { ok: false, message: 'This link is not valid. Please reply to our message instead.' };
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) return { ok: false, message: 'Choose from 1 to 5 stars.' };
  if (tooMany(token)) return { ok: false, message: 'Please wait a moment, then try again.' };
  try {
    const r = await prisma.jobCardRelease.findUnique({ where: { feedbackToken: token }, select: { id: true, jobCardId: true, feedbackRating: true, jobCard: { select: { jobNumber: true, branch: { select: { businessUnit: { select: { organisationId: true } } } } } } } });
    if (!r) return { ok: false, message: 'We could not find this visit. Please reply to our message instead.' };
    await prisma.jobCardRelease.update({ where: { id: r.id }, data: { feedbackRating: rating, feedbackComment: comment || null, feedbackAt: new Date() } });
    let ip: string | null = null;
    try { ip = clientIp(await headers()); } catch { ip = null; }
    await prisma.auditLog.create({ data: { organisationId: r.jobCard.branch.businessUnit.organisationId, userId: null, action: r.feedbackRating ? 'job_card.feedback_changed' : 'job_card.feedback_given', entityType: 'JobCard', entityId: r.jobCardId, metadata: { actor: 'customer', jobNumber: r.jobCard.jobNumber, rating, withComment: Boolean(comment) }, ipAddress: ip } }).catch(() => undefined);
    revalidatePath(`/feedback/${token}`);
    return { ok: true, message: rating >= 4 ? 'Thank you! We are glad you are happy with the work.' : 'Thank you for telling us. We will look into it.' };
  } catch (err) {
    logCustomerError('release-feedback', err);
    return { ok: false, message: 'Your feedback could not be saved just now. Please try again in a moment.' };
  }
}
