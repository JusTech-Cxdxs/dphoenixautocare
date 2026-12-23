import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { PageRedirect } from '@/components/PageRedirect';
import { ENTITIES, entityInEdition, isEntityKey } from '@/lib/data-exchange/fields';
import { featureOn } from '@/lib/modules';
import { ImportUploader } from '@/components/data-exchange/ImportUploader';
import { listImportBranches } from '@/lib/actions/data-exchange';
import { PageHeader, SectionCard } from '@/components/ui';

export const dynamic = 'force-dynamic';

/** Step 1: choose the file. It is read in the browser and staged; nothing live changes. */
export default async function NewImportPage({ searchParams }: { searchParams: Promise<{ entity?: string }> }) {
  const refused = await layoutGuardAny(['dataexchange.import.run'], '/data-exchange/new');
  if (refused) return refused;
  const { entity } = await searchParams;
  // A kind of record whose module is switched off in this edition (lib/modules.ts) is not offered.
  if (!isEntityKey(entity) || !entityInEdition(entity)) return <PageRedirect to="/data-exchange" />;
  const sap = featureOn('sap');
  const def = ENTITIES[entity];
  const branches = def.branch ? await listImportBranches(def.branchArea ?? 'store') : undefined;
  return (
    <div className="w-full space-y-6 p-4 sm:p-8">
      <PageHeader icon="layers" back={{ href: '/data-exchange', label: 'Back to Data Exchange' }} title={`Import ${def.key === 'stock' ? 'opening stock' : def.key === 'jobs' ? 'job and service history from before EJO' : def.key === 'invoices' ? `invoice history${sap ? ' from SAP' : ''}` : def.key === 'registers' ? 'production, QC and PDI registers' : def.plural}`} description={def.description} />
      <SectionCard icon="file" title="Choose the file" description={`Nothing changes in the system until the file has been checked and approved.${def.after ? ` Load the ${ENTITIES[def.after].plural} file first: each ${def.noun} is linked to its ${ENTITIES[def.after].noun}.` : ''}`}>
        <ImportUploader entity={entity} entityLabel={def.label} branches={branches} needsBranch={Boolean(def.branch)} needsDate={entity === 'stock'} needsKind={entity === 'registers'} />
        <p className="mt-4 text-xs text-[var(--ejo-text-muted)]">No file yet? <a className="font-medium text-[var(--ejo-primary)] hover:underline" href={`/data-exchange/templates/${entity}`}>Download the Excel template</a> — it explains every column.{sap ? ' SAP exports can be used as they are.' : ' Zoho exports can be used as they are.'}</p>
      </SectionCard>
    </div>
  );
}
