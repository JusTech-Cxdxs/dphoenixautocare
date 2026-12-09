import Link from 'next/link';

type Props = { jobCardId: string; checkIn: boolean; photos: number; workPhotos: boolean; estimate: boolean; invoice: string | null; receipts: { id: string; number: string }[] };

/** Everything kept for this visit, in one place: the check-in record and its photos, the work photos, the estimate, the invoice and each receipt. */
export function VisitDocuments({ jobCardId, checkIn, photos, workPhotos, estimate, invoice, receipts }: Props) {
  const base = `/customer-portal/dashboard/services/jc/${jobCardId}`;
  const items: { key: string; href: string; label: string; note?: string }[] = [];
  if (checkIn) items.push({ key: 'check-in', href: '#check-in', label: 'Check-in record', note: photos ? `${photos} photo${photos === 1 ? '' : 's'}` : undefined });
  if (workPhotos) items.push({ key: 'work', href: '#work-photos', label: 'Work photos' });
  if (estimate) items.push({ key: 'estimate', href: '#estimate', label: 'Estimate' });
  if (invoice) items.push({ key: 'invoice', href: `${base}/invoice`, label: `Invoice ${invoice}`, note: 'View, print or save as PDF' });
  for (const r of receipts) items.push({ key: r.id, href: `${base}/receipt/${r.id}`, label: `Receipt ${r.number}`, note: 'View, print or save as PDF' });
  if (!items.length) return null;
  return (
    <section className="rounded-[var(--ejo-radius-xl)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 sm:p-6" data-testid="visit-documents">
      <h2 className="text-base font-semibold text-[var(--ejo-text)]">Photos and documents for this visit</h2>
      <ul className="mt-3 divide-y divide-[var(--ejo-border)]">
        {items.map((i) => (
          <li key={i.key} className="flex flex-wrap items-baseline justify-between gap-2 py-2.5 text-sm">
            <Link href={i.href} className="font-semibold text-[var(--ejo-primary)] underline">{i.label}</Link>
            {i.note ? <span className="text-xs text-[var(--ejo-text-muted)]">{i.note}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
