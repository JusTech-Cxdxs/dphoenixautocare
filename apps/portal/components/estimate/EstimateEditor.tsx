'use client';

import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { saveEstimateAction } from '@/lib/actions/workshop-form-handlers';
import { cleanPrefill, ESTIMATE_PREFILL_EVENT } from '@/lib/enyo/predict/prefill';
import { DEFAULT_TYPE, ENTRY_TYPES, ENTRY_TYPE_LABEL, EVERYDAY_TYPES, MAX_DESCRIPTION, MAX_LINES, entryTotals, isEntryType, lineTotal, parseMoney, parsePastedLines, type EntryType } from '@/lib/estimate-entry';

/**
 * Writing an estimate: one list of lines (description, quantity, unit price,
 * line total), Part or Labour on each, and the figures always in view. A
 * table on a tablet or computer; on a phone each line is a card with large
 * fields and the total stays at the bottom of the screen. Enter moves to the
 * next line, "Add a line" is one tap, and several lines can be pasted at once.
 * Nothing is saved until Save estimate, which sends the whole estimate in
 * one step (lib/actions/workshop.ts, saveEstimate) — the same rules as ever.
 */
export type EditorLine = {
  id?: string;
  type: EntryType;
  description: string;
  quantity: number;
  unitPrice: number | null;
  unitOfMeasure?: string | null;
  /** Entered by someone else and not this person's to change. */
  locked?: boolean;
};

type Row = { key: string; id?: string; type: EntryType; description: string; quantity: string; price: string; unit: string; locked: boolean };

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
let nextKey = 0;
const newKey = () => `n${(nextKey += 1)}`;
const blankRow = (): Row => ({ key: newKey(), type: DEFAULT_TYPE, description: '', quantity: '1', price: '', unit: '', locked: false });
const toRow = (l: EditorLine): Row => ({ key: l.id ?? newKey(), id: l.id, type: l.type, description: l.description, quantity: String(l.quantity), price: l.unitPrice === null ? '' : String(l.unitPrice), unit: l.unitOfMeasure ?? '', locked: Boolean(l.locked) });
const priceOf = (r: Row): number | null => (r.price.trim() === '' ? null : parseMoney(r.price));
const quantityOf = (r: Row): number => (/^\d+$/.test(r.quantity.trim()) ? Number(r.quantity.trim()) : NaN);

const FIELD = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-base text-[var(--ejo-text)] placeholder:text-[var(--ejo-text-muted)] focus:border-[var(--ejo-primary)] focus:outline-none disabled:opacity-60 min-h-12 md:min-h-10 md:text-sm';
const LABEL = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)] md:sr-only';

export function EstimateEditor({
  jobCardId, lines, discountAmount, discountReason, vat, vatOn, mileage, canAdd, canPrice, discountNote, suggestions = [],
}: {
  jobCardId: string;
  lines: EditorLine[];
  discountAmount: number;
  discountReason: string;
  /** The organisation's VAT (Billing & tax). */
  vat: { enabled: boolean; rate: number };
  vatOn: boolean;
  mileage: number | null;
  /** New lines only while the estimate is a draft. */
  canAdd: boolean;
  /** The kinds of line this person may price (the server checks again). */
  canPrice: EntryType[];
  discountNote?: string;
  suggestions?: string[];
}) {
  const router = useRouter();
  const [rows, setRows] = useState<Row[]>(() => (lines.length ? lines.map(toRow) : canAdd ? [blankRow()] : []));
  const [discount, setDiscount] = useState(discountAmount > 0 ? String(discountAmount) : '');
  const [reason, setReason] = useState(discountReason);
  const [withVat, setWithVat] = useState(vatOn);
  const [km, setKm] = useState(mileage === null ? '' : String(mileage));
  const [more, setMore] = useState(() => lines.some((l) => !EVERYDAY_TYPES.includes(l.type) || Boolean(l.unitOfMeasure)));
  const [showDiscount, setShowDiscount] = useState(discountAmount > 0);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startSave] = useTransition();
  const focusKey = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  const touch = useCallback(() => { setDirty(true); setSaved(false); setError(null); }, []);
  const change = (key: string, patch: Partial<Row>) => { setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...patch } : r))); touch(); };

  // A new line takes the cursor in its description.
  useEffect(() => {
    if (!focusKey.current) return;
    list.current?.querySelector<HTMLInputElement>(`[data-row="${focusKey.current}"] [data-field="description"]`)?.focus();
    focusKey.current = null;
  }, [rows]);

  // Leaving with unsaved lines asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const addAfter = useCallback((key?: string, filled?: Partial<Row>) => {
    const row = { ...blankRow(), ...filled };
    focusKey.current = row.key;
    setRows((rs) => {
      if (rs.length >= MAX_LINES) return rs;
      const at = key ? rs.findIndex((r) => r.key === key) : rs.length - 1;
      return [...rs.slice(0, at + 1), row, ...rs.slice(at + 1)];
    });
  }, []);

  // Enyo's suggested lines land here as a new line (never saved until Save estimate).
  useEffect(() => {
    if (!canAdd) return;
    const onPrefill = (e: Event) => {
      const p = cleanPrefill((e as CustomEvent<unknown>).detail, { wholeQuantity: true });
      if (!p || !isEntryType(p.type)) return;
      const filled: Partial<Row> = { type: p.type, description: p.description ?? '', quantity: String(p.quantity ?? 1), price: p.unitPrice == null ? '' : String(p.unitPrice) };
      setRows((rs) => {
        const spare = rs.find((r) => !r.locked && !r.description.trim() && !r.price.trim());
        if (spare) return rs.map((r) => (r.key === spare.key ? { ...r, ...filled } : r));
        return rs.length >= MAX_LINES ? rs : [...rs, { ...blankRow(), ...filled }];
      });
      if (!EVERYDAY_TYPES.includes(p.type)) setMore(true);
      touch();
    };
    window.addEventListener(ESTIMATE_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(ESTIMATE_PREFILL_EVENT, onPrefill);
  }, [canAdd, touch]);

  const onEnter = (e: KeyboardEvent<HTMLInputElement>, row: Row) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const at = rows.findIndex((r) => r.key === row.key);
    const next = rows.slice(at + 1).find((r) => !r.locked);
    if (next) list.current?.querySelector<HTMLInputElement>(`[data-row="${next.key}"] [data-field="description"]`)?.focus();
    else if (canAdd && (row.description.trim() || row.price.trim())) { addAfter(row.key); touch(); }
  };

  // Several lines pasted at once (a spreadsheet, a WhatsApp note): one estimate line per line of text.
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, row: Row) => {
    const text = e.clipboardData.getData('text');
    if (!canAdd || !/[\n\t]/.test(text.trim())) return;
    const pasted = parsePastedLines(text);
    if (pasted.length === 0) return;
    e.preventDefault();
    const fresh: Row[] = pasted.map((l) => ({ ...blankRow(), type: l.type, description: l.description, quantity: String(l.quantity), price: l.unitPrice === null ? '' : String(l.unitPrice) }));
    setRows((rs) => {
      const at = rs.findIndex((r) => r.key === row.key);
      const replace = !row.description.trim() && !row.price.trim();
      return [...rs.slice(0, replace ? at : at + 1), ...fresh, ...rs.slice(at + 1)].slice(0, MAX_LINES);
    });
    touch();
  };

  const figures = useMemo(() => {
    const priced = rows.map((r) => ({ type: r.type, description: r.description, quantity: quantityOf(r) || 0, unitPrice: priceOf(r) }));
    return entryTotals({ lines: priced, discountAmount: parseMoney(discount) ?? 0, vatOn: withVat }, { vatEnabled: vat.enabled, vatRate: vat.rate });
  }, [rows, discount, withVat, vat.enabled, vat.rate]);

  // What the save would refuse, said on the line before pressing Save.
  const problemOf = (r: Row): string | null => {
    if (!r.description.trim() && !r.price.trim()) return null;
    if (!r.description.trim()) return 'Say what this line is.';
    if (!Number.isInteger(quantityOf(r)) || quantityOf(r) < 1) return 'The quantity is a whole number, 1 or more.';
    if (r.price.trim() !== '' && priceOf(r) === null) return 'Enter the price in figures, for example 45,000.';
    return null;
  };
  const firstProblem = rows.map(problemOf).find(Boolean) ?? null;
  const filledCount = rows.filter((r) => r.description.trim() || r.price.trim()).length;

  const save = () => {
    if (firstProblem) { setError(firstProblem); return; }
    const d = discount.trim() === '' ? 0 : parseMoney(discount);
    if (d === null) { setError('Enter the discount in figures, for example 5,000.'); return; }
    if (km.trim() !== '' && !/^\d+$/.test(km.trim())) { setError('Enter the mileage as a whole number of kilometres.'); return; }
    const entry = {
      lines: rows.filter((r) => r.description.trim() || r.price.trim()).map((r) => ({ id: r.id, type: r.type, description: r.description.trim(), quantity: quantityOf(r), unitPrice: priceOf(r), unitOfMeasure: r.unit.trim() || null })),
      discountAmount: d,
      discountReason: reason.trim(),
      vatOn: withVat,
      mileage: km.trim() === '' ? null : Number(km.trim()),
    };
    startSave(async () => {
      const result = await saveEstimateAction(jobCardId, entry);
      if (!result.ok) { setError(result.error); return; }
      setDirty(false);
      setSaved(true);
      router.refresh();
    });
  };

  const types = more ? ENTRY_TYPES : EVERYDAY_TYPES;

  return (
    <div className="mt-3" data-testid="estimate-editor">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="w-full sm:w-56">
          <label htmlFor="estimate-mileage" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Mileage at check-in (km)</label>
          <input id="estimate-mileage" inputMode="numeric" value={km} onChange={(e) => { setKm(e.target.value.replace(/[^\d]/g, '')); touch(); }} placeholder="e.g. 88500" className={FIELD} />
        </div>
        <button type="button" onClick={() => setMore((v) => !v)} aria-pressed={more} className="min-h-10 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">
          More
        </button>
      </div>
      {more ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">More: other kinds of line (an outside job, a workshop job, sundries) and a unit such as litres or pcs. None of it is needed to save or send an estimate.</p> : null}

      <div ref={list} className="mt-4" role="group" aria-label="Estimate lines">
        <div className={`hidden gap-2 border-b border-[var(--ejo-border)] pb-2 text-left text-xs font-medium text-[var(--ejo-text-muted)] md:grid ${more ? 'md:grid-cols-[minmax(0,1fr)_9.5rem_4.5rem_5.5rem_8.5rem_8rem_2.5rem]' : 'md:grid-cols-[minmax(0,1fr)_9.5rem_4.5rem_8.5rem_8rem_2.5rem]'}`} aria-hidden="true">
          <span>Description</span><span>Part or labour</span><span className="text-right">Quantity</span>{more ? <span>Unit</span> : null}<span className="text-right">Unit price</span><span className="text-right">Line total</span><span />
        </div>
        {rows.length === 0 ? <p className="py-3 text-sm text-[var(--ejo-text-muted)]">No estimate lines yet.</p> : null}
        {rows.map((r, i) => {
          const n = i + 1;
          const total = lineTotal({ quantity: quantityOf(r) || 0, unitPrice: priceOf(r) });
          const mayPrice = !r.locked && canPrice.includes(r.type);
          const problem = problemOf(r);
          return (
            <div
              key={r.key}
              data-row={r.key}
              data-testid="estimate-row"
              className={`mb-3 grid grid-cols-2 gap-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-3 md:mb-0 md:items-start md:gap-2 md:rounded-none md:border-0 md:border-b md:bg-transparent md:px-0 md:py-2 ${more ? 'md:grid-cols-[minmax(0,1fr)_9.5rem_4.5rem_5.5rem_8.5rem_8rem_2.5rem]' : 'md:grid-cols-[minmax(0,1fr)_9.5rem_4.5rem_8.5rem_8rem_2.5rem]'}`}
            >
              <div className="col-span-2 md:col-span-1">
                <label htmlFor={`d-${r.key}`} className={LABEL}>Line {n} description</label>
                <input
                  id={`d-${r.key}`} data-field="description" value={r.description} disabled={r.locked} maxLength={MAX_DESCRIPTION} list="estimate-line-suggestions" autoComplete="off"
                  placeholder={r.type === 'LABOUR' ? 'e.g. Front brake overhaul' : 'e.g. Brake pads, front set'}
                  onChange={(e) => change(r.key, { description: e.target.value })} onKeyDown={(e) => onEnter(e, r)} onPaste={(e) => onPaste(e, r)} className={FIELD}
                />
                {problem ? <p className="mt-1 text-xs text-[var(--ejo-error)]">{problem}</p> : null}
              </div>
              <div className="col-span-2 md:col-span-1">
                <span className={LABEL} id={`t-${r.key}`}>Part or labour</span>
                {more ? (
                  <select aria-label={`Line ${n} kind`} value={r.type} disabled={r.locked} onChange={(e) => change(r.key, { type: e.target.value as EntryType })} className={FIELD}>
                    {types.map((t) => <option key={t} value={t}>{ENTRY_TYPE_LABEL[t]}</option>)}
                  </select>
                ) : (
                  <div role="radiogroup" aria-label={`Line ${n}: part or labour`} className="grid grid-cols-2 gap-1 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-1">
                    {EVERYDAY_TYPES.map((t) => (
                      <button key={t} type="button" role="radio" aria-checked={r.type === t} disabled={r.locked} onClick={() => change(r.key, { type: t })}
                        className={`min-h-10 rounded-[calc(var(--ejo-radius-md)-3px)] px-2 text-sm font-medium md:min-h-8 md:text-xs ${r.type === t ? 'bg-[var(--ejo-primary)] text-white' : 'text-[var(--ejo-text-muted)] hover:bg-[var(--ejo-surface)]'}`}>
                        {ENTRY_TYPE_LABEL[t]}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <div>
                <label htmlFor={`q-${r.key}`} className={LABEL}>Quantity</label>
                <input id={`q-${r.key}`} aria-label={`Line ${n} quantity`} inputMode="numeric" value={r.quantity} disabled={r.locked} onChange={(e) => change(r.key, { quantity: e.target.value.replace(/[^\d]/g, '') })} onKeyDown={(e) => onEnter(e, r)} onFocus={(e) => e.target.select()} className={`${FIELD} md:text-right`} />
              </div>
              {more ? (
                <div className="order-last col-span-2 md:order-none md:col-span-1">
                  <label htmlFor={`u-${r.key}`} className={LABEL}>Unit (optional)</label>
                  <input id={`u-${r.key}`} aria-label={`Line ${n} unit`} value={r.unit} disabled={r.locked} maxLength={30} placeholder="pcs" onChange={(e) => change(r.key, { unit: e.target.value })} onKeyDown={(e) => onEnter(e, r)} className={FIELD} />
                </div>
              ) : null}
              <div>
                <label htmlFor={`p-${r.key}`} className={LABEL}>Unit price (₦)</label>
                <input id={`p-${r.key}`} aria-label={`Line ${n} unit price`} inputMode="decimal" value={r.price} disabled={!mayPrice} placeholder={mayPrice ? '0.00' : 'Priced by the supervisor'} onChange={(e) => change(r.key, { price: e.target.value })} onKeyDown={(e) => onEnter(e, r)} onFocus={(e) => e.target.select()} className={`${FIELD} md:text-right`} />
              </div>
              <div className="col-span-2 flex items-center justify-between gap-3 md:col-span-1 md:block md:pt-2 md:text-right">
                <span className="text-xs font-medium text-[var(--ejo-text-muted)] md:hidden">Line total</span>
                <span className="text-base font-semibold tabular-nums text-[var(--ejo-text)] md:text-sm" data-testid="estimate-row-total">{total === null ? '—' : naira(total)}</span>
              </div>
              <div className="col-span-2 flex justify-end md:col-span-1">
                {!r.locked && (canAdd || r.id) ? (
                  <button type="button" aria-label={`Remove line ${n}`} onClick={() => { setRows((rs) => rs.filter((x) => x.key !== r.key)); touch(); }}
                    className="flex min-h-10 items-center gap-1 rounded-[var(--ejo-radius-md)] px-2 text-sm text-[var(--ejo-error)] hover:bg-[var(--ejo-error)]/10 md:min-h-9">
                    <span aria-hidden="true">✕</span><span className="md:sr-only">Remove</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <datalist id="estimate-line-suggestions">{suggestions.map((s) => <option key={s} value={s} />)}</datalist>

      {canAdd ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => { addAfter(); touch(); }} disabled={rows.length >= MAX_LINES}
            className="min-h-11 rounded-[var(--ejo-radius-md)] border border-dashed border-[var(--ejo-primary)] px-4 text-sm font-semibold text-[var(--ejo-primary)] hover:bg-[var(--ejo-primary)]/10 disabled:opacity-50">
            + Add a line
          </button>
          <p className="text-xs text-[var(--ejo-text-muted)]">Enter moves to the next line. Paste several lines at once: one per line, with the quantity and price at the end.</p>
        </div>
      ) : null}

      <div className="mt-5 grid gap-4 md:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="space-y-3">
          {showDiscount ? (
            <div className="grid gap-2 sm:grid-cols-[10rem_minmax(0,1fr)]">
              <div>
                <label htmlFor="estimate-discount" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Discount (₦)</label>
                <input id="estimate-discount" inputMode="decimal" value={discount} onChange={(e) => { setDiscount(e.target.value); touch(); }} placeholder="0.00" className={FIELD} />
              </div>
              <div>
                <label htmlFor="estimate-discount-reason" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Reason for the discount</label>
                <input id="estimate-discount-reason" value={reason} maxLength={300} onChange={(e) => { setReason(e.target.value); touch(); }} placeholder="e.g. Loyal fleet customer" className={FIELD} />
              </div>
              {discountNote ? <p className="text-xs text-[var(--ejo-text-muted)] sm:col-span-2">{discountNote}</p> : null}
            </div>
          ) : (
            <button type="button" onClick={() => setShowDiscount(true)} className="min-h-10 text-sm font-medium text-[var(--ejo-primary)] underline underline-offset-2">Give a discount</button>
          )}
          {vat.enabled ? (
            <label className="flex min-h-10 items-center gap-2 text-sm text-[var(--ejo-text)]">
              <input type="checkbox" checked={withVat} onChange={(e) => { setWithVat(e.target.checked); touch(); }} className="h-5 w-5 accent-[var(--ejo-primary)]" />
              Charge VAT ({vat.rate}%) on this estimate
            </label>
          ) : (
            <p className="text-xs text-[var(--ejo-text-muted)]">VAT is switched off for the organisation (Organisation → Billing &amp; tax), so none is added.</p>
          )}
        </div>
        <dl className="space-y-1 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm" data-testid="estimate-figures">
          <div className="flex justify-between gap-3 text-[var(--ejo-text-muted)]"><dt>Subtotal</dt><dd className="tabular-nums text-[var(--ejo-text)]">{naira(figures.subtotal)}</dd></div>
          {figures.discountAmount > 0 ? <div className="flex justify-between gap-3 text-[var(--ejo-success)]"><dt>Discount</dt><dd className="tabular-nums">−{naira(figures.discountAmount)}</dd></div> : null}
          {vat.enabled ? <div className="flex justify-between gap-3 text-[var(--ejo-text-muted)]"><dt>{withVat ? `VAT (${figures.vatRate}%)` : 'VAT (none on this estimate)'}</dt><dd className="tabular-nums text-[var(--ejo-text)]">{naira(figures.vatAmount)}</dd></div> : null}
          <div className="flex justify-between gap-3 border-t border-[var(--ejo-border)] pt-2 text-base font-bold text-[var(--ejo-text)]"><dt>Total</dt><dd className="tabular-nums" data-testid="estimate-total">{naira(figures.total)}</dd></div>
        </dl>
      </div>

      {error ? <p role="alert" className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/10 px-3 py-2 text-sm text-[var(--ejo-error)]">{error}</p> : null}

      {/* On a phone the total and Save stay at the bottom of the screen; the right side is left free for the assistant's button. */}
      <div className="sticky bottom-0 z-10 -mx-6 mt-4 flex items-center justify-between gap-3 border-t border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-6 py-3 pr-20 md:static md:mx-0 md:justify-end md:border-0 md:bg-transparent md:px-0 md:pr-0">
        <div className="min-w-0 md:hidden">
          <p className="text-[11px] font-medium uppercase tracking-wide text-[var(--ejo-text-muted)]">Total · {filledCount} {filledCount === 1 ? 'line' : 'lines'}</p>
          <p className="truncate text-lg font-bold tabular-nums text-[var(--ejo-text)]">{naira(figures.total)}</p>
        </div>
        <p className="hidden text-sm text-[var(--ejo-text-muted)] md:block" role="status">{pending ? 'Saving…' : saved && !dirty ? 'Saved.' : dirty ? 'Not saved yet.' : ''}</p>
        <button type="button" onClick={save} disabled={pending || (!dirty && !saved && filledCount === 0)}
          className="min-h-12 shrink-0 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50 md:min-h-10">
          {pending ? 'Saving…' : saved && !dirty ? 'Saved' : 'Save estimate'}
        </button>
      </div>
    </div>
  );
}
