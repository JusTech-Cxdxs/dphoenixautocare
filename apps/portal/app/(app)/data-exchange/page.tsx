import Link from 'next/link';
import { allows } from '@/lib/authz/server';
import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { listImportJobs } from '@/lib/actions/data-exchange';
import { EDITION_ENTITY_KEYS, ENTITIES, type EntityKey } from '@/lib/data-exchange/fields';
import { featureOn } from '@/lib/modules';
import { bytesText, importStatus } from '@/lib/data-exchange/status';
import { StagingSettings } from '@/components/data-exchange/StagingSettings';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { EmptyState, HeaderAction, Icon, PageHeader, ResponsiveTable, SectionCard, StatusChip } from '@/components/ui';
import { ExportAction } from '@/components/ExportAction';
import { DatabaseSpaceCard } from '@/components/data-exchange/DatabaseSpaceCard';

export const dynamic = 'force-dynamic';

const nf = (n: number) => n.toLocaleString('en-NG');

const ICON: Record<EntityKey, 'user' | 'users' | 'car' | 'truck' | 'boxes' | 'package' | 'receipt' | 'wrench' | 'clipboard' | 'calendar' | 'shield-check' | 'shield' | 'alert'> = {
  staff: 'user', customers: 'users', vehicles: 'car', suppliers: 'truck', parts: 'boxes', stock: 'package', invoices: 'receipt', jobs: 'wrench', openJobs: 'clipboard', openServices: 'calendar', warranties: 'shield-check', claims: 'shield', plantShipments: 'truck', plantVehicles: 'car', plantKits: 'package', plantKitIssues: 'alert', registers: 'clipboard',
};
const importWords = (k: EntityKey) => (k === 'stock' ? 'opening stock' : k === 'invoices' ? 'invoice history' : k === 'jobs' ? 'job card history' : k === 'registers' ? 'registers' : ENTITIES[k].plural);

/** The lists this edition exports from here: the same Export button as on each list, for the whole list. */
const EXPORTS: { kind: string; label: string }[] = [
  { kind: 'customers', label: 'Customers' },
  { kind: 'vehicles', label: 'Vehicles' },
  { kind: 'job-cards', label: 'Job Cards' },
  { kind: 'estimates', label: 'Estimates' },
  { kind: 'invoices', label: 'Invoices' },
];

/**
 * The foot of every import card, the same on each card and every screen: the
 * import button and its Excel template, side by side on one row, each half
 * the width. The card's title names the records; the button says "Import".
 */
function ImportActions({ entity, label, canRun }: { entity: EntityKey; label: string; canRun: boolean }) {
  const half = 'inline-flex min-w-0 flex-1 basis-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-[var(--ejo-radius-md)] px-3 py-2 text-sm font-medium';
  return (
    <div className="mt-auto flex flex-nowrap items-stretch gap-2" data-testid="import-actions">
      {canRun ? (
        <Link href={`/data-exchange/new?entity=${entity}`} aria-label={label} className={`${half} bg-[var(--ejo-primary)] text-white hover:opacity-90`} data-testid="import-button">
          <Icon name="plus" size={14} /> Import
        </Link>
      ) : null}
      <a href={`/data-exchange/templates/${entity}`} className={`${half} border border-[var(--ejo-border)] bg-[var(--ejo-surface)] text-[var(--ejo-primary)] hover:border-[var(--ejo-primary)]/50`} data-testid="template-button">
        <Icon name="download" size={14} /> Excel template
      </a>
    </div>
  );
}

/** Coming over from Zoho: the files in the order they load, and where each comes from. */
const ZOHO_STEPS: { entity: EntityKey; title: string; how: string; action: string }[] = [
  { entity: 'customers', title: 'Customers', how: 'In Zoho Books or Zoho Invoice, open Customers (Contacts) and choose Export. Companies and people both come in, with phone numbers, emails and addresses.', action: 'Import customers' },
  { entity: 'vehicles', title: 'Vehicles', how: 'Zoho keeps no vehicle list, so use your own sheet or the Excel template: one row per vehicle, with the plate, make and model, mileage and the customer it belongs to.', action: 'Import vehicles' },
  { entity: 'invoices', title: 'Past invoices', how: 'In Zoho Books or Zoho Invoice, open Invoices and choose Export. They become read-only history that counts in each customer’s spend and in the fleet figures.', action: 'Import past invoices' },
  { entity: 'jobs', title: 'Past jobs and services', how: 'Optional: a sheet of earlier jobs and services with their dates and mileage. A vehicle’s last service is where its next-service date is counted from.', action: 'Import past jobs' },
];

/**
 * Data Exchange: Excel and CSV in and out. Import (the kinds of record this
 * edition switches on, lib/modules.ts), export (the main lists), the
 * templates, and the history of imports. Every file is checked, approved by
 * a second person and can be undone.
 */
export default async function DataExchangePage({ searchParams }: { searchParams: Promise<{ before?: string }> }) {
  // Refused in place (lib/authz/layout-guard), not by a redirect: thrown while the page streams in under the
  // loading screen, a redirect breaks the router in the browser (React error #310).
  const refused = await layoutGuardAny(['dataexchange.import.run', 'dataexchange.import.approve'], '/data-exchange');
  if (refused) return refused;
  const canExport = await allows('dataexchange.export.run');
  const canDocuments = await allows('dataexchange.export.sensitive');
  const canApprove = await allows('dataexchange.import.approve');
  const { before } = await searchParams;
  const { jobs, canRun, staging, space } = await listImportJobs({ take: 30, before });
  const sap = featureOn('sap');
  return (
    <div className="w-full space-y-6 p-4 sm:p-8">
      <PageHeader
        hero
        icon="layers"
        eyebrow="Data Exchange"
        title="Excel in, Excel out"
        description={`Bring records in from an Excel or CSV file — ${sap ? 'from SAP, Zoho, an old system or your own spreadsheet' : 'from Zoho, an old system or your own spreadsheet'} — and take any list out to Excel. Every file is checked first, approved by the department that owns the records, and can be undone.`}
        actions={sap && (canExport || canApprove) ? <HeaderAction href="/data-exchange/sap" icon="match" variant="secondary">Postings for SAP</HeaderAction> : null}
      />

      {canRun && !sap ? (
        <SectionCard icon="rocket" title="Moving from Zoho" description="Bring your records over in this order. Each file is shown to you before anything is saved: what will be added, what needs a look and what is left out. A finished import can be undone.">
          <ol className="grid gap-3 md:grid-cols-2" data-testid="zoho-steps">
            {ZOHO_STEPS.filter((z) => EDITION_ENTITY_KEYS.includes(z.entity)).map((z, i) => (
              <li key={z.entity} data-testid={`zoho-step-${z.entity}`} className="flex flex-col justify-between gap-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-semibold text-[var(--ejo-text)]">
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-[var(--ejo-primary)]/15 text-xs font-bold text-[var(--ejo-primary)]">{i + 1}</span>
                    {z.title}
                  </p>
                  <p className="mt-1.5 text-xs text-[var(--ejo-text-muted)]">{z.how}</p>
                </div>
                <ImportActions entity={z.entity} label={z.action} canRun />
              </li>
            ))}
          </ol>
          <p className="mt-3 text-xs text-[var(--ejo-text-muted)]">Zoho’s own column names are recognised (Display Name, EmailID, Invoice Number, Total and the rest), so the export can be used as it is. Columns that are not recognised are shown for you to match by hand.</p>
        </SectionCard>
      ) : null}

      <SectionCard icon="plus" title="Import" description="Choose what to bring in. Load customers before their vehicles, and vehicles before job cards."
        actions={<Link href="/data-exchange/cutover" className="text-xs font-medium text-[var(--ejo-primary)] hover:underline">Going live? The cut-over checklist →</Link>}>
        <ul className="grid gap-3 md:grid-cols-2">
          {EDITION_ENTITY_KEYS.map((k) => {
            const e = ENTITIES[k];
            return (
              <li key={k} className="flex flex-col justify-between gap-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4">
                <div className="min-w-0">
                  <p className="flex items-center gap-2 text-sm font-semibold text-[var(--ejo-text)]"><Icon name={ICON[k]} size={16} /> {e.label}</p>
                  <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">Recognised by {e.matchOrder.join(', then ')}.{e.after ? ` Load the ${ENTITIES[e.after].plural} file first.` : ''}</p>
                </div>
                <ImportActions entity={k} label={`Import ${importWords(k)}`} canRun={canRun} />
              </li>
            );
          })}
        </ul>
      </SectionCard>

      {canExport ? (
        <SectionCard icon="download" title="Export" description="The whole list, as Excel (.xlsx) or CSV. Every list in EJO also has its own Export button, which follows its filters and search."
          actions={<Link href="/data-exchange/exports" className="text-xs font-medium text-[var(--ejo-primary)] hover:underline">Exports made and scheduled →</Link>}>
          <div className="flex flex-wrap gap-3">
            {EXPORTS.map((x) => <ExportAction key={x.kind} kind={x.kind} label={x.label} align="left" />)}
            {canDocuments ? <Link href="/data-exchange/documents" className="inline-flex items-center gap-1.5 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-4 py-2 text-sm font-medium text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]/60 hover:text-[var(--ejo-primary)]"><Icon name="file" size={16} /> Invoices and receipts as PDF</Link> : null}
          </div>
        </SectionCard>
      ) : null}

      <SectionCard icon="file" title="Templates" description="An empty file with the right columns: the Excel one has a sheet that explains every column, and dropdowns for the columns with fixed choices. Your own column names also work — they are matched when the file is uploaded." flush>
        <ul className="divide-y divide-[var(--ejo-border)]">
          {EDITION_ENTITY_KEYS.map((k) => (
            <li key={k} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
              <span className="text-sm text-[var(--ejo-text)]">{ENTITIES[k].label}</span>
              <span className="flex flex-wrap gap-3 text-sm">
                <a href={`/data-exchange/templates/${k}`} className="inline-flex items-center gap-1.5 font-medium text-[var(--ejo-primary)] hover:underline"><Icon name="download" size={14} /> Excel template</a>
                <a href={`/data-exchange/templates/${k}?format=csv`} className="inline-flex items-center gap-1.5 font-medium text-[var(--ejo-primary)] hover:underline"><Icon name="download" size={14} /> CSV template</a>
              </span>
            </li>
          ))}
        </ul>
      </SectionCard>

      <SectionCard icon="history" title="History of imports" description="Newest first. Open one to see its check, approval, load and report." flush
        actions={<span className="flex flex-wrap items-center gap-3"><ExportAction kind="imports" label="Export the list" /><Link href="/data-exchange/timeline" className="text-xs font-medium text-[var(--ejo-primary)] hover:underline">Day by day →</Link></span>}>
        {jobs.length === 0 ? (
          <div className="p-4"><EmptyState icon="inbox" title="No imports yet" compact>{sap ? 'Download a template above, or start with your SAP export: its columns are matched automatically.' : 'Download a template above, or start with your Zoho export or spreadsheet: common column names are matched automatically.'}</EmptyState></div>
        ) : (
          <ResponsiveTable>
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--ejo-border)] text-left text-[var(--ejo-text-muted)]">
                  <th className="px-4 py-3 font-medium">Import</th>
                  <th className="px-4 py-3 font-medium">File</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 text-right font-medium">Rows</th>
                  <th className="px-4 py-3 text-right font-medium">Added</th>
                  <th className="px-4 py-3 text-right font-medium">Staged file</th>
                  <th className="px-4 py-3 font-medium">By</th>
                </tr>
              </thead>
              <tbody>
                {jobs.map((j) => {
                  const st = importStatus(j.status);
                  return (
                    <tr key={j.id} className="border-b border-[var(--ejo-border)] last:border-0">
                      <td className="px-4 py-3"><Link href={`/data-exchange/imports/${j.id}`} className="font-medium text-[var(--ejo-primary)] hover:underline">{j.number}</Link><span className="block text-xs text-[var(--ejo-text-muted)]">{ENTITIES[j.entity].label}</span></td>
                      <td className="max-w-[16rem] truncate px-4 py-3 text-[var(--ejo-text)]">{j.fileName}</td>
                      <td className="px-4 py-3"><StatusChip label={st.label} tone={st.tone} /></td>
                      <td className="px-4 py-3 text-right tabular-nums text-[var(--ejo-text)]">{nf(j.fileRows)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-[var(--ejo-text)]">{nf(j.createdRows)}</td>
                      <td className="px-4 py-3 text-right tabular-nums text-[var(--ejo-text)]">{bytesText(j.stagedBytes)}{j.rowsReleasedAt ? <span className="block text-xs text-[var(--ejo-text-muted)]">released</span> : null}</td>
                      <td className="px-4 py-3 text-[var(--ejo-text-muted)]">{j.createdBy}<span className="block text-xs">{formatDateTimeCompact(j.createdAt)}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </ResponsiveTable>
        )}
        {jobs.length === 30 ? <div className="border-t border-[var(--ejo-border)] p-3 text-center"><Link href={`/data-exchange?before=${encodeURIComponent(jobs[jobs.length - 1]!.createdAt.toISOString())}`} className="text-sm font-medium text-[var(--ejo-primary)] hover:underline">View older imports</Link></div> : null}
      </SectionCard>

      <SectionCard icon="layers" title="Space used by staged files" description={`Each import keeps a copy of its file while it is checked, approved and loaded. Once it is finished — and Finance has confirmed the totals, where needed — the copy is released after ${staging.days === 0 ? 'no set period (kept for ever)' : `${staging.days} days`}. The summary, every row’s outcome, rejected rows and what undo needs are kept.`}>
        <div className="flex flex-wrap items-end justify-between gap-4">
          <p className="text-sm text-[var(--ejo-text)]"><span className="text-2xl font-semibold tabular-nums">{bytesText(staging.totalBytes)}</span> <span className="text-[var(--ejo-text-muted)]">in staged files now</span></p>
          {staging.canSet ? <StagingSettings days={staging.days} /> : null}
        </div>
      </SectionCard>

      <DatabaseSpaceCard space={space} />
    </div>
  );
}
