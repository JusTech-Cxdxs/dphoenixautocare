import { getOwnerCard } from '@/lib/actions/first-owner';
import { AppointOwnerForm, NewOwnerLinkButton } from '@/components/OwnerMdCard';

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Lagos' }) : 'Not signed in yet');

/**
 * "Owner / MD of <organisation>", for the platform account: who holds the
 * role now, or — when nobody does — the form to appoint the first one.
 * Everything else about people is the MD's (Users).
 */
export async function OwnerMdCard() {
  const card = await getOwnerCard();
  const { organisation, owners } = card;
  return (
    <section className="mb-6 max-w-3xl rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6" data-testid="owner-md-card" aria-labelledby="owner-md-title">
      <h2 id="owner-md-title" className="text-base font-semibold text-[var(--ejo-text)]">Owner / MD of {organisation.name}</h2>
      {owners.length ? (
        <>
          <ul className="mt-3 divide-y divide-[var(--ejo-border)]" data-testid="owner-md-holders">
            {owners.map((o) => (
              <li key={o.id} className="space-y-2 py-3 first:pt-0">
                <div className="min-w-0">
                  <p className="font-medium text-[var(--ejo-text)]">{o.fullName}</p>
                  <p className="break-all text-sm text-[var(--ejo-text-muted)]">{o.email}</p>
                  <p className="text-xs text-[var(--ejo-text-muted)]">Last sign-in: {when(o.lastLoginAt)}</p>
                </div>
                {!o.lastLoginAt && o.appointedHere ? <NewOwnerLinkButton userId={o.id} name={o.fullName} /> : null}
              </li>
            ))}
          </ul>
          <p className="mt-3 text-sm text-[var(--ejo-text-muted)]">{organisation.name} has its Owner / MD: people are managed by the MD (Users).</p>
        </>
      ) : card.mayAppoint ? (
        <>
          <p className="mt-1 mb-4 text-sm text-[var(--ejo-text-muted)]">Nobody holds the Owner / MD role yet, so nobody can add people. Appoint the Owner / MD here; from then on people are managed by the MD.</p>
          <AppointOwnerForm organisationName={organisation.name} />
        </>
      ) : (
        <p className="mt-2 text-sm text-[var(--ejo-text-muted)]">{organisation.isDemo ? 'This is the demo organisation: its MD comes with the demo people.' : 'Nobody holds the Owner / MD role.'}</p>
      )}
    </section>
  );
}
