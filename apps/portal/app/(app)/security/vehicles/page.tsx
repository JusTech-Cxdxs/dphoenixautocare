import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { canFindPrivate, canRevealPrivate } from '@/lib/private-customers';
import { searchRowMatches } from '@/lib/private-mask';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { JobRef } from '@/components/JobRef';
import { listVehiclesClearedToLeave } from '@/lib/actions/security';
import { LoadingLink } from '@/components/LoadingLink';
import { SecurityNav } from '@/components/SecurityNav';
import { SecurityTable } from '@/components/SecurityTable';
import { formatDateTimeCompact } from '@/lib/utils/format-date';
import { pluralize } from '@/lib/utils/pluralize';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { HeaderAction, PageHeader } from '@/components/ui';

export default async function ClearedToLeavePage({ searchParams }: { searchParams: Promise<{ q?: string; kind?: string }> }) {
  const refused = await layoutGuardAny(['security.view'], '/security/vehicles');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { q, kind } = await searchParams;
  const all = await listVehiclesClearedToLeave();
  const term = (q ?? '').trim().toLowerCase();
  // A private client: found by the record's number, the workshop number or the P-number only (lib/private-mask.ts).
  const findPrivate = await canFindPrivate();
  const matched = all.filter((v) => searchRowMatches(term, {
    isPrivate: v.isPrivate,
    privateNumber: v.privateNumber,
    open: [vehicleTag(v.vehicle, reveal), v.vehicle.chassisNumber, v.customer, v.collectedBy, v.vehicle.make, v.vehicle.model],
    own: [v.number, v.vehicle.workshopNumber],
  }, findPrivate));
  const k = kind === 'job-card' ? 'JOB_CARD' : kind === 'vehicle-service' ? 'VEHICLE_SERVICE' : null;
  const rows = matched.filter((v) => !k || v.kind === k);
  const tabs: [string, string, number][] = [['all', 'All', matched.length], ['job-card', 'Job Cards', matched.filter((v) => v.kind === 'JOB_CARD').length], ['vehicle-service', 'Vehicle Services', matched.filter((v) => v.kind === 'VEHICLE_SERVICE').length]];
  const link = 'text-[var(--ejo-primary)] hover:underline';
  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        icon="car"
        title="Vehicles cleared to leave"
        description={<>{pluralize(all.length, 'vehicle')} released by the Workshop and waiting at the gate. A vehicle not on this list has not been released.</>}
        actions={<HeaderAction href="/security/vehicles/exits" icon="history" variant="secondary">Exit history</HeaderAction>}
      />
      <SecurityNav active="/security/vehicles" />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        {tabs.map(([key, l, n]) => (
          <LoadingLink key={key} href={`/security/vehicles?kind=${key}${q ? `&q=${encodeURIComponent(q)}` : ''}`} className={`rounded-full px-3 py-1 text-xs font-medium ${(k === null ? 'all' : kind) === key ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)]'}`}>{l} ({n})</LoadingLink>
        ))}
        <form className="flex w-full gap-2 sm:ml-auto sm:w-auto">
          {kind ? <input type="hidden" name="kind" value={kind} /> : null}
          <LiveSearchInput name="q" defaultValue={q ?? ''} placeholder="Search plate, VIN, JC / SV, customer, collector…" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-1.5 text-sm text-[var(--ejo-text)] sm:w-80" />
        </form>
      </div>
      <SecurityTable headers={['Record', 'Vehicle', 'Plate / VIN', 'Customer', 'Released', 'Collected by', '']} widths={['13%', '17%', '17%', '17%', '13%', '12%', '11%']} empty={rows.length ? null : term || k ? 'No vehicles match.' : 'No vehicles waiting to leave.'}>
        {rows.map((v) => (
          <tr key={`${v.kind}-${v.id}`}>
            <td><JobRef kind={v.kind} id={v.id} number={v.number} className={`font-medium ${link}`} />{v.cancelled ? <span className="block text-xs text-[var(--ejo-text-muted)]">handed back</span> : null}</td>
            <td>{[v.vehicle.make, v.vehicle.model].filter(Boolean).join(' ') || 'Vehicle'}</td>
            <td><span className="font-medium">{vehicleTag(v.vehicle, reveal) ?? '—'}</span>{v.vehicle.chassisNumber ? <span className="block text-xs text-[var(--ejo-text-muted)]">{v.vehicle.chassisNumber}</span> : null}</td>
            <td>{v.customer}</td>
            <td className="text-xs">{v.releasedAt ? formatDateTimeCompact(v.releasedAt) : '—'}</td>
            <td className="text-xs">{v.collectedBy ?? '—'}</td>
            <td><LoadingLink href={`/security/vehicles/release/${v.kind === 'JOB_CARD' ? 'job-card' : 'vehicle-service'}/${v.id}`} className="inline-block rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-2.5 py-1 text-xs font-medium text-white hover:opacity-90">Confirm exit</LoadingLink></td>
          </tr>
        ))}
      </SecurityTable>
    </div>
  );
}
