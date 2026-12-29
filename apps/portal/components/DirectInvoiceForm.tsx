'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { vehicleRef } from '@ejo/utils/vehicle-ref';
import { parseQuantity, shownKobo } from '@ejo/utils/billing';
import { CustomerSearchField } from './CustomerSearchField';
import { LoadingLink } from './LoadingLink';
import { listVehiclesForCustomer, type VehicleSearchResult } from '@/lib/actions/workshop';
import { addDirectInvoiceVehicle, directInvoiceVehicle, issueDirectInvoice } from '@/lib/actions/direct-invoice';
import { ENTRY_TYPE_LABEL, EVERYDAY_TYPES, entryTotals, parseMoney, type EntryType } from '@/lib/estimate-entry';

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const field = 'min-h-11 w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-sm text-[var(--ejo-text)]';
const label = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';

type Row = { key: number; type: EntryType; description: string; quantity: string; price: string };
const blank = (key: number): Row => ({ key, type: 'EXTERNAL_PART', description: '', quantity: '1', price: '' });
const token = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`);

/**
 * Phase 5: the direct invoice, phone first. The customer (the same search and masking as a Job Card), the vehicle,
 * the items, then Issue: one screen. A second tap, or the page sent twice, gives the same invoice (the page's token).
 */
export function DirectInvoiceForm({ vat, discountHint }: { vat: { vatEnabled: boolean; vatRate: number }; discountHint: string | null }) {
  const router = useRouter();
  const [pageToken] = useState(token);
  const [customerId, setCustomerId] = useState('');
  const [vehicles, setVehicles] = useState<VehicleSearchResult[] | null>(null);
  const [vehicleId, setVehicleId] = useState('');
  const [openJob, setOpenJob] = useState<{ id: string; jobNumber: string } | null>(null);
  const [rows, setRows] = useState<Row[]>([blank(1)]);
  const nextKey = useRef(2);
  const [withVat, setWithVat] = useState(true);
  const [showDiscount, setShowDiscount] = useState(false);
  const [discount, setDiscount] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ kind: 'zero' | 'over-limit'; text: string } | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  // Row 20: add the vehicle here (make and model; plate and colour optional), without leaving the invoice.
  const [adding, setAdding] = useState(false);
  const [newVehicle, setNewVehicle] = useState({ make: '', model: '', colour: '', plateNumber: '' });
  const [addBusy, setAddBusy] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);
  async function addVehicle() {
    if (addBusy) return;
    setAddError(null);
    if (!newVehicle.make.trim() && !newVehicle.model.trim() && !newVehicle.plateNumber.trim()) return setAddError('Enter the make, the model or the plate (the rest can wait).');
    setAddBusy(true);
    try {
      const r = await addDirectInvoiceVehicle({ customerId, ...newVehicle });
      if (!r.ok) return setAddError(r.message);
      setVehicles((vs) => [r.vehicle, ...(vs ?? [])]);
      setVehicleId(r.vehicle.id);
      setAdding(false);
      setNewVehicle({ make: '', model: '', colour: '', plateNumber: '' });
    } catch {
      setAddError('Could not add the vehicle. Try again.');
    } finally {
      setAddBusy(false);
    }
  }
  const sending = useRef(false);

  useEffect(() => {
    setVehicles(null); setVehicleId(''); setOpenJob(null);
    if (!customerId) return;
    let live = true;
    listVehiclesForCustomer(customerId).then((v) => { if (live) { setVehicles(v); setVehicleId(v[0]?.id ?? ''); } }).catch(() => { if (live) setVehicles([]); });
    return () => { live = false; };
  }, [customerId]);

  useEffect(() => {
    setOpenJob(null);
    if (!vehicleId) return;
    let live = true;
    directInvoiceVehicle(vehicleId).then((r) => { if (live) setOpenJob(r.openJob); }).catch(() => {});
    return () => { live = false; };
  }, [vehicleId]);

  const lines = useMemo(() => rows
    .filter((r) => r.description.trim() || r.price.trim())
    .map((r) => ({ type: r.type, description: r.description.trim(), quantity: parseQuantity(r.quantity) ?? Number.NaN, unitPrice: r.price.trim() ? parseMoney(r.price) : null, unitOfMeasure: null, section: null })), [rows]);
  const discountAmount = showDiscount ? parseMoney(discount) ?? 0 : 0;
  const totals = useMemo(() => entryTotals({ lines: lines.map((l) => ({ ...l, quantity: Number.isFinite(l.quantity) ? l.quantity : 0 })), discountAmount, vatOn: withVat }, vat), [lines, discountAmount, withVat, vat]);

  const change = (key: number, patch: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); setConfirm(null); setConfirmed(false); setError(null); };

  async function issue() {
    if (sending.current) return;
    setError(null);
    if (!customerId) return setError('Choose the customer.');
    if (!vehicleId) return setError(vehicles && vehicles.length === 0 ? 'This customer has no vehicle on record: add it above (make and model are enough).' : 'Choose the vehicle.');
    sending.current = true; setBusy(true);
    try {
      const r = await issueDirectInvoice({
        token: pageToken, customerId, vehicleId,
        entry: { lines, discountAmount, discountReason: showDiscount ? reason : '', vatOn: withVat },
        shownTotalKobo: shownKobo(totals.total),
        confirmZero: confirm?.kind === 'zero' && confirmed,
        confirmOverLimit: confirm?.kind === 'over-limit' && confirmed,
      });
      if (r.ok) { router.push(`/workshop/job-cards/${r.jobCardId}?status=invoice-issued`); return; }
      if (r.confirm) { setConfirm({ kind: r.confirm, text: r.error }); setConfirmed(false); } else setError(r.error);
    } catch {
      setError('The invoice could not be issued just now. Check your connection and tap Issue again: it will not be issued twice.');
    } finally {
      sending.current = false; setBusy(false);
    }
  }

  return (
    <div className="space-y-5" data-testid="direct-invoice-form">
      <section className="space-y-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4">
        <div>
          <span className={label}>Customer</span>
          <CustomerSearchField name="customerId" onSelect={(id) => { setCustomerId(id); setConfirm(null); setConfirmed(false); setError(null); }} />
        </div>
        {customerId ? (
          <div>
            <label className={label} htmlFor="direct-vehicle">Vehicle</label>
            {vehicles === null ? <p className="text-sm text-[var(--ejo-text-muted)]">Loading the vehicles…</p> : vehicles.length === 0 ? (
              <p className="text-sm text-[var(--ejo-warning)]" data-testid="direct-no-vehicle">This customer has no vehicle on record yet: add it below.</p>
            ) : (
              <select id="direct-vehicle" className={field} value={vehicleId} onChange={(e) => setVehicleId(e.target.value)} data-testid="direct-vehicle">
                {vehicles.map((v) => <option key={v.id} value={v.id}>{vehicleRef(v, true)} — {[v.year, v.make, v.model].filter(Boolean).join(' ') || 'Vehicle'}</option>)}
              </select>
            )}
            {vehicles !== null && (adding || vehicles.length === 0) ? (
              <div className="mt-2 grid grid-cols-2 gap-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3" data-testid="direct-add-vehicle">
                <input className={field} aria-label="Make" placeholder="Make" value={newVehicle.make} onChange={(e) => setNewVehicle({ ...newVehicle, make: e.target.value })} data-testid="direct-add-make" />
                <input className={field} aria-label="Model" placeholder="Model" value={newVehicle.model} onChange={(e) => setNewVehicle({ ...newVehicle, model: e.target.value })} data-testid="direct-add-model" />
                <input className={field} aria-label="Colour (optional)" placeholder="Colour (optional)" value={newVehicle.colour} onChange={(e) => setNewVehicle({ ...newVehicle, colour: e.target.value })} data-testid="direct-add-colour" />
                <input className={field} aria-label="Plate number (optional)" placeholder="Plate (optional)" value={newVehicle.plateNumber} onChange={(e) => setNewVehicle({ ...newVehicle, plateNumber: e.target.value })} data-testid="direct-add-plate" />
                <p className="col-span-2 text-xs text-[var(--ejo-text-muted)]">With no plate, the vehicle gets the workshop’s own number, printed on the invoice.</p>
                {addError ? <p className="col-span-2 text-sm text-[var(--ejo-error)]" role="alert" data-testid="direct-add-error">{addError}</p> : null}
                <button type="button" onClick={addVehicle} disabled={addBusy} className="col-span-2 inline-flex min-h-11 items-center justify-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white disabled:opacity-60" data-testid="direct-add-save">{addBusy ? 'Adding…' : 'Add this vehicle'}</button>
              </div>
            ) : vehicles !== null ? (
              <button type="button" onClick={() => setAdding(true)} className="mt-2 text-sm font-medium text-[var(--ejo-primary)] hover:underline" data-testid="direct-add-vehicle-open">+ Another vehicle</button>
            ) : null}
          </div>
        ) : null}
        {openJob ? (
          <p className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-info)]/10 px-3 py-2 text-sm text-[var(--ejo-text)]" data-testid="direct-open-job">
            This vehicle has an open job, <LoadingLink href={`/workshop/job-cards/${openJob.id}`} className="font-semibold text-[var(--ejo-primary)] hover:underline">{openJob.jobNumber}</LoadingLink>. You can still issue this invoice: that job is not changed, closed or released.
          </p>
        ) : null}
      </section>

      <section className="space-y-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4" aria-label="Items">
        <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Items</h2>
        {rows.map((r, i) => (
          <div key={r.key} className="grid grid-cols-2 gap-2 border-b border-[var(--ejo-border)] pb-3 last:border-0 sm:grid-cols-[8rem_minmax(0,1fr)_5rem_8rem_auto]" data-testid="direct-line">
            <select aria-label={`Item ${i + 1}: kind`} className={field} value={r.type} onChange={(e) => change(r.key, { type: e.target.value as EntryType })}>
              {EVERYDAY_TYPES.map((t) => <option key={t} value={t}>{ENTRY_TYPE_LABEL[t]}</option>)}
            </select>
            <input aria-label={`Item ${i + 1}: description`} className={`${field} col-span-2 sm:col-span-1`} placeholder="What it is" value={r.description} maxLength={300} onChange={(e) => change(r.key, { description: e.target.value })} />
            <input aria-label={`Item ${i + 1}: quantity`} className={field} inputMode="decimal" value={r.quantity} onChange={(e) => change(r.key, { quantity: e.target.value })} />
            <input aria-label={`Item ${i + 1}: unit price`} className={field} inputMode="decimal" placeholder="Price ₦" value={r.price} onChange={(e) => change(r.key, { price: e.target.value })} />
            {rows.length > 1 ? (
              <button type="button" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-xs text-[var(--ejo-text-muted)]" onClick={() => setRows((rs) => rs.filter((x) => x.key !== r.key))} aria-label={`Remove item ${i + 1}`}>Remove</button>
            ) : null}
          </div>
        ))}
        <button type="button" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)]" onClick={() => setRows((rs) => [...rs, blank(nextKey.current++)])} data-testid="direct-add-line">+ Add an item</button>
        <div className="flex flex-wrap items-center gap-4 text-sm">
          {vat.vatEnabled ? (
            <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={withVat} onChange={(e) => { setWithVat(e.target.checked); setConfirm(null); }} /> VAT ({vat.vatRate}%)</label>
          ) : null}
          <label className="inline-flex min-h-11 items-center gap-2"><input type="checkbox" checked={showDiscount} onChange={(e) => { setShowDiscount(e.target.checked); setConfirm(null); }} /> A discount</label>
        </div>
        {showDiscount ? (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <input aria-label="Discount (₦)" className={field} inputMode="decimal" placeholder="Discount ₦" value={discount} onChange={(e) => setDiscount(e.target.value)} />
            <input aria-label="Reason for the discount" className={field} placeholder="Reason for the discount" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
            {discountHint ? <p className="text-xs text-[var(--ejo-text-muted)] sm:col-span-2">{discountHint}</p> : null}
          </div>
        ) : null}
        <dl className="space-y-1 border-t border-[var(--ejo-border)] pt-3 text-sm">
          <div className="flex justify-between"><dt className="text-[var(--ejo-text-muted)]">Subtotal</dt><dd className="tabular-nums">{naira(totals.subtotal)}</dd></div>
          {totals.discountAmount > 0 ? <div className="flex justify-between"><dt className="text-[var(--ejo-text-muted)]">Discount</dt><dd className="tabular-nums">−{naira(totals.discountAmount)}</dd></div> : null}
          {totals.vatAmount > 0 ? <div className="flex justify-between"><dt className="text-[var(--ejo-text-muted)]">VAT ({totals.vatRate}%)</dt><dd className="tabular-nums">{naira(totals.vatAmount)}</dd></div> : null}
          <div className="flex justify-between text-base font-bold"><dt>Total</dt><dd className="tabular-nums" data-testid="direct-total">{naira(totals.total)}</dd></div>
        </dl>
      </section>

      {confirm ? (
        <div className="space-y-2 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/50 bg-[var(--ejo-warning)]/10 p-3 text-sm text-[var(--ejo-text)]" role="alert" data-testid={`direct-confirm-${confirm.kind}`}>
          <p>{confirm.text}</p>
          <label className="inline-flex min-h-11 items-center gap-2 font-medium"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> {confirm.kind === 'zero' ? 'Issue it at ₦0.00' : 'Issue it over the credit limit'}</label>
        </div>
      ) : null}
      {error ? <p className="rounded-[var(--ejo-radius-md)] bg-[var(--ejo-error)]/10 px-3 py-2 text-sm text-[var(--ejo-error)]" role="alert" data-testid="direct-error">{error}</p> : null}
      <button type="button" onClick={issue} disabled={busy || (Boolean(confirm) && !confirmed)} className="min-h-12 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 text-base font-semibold text-white hover:opacity-90 disabled:opacity-60 sm:w-auto" data-testid="direct-issue">
        {busy ? 'Issuing…' : `Issue the invoice (${naira(totals.total)})`}
      </button>
      <p className="text-xs text-[var(--ejo-text-muted)]">The customer is emailed a copy if they have an email address. A mistake is put right with a credit note on the invoice.</p>
    </div>
  );
}
