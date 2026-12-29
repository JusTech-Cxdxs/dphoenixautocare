import type { Metadata } from 'next';
import { prisma, vehicleAsKnownBy } from '@ejo/database';
import { ReleaseFeedbackForm } from '@/components/ReleaseFeedbackForm';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your feedback', robots: { index: false, follow: false } };

/**
 * The customer's feedback page for one visit (the link sent the day after
 * the vehicle is released): 1 to 5 stars and an optional comment. Shows only
 * the Job Card number and the vehicle, never anyone's name. Nothing changes
 * on opening.
 */
export default async function FeedbackPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const r = /^[A-Za-z0-9_-]{24,64}$/.test(token)
    ? await prisma.jobCardRelease.findUnique({
      where: { feedbackToken: token },
      select: { feedbackRating: true, feedbackComment: true, jobCard: { select: { jobNumber: true, customerId: true, vehicle: { select: { id: true, make: true, model: true, plateNumber: true, workshopNumber: true } }, branch: { select: { businessUnit: { select: { organisation: { select: { name: true } } } } } } } } },
    })
    : null;
  // Extra A: a car the customer has since sold, as they knew it.
  if (r) r.jobCard.vehicle = await vehicleAsKnownBy(prisma, r.jobCard.customerId, r.jobCard.vehicle);
  const vehicle = r ? [r.jobCard.vehicle.make, r.jobCard.vehicle.model].filter(Boolean).join(' ') || 'your vehicle' : '';
  return (
    <main className="mx-auto max-w-2xl px-4 pb-16 pt-28 sm:px-6 lg:px-10 sm:pt-32">
      {r ? (
        <div className="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm sm:p-8" data-testid="feedback-page">
          <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ejo-primary-dark)]">{r.jobCard.branch.businessUnit.organisation.name} · {r.jobCard.jobNumber}</p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-slate-900">How was your visit?</h1>
          <p className="mt-2 text-sm text-slate-600">Your {vehicle}{r.jobCard.vehicle.plateNumber ?? r.jobCard.vehicle.workshopNumber ? ` (${r.jobCard.vehicle.plateNumber ?? r.jobCard.vehicle.workshopNumber})` : ''} was with us recently. Please tell us how we did.</p>
          <div className="mt-6">
            <ReleaseFeedbackForm token={token} rated={r.feedbackRating} comment={r.feedbackComment} />
          </div>
        </div>
      ) : (
        <div className="rounded-3xl border border-slate-200 bg-white p-8 text-center">
          <h1 className="text-xl font-bold text-slate-900">We could not find this visit</h1>
          <p className="mt-2 text-sm text-slate-600">The link may be incomplete. Please reply to our message instead.</p>
        </div>
      )}
    </main>
  );
}
