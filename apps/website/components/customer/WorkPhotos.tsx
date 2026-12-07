import type { CustomerWorkPhotos } from '@/lib/customer-portal/check-in';

const fmt = (d: Date) => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

function Photos({ jobCardId, photos }: { jobCardId: string; photos: { id: string; label: string; takenAt: Date }[] }) {
  return (
    <ul className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
      {photos.map((p) => (
        <li key={p.id} className="overflow-hidden rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)]">
          <a href={`/api/customer/job-cards/${jobCardId}/photos/${p.id}`} target="_blank" rel="noopener noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element -- served by the portal's own access-checked route */}
            <img src={`/api/customer/job-cards/${jobCardId}/photos/${p.id}`} alt={`${p.label} photo`} loading="lazy" className="aspect-[4/3] w-full object-cover" />
          </a>
          <p className="p-2 text-xs text-[var(--ejo-text-muted)]"><span className="font-medium text-[var(--ejo-text)]">{p.label}</span><br />{fmt(p.takenAt)}</p>
        </li>
      ))}
    </ul>
  );
}

/** The work done on the customer's vehicle, repair by repair, with the before and after photos and the old part; then the release photos. */
export function WorkPhotos({ jobCardId, work }: { jobCardId: string; work: CustomerWorkPhotos }) {
  return (
    <section id="work-photos" className="scroll-mt-24 rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6" data-testid="customer-work-photos">
      <h2 className="text-base font-semibold text-[var(--ejo-text)]">The work on your vehicle</h2>
      <p className="mt-1 text-sm text-[var(--ejo-text-muted)]">Photos taken by the workshop as each repair was done.</p>
      {work.repairs.map((r) => (
        <div key={r.id} className="mt-4 border-t border-[var(--ejo-border)] pt-3" data-testid="customer-repair">
          <h3 className="text-sm font-semibold text-[var(--ejo-text)]">{r.description}</h3>
          {r.oldPart ? <p className="text-xs text-[var(--ejo-text-muted)]">Old part: {r.oldPart}{r.oldPartWhere ? ` (${r.oldPartWhere.toLowerCase()})` : ''}</p> : null}
          {r.photos.length ? <Photos jobCardId={jobCardId} photos={r.photos} /> : null}
        </div>
      ))}
      {work.release.length ? (
        <div className="mt-4 border-t border-[var(--ejo-border)] pt-3">
          <h3 className="text-sm font-semibold text-[var(--ejo-text)]">At release</h3>
          <Photos jobCardId={jobCardId} photos={work.release} />
        </div>
      ) : null}
    </section>
  );
}
