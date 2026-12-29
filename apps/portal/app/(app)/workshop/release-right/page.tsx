import { notFound } from 'next/navigation';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { getReleaseRightPage } from '@/lib/actions/release-delegation';
import { giveReleaseRightFormAction, takeBackReleaseRightFormAction } from '@/lib/actions/stage3-form-handlers';
import { BackLink, PageTitle } from '@/components/ui';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { SaveForm } from '@/components/SaveForm';
import { SubmitButton } from '@/components/SubmitButton';

const card = 'rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-5';
const stamp = (d: Date) => d.toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' });

/**
 * Row 27: the MD gives the right to release to a named staff member for the days he is not around, and takes it
 * back at any time. It covers an ordinary release only: with the quality check not passed, less paid than the rule
 * asks, or over a credit limit, the car waits for the MD.
 */
export default async function ReleaseRightPage({ searchParams }: { searchParams: Promise<{ error?: string; status?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/release-right');
  if (refused) return refused;
  const sp = await searchParams;
  const page = await getReleaseRightPage();
  if (!page) notFound();
  return (
    <div className="mx-auto max-w-2xl px-4 py-6 sm:px-8">
      <BackLink href="/workshop/job-cards" label="Back to Job Cards" className="mb-4" />
      <PageTitle icon="car">Who may release cars</PageTitle>
      <p className="mb-5 mt-1 text-sm text-[var(--ejo-text-muted)]">
        Releasing is yours. For the days you are not around, give the right to one named person, and take it back at any time.
        It covers an ordinary release only: a car with the quality check not passed, less paid than the rule asks, or over a credit limit waits for you.
      </p>
      {sp.error ? <div className="mb-4"><FormFeedbackBanner kind="error" message={sp.error} /></div> : null}
      {sp.status === 'given' ? <div className="mb-4"><FormFeedbackBanner kind="success" message="Given. It works at once." /></div> : null}
      {sp.status === 'taken-back' ? <div className="mb-4"><FormFeedbackBanner kind="success" message="Taken back. It stops at once." /></div> : null}
      <section className={`${card} mb-5`} data-testid="release-right-holders">
        <h2 className="text-base font-semibold text-[var(--ejo-text)]">Holding the right now</h2>
        {page.holders.length ? (
          <ul className="mt-2 divide-y divide-[var(--ejo-border)]">
            {page.holders.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-3 py-2" data-testid="release-right-holder">
                <span className="text-sm text-[var(--ejo-text)]">{h.name}<span className="ml-2 text-xs text-[var(--ejo-text-muted)]">since {stamp(h.givenAt)}{h.active ? '' : ' (deactivated: the right has ended)'}</span></span>
                <SaveForm action={takeBackReleaseRightFormAction}>
                  <input type="hidden" name="delegationId" value={h.id} />
                  <SubmitButton label="Take back" pendingLabel="Taking back…" className="min-h-11 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-semibold" />
                </SaveForm>
              </li>
            ))}
          </ul>
        ) : <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">Nobody: only you release cars.</p>}
      </section>
      {page.staff.length ? (
        <SaveForm action={giveReleaseRightFormAction} className={`${card} space-y-3`} data-testid="release-right-give">
          <label htmlFor="release-right-user" className="block text-sm font-medium text-[var(--ejo-text)]">Give the right to</label>
          <select id="release-right-user" name="userId" required data-search="person" className="min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-sm">
            {page.staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <SubmitButton label="Give the right to release" pendingLabel="Giving…" className="min-h-11 rounded-full bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white" />
        </SaveForm>
      ) : null}
    </div>
  );
}
