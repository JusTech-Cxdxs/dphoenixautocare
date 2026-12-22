'use client';

import { useState } from 'react';
import { updateDocumentSettingsFormAction } from '@/lib/actions/organisation-form-handlers';

function Rows({ label, name, initial }: { label: string; name: string; initial: string[] }) {
  const [rows, setRows] = useState(initial.length ? initial : ['']);
  return <fieldset className="space-y-2">
    <legend className="mb-2 text-sm font-semibold text-[var(--ejo-text)]">{label}</legend>
    {rows.map((value, i) => <div key={i} className="flex gap-2">
      <input aria-label={label + ' ' + (i + 1)} name={name} value={value} onChange={e => setRows(old => old.map((v, n) => n === i ? e.target.value : v))} className="min-w-0 flex-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm" />
      <button type="button" onClick={() => setRows(old => old.filter((_, n) => n !== i))} className="rounded border px-3 text-sm">Delete</button>
    </div>)}
    <button type="button" onClick={() => setRows(old => [...old, ''])} className="rounded border px-3 py-2 text-sm">+ Add {label.slice(0, -1)}</button>
  </fieldset>;
}

export function DocumentSettingsForm({ organisation }: { organisation: { id: string; documentTeams: string[]; documentNotes: string[]; documentTerms: string[]; documentTagline: string | null; documentClosing: string | null } }) {
  return <form action={updateDocumentSettingsFormAction} className="mt-8 max-w-3xl space-y-5 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-6">
    <input type="hidden" name="organisationId" value={organisation.id} />
    <div><h2 className="text-base font-semibold">Customer document defaults</h2><p className="text-sm text-[var(--ejo-text-muted)]">Edit the teams, notes and terms used on customer-facing documents.</p></div>
    <Rows label="Teams" name="documentTeams" initial={organisation.documentTeams} />
    <Rows label="Notes" name="documentNotes" initial={organisation.documentNotes} />
    <Rows label="Terms & Conditions" name="documentTerms" initial={organisation.documentTerms} />
    <label className="block text-sm">Tagline<input name="documentTagline" defaultValue={organisation.documentTagline ?? ''} className="mt-1 w-full rounded border bg-[var(--ejo-bg)] px-3 py-2" /></label>
    <label className="block text-sm">Closing message<input name="documentClosing" defaultValue={organisation.documentClosing ?? ''} className="mt-1 w-full rounded border bg-[var(--ejo-bg)] px-3 py-2" /></label>
    <button className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white">Save document settings</button>
  </form>;
}
