'use client';

import { useState } from 'react';
import { updateCheckInChecklistFormAction, updateDocumentSettingsFormAction } from '@/lib/actions/organisation-form-handlers';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';

const field = 'min-h-11 min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]';
const smallButton = 'min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]';
const save = 'min-h-11 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90';

/** An ordered list of lines (the Terms' points, the notes): type, add, take out. */
function Rows({ label, one, name, initial, multiline }: { label: string; one: string; name: string; initial: string[]; multiline?: boolean }) {
  // Each row keeps its own key, so taking one out never moves the text of the others.
  const [rows, setRows] = useState(() => (initial.length ? initial : ['']).map((value, i) => ({ key: i, value })));
  const [next, setNext] = useState(rows.length);
  return (
    <fieldset className="space-y-2" data-testid={`rows-${name}`}>
      <legend className="mb-2 text-sm font-semibold text-[var(--ejo-text)]">{label}</legend>
      {rows.map((row, i) => (
        <div key={row.key} className="flex items-start gap-2">
          <span className="mt-3 w-6 shrink-0 text-right text-xs text-[var(--ejo-text-muted)]">{i + 1}.</span>
          {multiline ? (
            <textarea aria-label={`${one} ${i + 1}`} name={name} rows={2} value={row.value} onChange={(e) => setRows((old) => old.map((r) => (r.key === row.key ? { ...r, value: e.target.value } : r)))} className={field} />
          ) : (
            <input aria-label={`${one} ${i + 1}`} name={name} value={row.value} onChange={(e) => setRows((old) => old.map((r) => (r.key === row.key ? { ...r, value: e.target.value } : r)))} className={field} />
          )}
          <button type="button" onClick={() => setRows((old) => old.filter((r) => r.key !== row.key))} className={smallButton} aria-label={`Take out ${one.toLowerCase()} ${i + 1}`}>Take out</button>
        </div>
      ))}
      <button type="button" onClick={() => { setRows((old) => [...old, { key: next, value: '' }]); setNext(next + 1); }} className={smallButton}>+ Add {one.toLowerCase()}</button>
    </fieldset>
  );
}

/**
 * The MD's form for what prints at the foot of every Job Order, estimate,
 * invoice and receipt. Saving makes a new numbered version; documents
 * already issued keep the version they were issued with.
 */
export function DocumentSettingsForm({ organisation }: { organisation: { id: string; documentNotes: string[]; documentTerms: string[]; documentTagline: string | null; documentClosing: string | null } }) {
  return (
    <form action={updateDocumentSettingsFormAction} className="relative space-y-5 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6" data-testid="document-terms-form">
      <FormPendingOverlay />
      <input type="hidden" name="organisationId" value={organisation.id} />
      <div>
        <h2 className="text-base font-semibold text-[var(--ejo-text)]">Terms and Conditions</h2>
        <p className="text-sm text-[var(--ejo-text-muted)]">Printed at the bottom of Job Orders, estimates, invoices and receipts, and in their emails. Leave a box empty to print nothing there.</p>
      </div>
      <Rows label="Terms and Conditions (in order)" one="Point" name="documentTerms" initial={organisation.documentTerms} multiline />
      <Rows label="Notes" one="Note" name="documentNotes" initial={organisation.documentNotes} />
      <label className="block text-sm font-semibold text-[var(--ejo-text)]">Tagline
        <input name="documentTagline" defaultValue={organisation.documentTagline ?? ''} placeholder="e.g. Quality service you can trust" className={`${field} mt-1 block w-full font-normal`} />
      </label>
      <label className="block text-sm font-semibold text-[var(--ejo-text)]">Closing message
        <input name="documentClosing" defaultValue={organisation.documentClosing ?? ''} placeholder="e.g. Thank you for your business." className={`${field} mt-1 block w-full font-normal`} />
      </label>
      <SubmitButton label="Save the Terms and Conditions" pendingLabel="Saving…" className={save} testId="save-document-terms" />
    </form>
  );
}

/** The MD's check-in tick boxes: each with its wording and whether it must be ticked before the check-in is saved. */
export function CheckInChecklistForm({ items }: { items: { text: string; required: boolean }[] }) {
  const [rows, setRows] = useState(() => (items.length ? items : [{ text: '', required: false }]).map((it, i) => ({ key: i, ...it })));
  const [next, setNext] = useState(rows.length);
  const set = (key: number, patch: Partial<{ text: string; required: boolean }>) => setRows((old) => old.map((r) => (r.key === key ? { ...r, ...patch } : r)));
  return (
    <form action={updateCheckInChecklistFormAction} className="relative space-y-4 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6" data-testid="checklist-form">
      <FormPendingOverlay />
      <div>
        <h2 className="text-base font-semibold text-[var(--ejo-text)]">Check-in tick boxes</h2>
        <p className="text-sm text-[var(--ejo-text-muted)]">Ticked at check-in with the customer present, or by the customer in their portal. A required box must be ticked before the check-in can be saved. Job Cards already checked in keep the wording they were ticked with.</p>
      </div>
      <ul className="space-y-3">
        {rows.map((row, i) => (
          <li key={row.key} className="space-y-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3" data-testid={`checklist-row-${i}`}>
            <div className="flex items-start gap-2">
              <span className="mt-3 w-6 shrink-0 text-right text-xs text-[var(--ejo-text-muted)]">{i + 1}.</span>
              <input aria-label={`Tick box ${i + 1}`} name="checklistText" value={row.text} onChange={(e) => set(row.key, { text: e.target.value })} className={field} placeholder="e.g. Customer has removed valuables from the vehicle" />
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 pl-8">
              <label className="inline-flex min-h-11 items-center gap-2 text-sm text-[var(--ejo-text)]">
                <input type="checkbox" name="checklistRequired" value={String(i)} checked={row.required} onChange={(e) => set(row.key, { required: e.target.checked })} className="h-5 w-5" aria-label={`Tick box ${i + 1} is required`} />
                Required before saving the check-in
              </label>
              <button type="button" onClick={() => setRows((old) => old.filter((r) => r.key !== row.key))} className={smallButton} aria-label={`Take out tick box ${i + 1}`}>Take out</button>
            </div>
          </li>
        ))}
      </ul>
      <button type="button" onClick={() => { setRows((old) => [...old, { key: next, text: '', required: false }]); setNext(next + 1); }} className={smallButton}>+ Add tick box</button>
      <div>
        <SubmitButton label="Save the tick boxes" pendingLabel="Saving…" className={save} testId="save-checklist" />
      </div>
    </form>
  );
}
