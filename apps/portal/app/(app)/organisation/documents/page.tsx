import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { getPrincipal } from '@/lib/authz/server';
import { getDocumentSettings } from '@/lib/actions/document-settings';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { EmptyState, PageHeader, SectionCard, SubNav } from '@/components/ui';
import { formatDateTime } from '@/lib/utils/format-date';
import { organisationTabsFor } from '../tabs';
import { CheckInChecklistForm, DocumentSettingsForm } from '../document-settings-form';

export const metadata = { title: 'Documents' };

/**
 * Phase 3: Organisation → Documents. What prints at the foot of every Job
 * Order, estimate, invoice and receipt (the Terms and Conditions, notes,
 * tagline and closing message) and the check-in tick boxes. The MD edits;
 * the Administrator reads; everyone else is refused (the page-access map,
 * and the server actions check again). Each save is a numbered version,
 * listed below with who saved it and when.
 */
export default async function DocumentSettingsPage({ searchParams }: { searchParams: Promise<{ error?: string; status?: string }> }) {
  const refused = await layoutGuardRoute('/organisation/documents');
  if (refused) return refused;
  const [{ error, status }, settings, principal] = await Promise.all([searchParams, getDocumentSettings(), getPrincipal()]);
  const savedVersion = status?.startsWith('saved-') ? status.slice('saved-'.length) : null;

  return (
    <div className="space-y-6 p-4 sm:p-8">
      <PageHeader icon="file" title="Documents" description="The Terms and Conditions and the other wording printed on Job Orders, estimates, invoices and receipts, and the check-in tick boxes." />
      <SubNav tabs={organisationTabsFor(principal)} active="/organisation/documents" label="Organisation" />
      {error ? <div className="max-w-3xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      {savedVersion ? <div className="max-w-3xl" data-testid="document-settings-saved"><FormFeedbackBanner kind="success" message={`Saved as version ${savedVersion}. Documents issued from now on use it; documents already issued keep their own version.`} /></div> : null}
      {status === 'unchanged' ? <div className="max-w-3xl"><FormFeedbackBanner kind="success" message="Nothing changed, so no new version was made." /></div> : null}

      {!settings ? (
        <div className="max-w-3xl rounded-[var(--ejo-radius-lg)] border border-dashed border-[var(--ejo-border)]"><EmptyState compact icon="file" title="No organisation record found yet." /></div>
      ) : (
        <div className="max-w-3xl space-y-6">
          <p className="text-sm text-[var(--ejo-text-muted)]" data-testid="document-settings-version">
            {settings.version ? <>In use now: <strong className="text-[var(--ejo-text)]">version {settings.version}</strong>.</> : 'Not saved yet: documents print no Terms and Conditions, and the check-in has no tick boxes.'}
          </p>
          {settings.mayEdit ? (
            <>
              <DocumentSettingsForm organisation={{ id: settings.organisationId, documentTerms: settings.terms, documentNotes: settings.notes, documentTagline: settings.tagline, documentClosing: settings.closing }} />
              <div id="checklist" className="scroll-mt-24"><CheckInChecklistForm items={settings.checklist} /></div>
            </>
          ) : (
            <>
              <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-4 py-3 text-sm text-[var(--ejo-text-muted)]" data-testid="document-settings-read-only">Only the MD can change these. You can read them here.</p>
              <SectionCard icon="file" title="Terms and Conditions">
                <div className="px-4 pb-4 sm:px-5" data-testid="read-terms">
                  {settings.terms.length ? <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--ejo-text)]">{settings.terms.map((t, i) => <li key={i}>{t}</li>)}</ol> : <p className="text-sm text-[var(--ejo-text-muted)]">None.</p>}
                  {settings.notes.length ? <><h3 className="mt-4 text-sm font-semibold text-[var(--ejo-text)]">Notes</h3><ul className="list-disc space-y-1 pl-5 text-sm text-[var(--ejo-text)]">{settings.notes.map((t, i) => <li key={i}>{t}</li>)}</ul></> : null}
                  {settings.tagline ? <p className="mt-4 text-sm text-[var(--ejo-text)]"><span className="text-[var(--ejo-text-muted)]">Tagline: </span>{settings.tagline}</p> : null}
                  {settings.closing ? <p className="mt-1 text-sm text-[var(--ejo-text)]"><span className="text-[var(--ejo-text-muted)]">Closing message: </span>{settings.closing}</p> : null}
                </div>
              </SectionCard>
              <SectionCard icon="check-circle" title="Check-in tick boxes">
                <div className="px-4 pb-4 sm:px-5" data-testid="read-checklist">
                  {settings.checklist.length ? <ol className="list-decimal space-y-1 pl-5 text-sm text-[var(--ejo-text)]">{settings.checklist.map((t, i) => <li key={i}>{t.text}{t.required ? <span className="ml-2 rounded-full bg-[var(--ejo-primary)]/10 px-2 py-0.5 text-xs font-semibold text-[var(--ejo-primary)]">Required</span> : null}</li>)}</ol> : <p className="text-sm text-[var(--ejo-text-muted)]">None.</p>}
                </div>
              </SectionCard>
            </>
          )}

          <SectionCard icon="history" title="History" description="Each save is a version. A document keeps the version it was issued with.">
            <div className="px-4 pb-4 sm:px-5">
              {settings.history.length ? (
                <ul className="divide-y divide-[var(--ejo-border)]" data-testid="document-settings-history">
                  {settings.history.map((h) => (
                    <li key={h.version} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2 text-sm" data-testid={`history-version-${h.version}`}>
                      <span className="font-semibold text-[var(--ejo-text)]">Version {h.version}</span>
                      <span className="min-w-0 flex-1 text-[var(--ejo-text-muted)]">{h.changed ?? 'Saved'}</span>
                      <span className="text-[var(--ejo-text-muted)]">{h.savedByName} · {formatDateTime(new Date(h.savedAt))}</span>
                    </li>
                  ))}
                </ul>
              ) : <p className="text-sm text-[var(--ejo-text-muted)]">No versions yet.</p>}
            </div>
          </SectionCard>
        </div>
      )}
    </div>
  );
}
