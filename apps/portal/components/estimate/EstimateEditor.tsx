'use client';

import { subtotalRows, subtotalsByType } from '@/lib/estimate-line-types';
import { parseQuantity, shownKobo } from '@ejo/utils/billing';
import { useCallback, useEffect, useMemo, useRef, useState, useTransition, type ClipboardEvent, type KeyboardEvent } from 'react';
import { useRouter } from 'next/navigation';
import { useHydrated } from '@/lib/hooks/use-hydrated';
import { estimateLineSuggestionsAction, saveEstimateAction } from '@/lib/actions/workshop-form-handlers';
import { cleanPrefill, ESTIMATE_PREFILL_EVENT } from '@/lib/enyo/predict/prefill';
import { DEFAULT_TYPE, ENTRY_TYPES, ENTRY_TYPE_LABEL, EVERYDAY_TYPES, MAX_DESCRIPTION, MAX_LINES, MAX_UNIT, entryTotals, isEntryType, lineTotal, parseMoney, parsePastedLines, type EntryType } from '@/lib/estimate-entry';
import { COMMON_SECTION_HEADINGS, ESTIMATE_UNITS, MAX_SECTION, descriptionKey, groupBySection, hasSections, mergeDescriptionSuggestions, suggestionFor, type LineSuggestion } from '@/lib/estimate-sections';

/**
 * Writing an estimate: one list of lines (description, quantity, unit, unit
 * price, line total), Part, Labour or External on each, and the figures
 * always in view. Optional headings (Engine, Brakes…) group the lines below
 * them, each with its subtotal. A table on a tablet or computer; on a phone
 * each line is a card with large fields and the total stays at the bottom of
 * the screen (the layout follows the width of the estimate's own box, so it
 * also fits a narrow column). Enter moves to the next line, "Add a line" is
 * one tap, and several lines can be pasted at once. Descriptions written
 * before at this workshop are offered as the line is typed, and choosing one
 * fills its type, unit and price where those are still empty. Nothing is
 * saved until Save estimate, which sends the whole estimate in one step
 * (lib/actions/workshop.ts, saveEstimate) — the same rules as ever.
 */
export type EditorLine = {
  id?: string;
  type: EntryType;
  description: string;
  quantity: number;
  unitPrice: number | null;
  unitOfMeasure?: string | null;
  /** The heading the line sits under, if any. */
  section?: string | null;
  /** Entered by someone else and not this person's to change. */
  locked?: boolean;
};

type Row = { kind: 'line'; key: string; id?: string; type: EntryType; description: string; quantity: string; price: string; unit: string; locked: boolean };
/** A heading: the lines below it, up to the next heading, belong to it. */
type Heading = { kind: 'section'; key: string; title: string };
type Item = Row | Heading;

const naira = (n: number) => `₦${n.toLocaleString('en-NG', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
let nextKey = 0;
// Rows added on the screen. The rows the page starts with get keys of their own (`firstKeys`): this counter
// lives on the server across requests, so keys from it would differ between the server's HTML and the
// browser, and a label could end up pointing at another line's box.
const newKey = () => `n${(nextKey += 1)}`;
/** The first rows' keys, the same on the server and in the browser: the saved line's id, or its place. */
const firstKeys = (items: Item[]): Item[] => items.map((it, i) => (isLine(it) && it.id ? it : { ...it, key: `i${i}` }));
const MAX_SECTIONS = 20;
const blankRow = (): Row => ({ kind: 'line', key: newKey(), type: DEFAULT_TYPE, description: '', quantity: '1', price: '', unit: '', locked: false });
const heading = (title = ''): Heading => ({ kind: 'section', key: newKey(), title });
const toRow = (l: EditorLine): Row => ({ kind: 'line', key: l.id ?? newKey(), id: l.id, type: l.type, description: l.description, quantity: String(l.quantity), price: l.unitPrice === null ? '' : String(l.unitPrice), unit: l.unitOfMeasure ?? '', locked: Boolean(l.locked) });
/** The saved lines, with a heading row wherever their heading starts. */
const toItems = (lines: EditorLine[]): Item[] =>
  hasSections(lines) ? groupBySection(lines, { amountOf: () => 0 }).flatMap((g) => [...(g.title ? [heading(g.title)] : []), ...g.lines.map(toRow)]) : lines.map(toRow);
const isLine = (it: Item): it is Row => it.kind === 'line';
const filled = (r: Row) => Boolean(r.description.trim() || r.price.trim());
/** At most MAX_LINES lines (headings do not count). */
const capLines = (items: Item[]): Item[] => {
  let n = 0;
  return items.filter((it) => !isLine(it) || (n += 1) <= MAX_LINES);
};
const priceOf = (r: Row): number | null => (r.price.trim() === '' ? null : parseMoney(r.price));
// Up to two decimal places, 0.01 or more: 4.5 litres, 1.5 hours.
const quantityOf = (r: Row): number => parseQuantity(r.quantity) ?? NaN;
const amountOf = (r: Row): number => lineTotal({ quantity: quantityOf(r) || 0, unitPrice: priceOf(r) }) ?? 0;
/** What the quantity box keeps as it is typed: figures and one decimal point, at most two places after it. */
const typedQuantity = (text: string): string => {
  const [whole = '', ...rest] = text.replace(/,/g, '.').replace(/[^\d.]/g, '').split('.');
  return rest.length === 0 ? whole : `${whole}.${rest.join('').slice(0, 2)}`;
};

const FIELD = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 text-base text-[var(--ejo-text)] placeholder:text-[var(--ejo-text-muted)] focus:border-[var(--ejo-primary)] focus:outline-none disabled:opacity-60 min-h-12 @[38rem]:min-h-10 @[38rem]:px-2 @[38rem]:text-sm';
const LABEL = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)] @[38rem]:sr-only';
// The table's columns (description, type, quantity, unit, unit price, line total, remove): tighter in a narrow box, roomier in a wide one.
// Without money (a technician): no price column at all; the supervisor prices the lines.
const COLUMNS_NO_MONEY = '@[38rem]:grid-cols-[minmax(0,1fr)_6.25rem_3.5rem_4.5rem_2rem] @[60rem]:grid-cols-[minmax(0,1fr)_8.5rem_4rem_5.5rem_2rem]';
const COLUMNS = '@[38rem]:grid-cols-[minmax(0,1fr)_6.25rem_3.5rem_4.5rem_6rem_6.5rem_2rem] @[60rem]:grid-cols-[minmax(0,1fr)_8.5rem_4rem_5.5rem_6.5rem_6.75rem_2rem]';

/** A save or issue refused: the words, and on "Prepare the invoice" what changed since the page opened, with the version now. */
type Refused = { ok: false; error: string; changes?: string[]; version?: string };

export function EstimateEditor({
  jobCardId, lines, discountAmount, discountReason, vat, vatOn, mileage, canAdd, canPrice, discountNote, suggestions = [], hideMoney = false, save: saveAction = saveEstimateAction, saveLabel, version, notCharged, issue, fixedLines = [],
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
  /** Common descriptions, offered after this workshop's own. */
  suggestions?: string[];
  /**
   * Someone who may not see money (workshop.job_card.money): no line totals, subtotals, discount, VAT or total, and a saved
   * price is never shown back. No price box either (no money for technicians): the supervisor prices the lines, and a
   * saved line keeps its price (the server does that, saveEstimate, and refuses a price from them).
   */
  hideMoney?: boolean;
  /** Stage 5: "Prepare the invoice" saves the same entry through its own server action (the job's lock, the original kept). */
  save?: (jobCardId: string, entry: unknown, version?: string) => Promise<{ ok: true; lines: number; total: number; ids: string[]; version?: string } | Refused>;
  /** The save button's words (default: Save estimate). */
  saveLabel?: string;
  /**
   * Stage 5, "Prepare the invoice": the version of the invoice this page opened. Every save and issue is checked
   * against it: from an older version nothing is saved, what was typed stays, and what changed is listed.
   */
  version?: string;
  /** Saved lines the customer does not pay for (who pays, on the job page), with the words: not in the total. */
  notCharged?: Record<string, string>;
  /**
   * Stage 5 ("Prepare the invoice"): lines from the Store, shown read-only (they are not changed here) and counted in
   * the customer's total, so the total on the screen is the one issued. `charged` false: paid by someone else.
   */
  fixedLines?: { id: string; description: string; amount: number; charged: boolean }[];
  /** Stage 5: "Issue the invoice" from the editor: exactly the lines on the screen, saved and issued in one step. */
  issue?: {
    action: (jobCardId: string, entry: unknown, version: string, shownTotalKobo: string, confirmZero: boolean) => Promise<{ ok: true; href: string } | Refused>;
    /** False while the work is not finished: the lines are saved now and issued then. */
    ready: boolean;
  };
}) {
  const router = useRouter();
  const [items, setItems] = useState<Item[]>(() => firstKeys(lines.length ? toItems(lines) : canAdd ? [blankRow()] : []));
  const [discount, setDiscount] = useState(discountAmount > 0 ? String(discountAmount) : '');
  const [reason, setReason] = useState(discountReason);
  const [withVat, setWithVat] = useState(vatOn);
  const [km, setKm] = useState(mileage === null ? '' : String(mileage));
  const [more, setMore] = useState(() => lines.some((l) => !EVERYDAY_TYPES.includes(l.type)));
  const [showDiscount, setShowDiscount] = useState(discountAmount > 0);
  const [past, setPast] = useState<LineSuggestion[]>([]);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, startSave] = useTransition();
  const [ver, setVer] = useState(version ?? '');
  const [changes, setChanges] = useState<string[]>([]);
  const [zeroOk, setZeroOk] = useState(false);
  const focusKey = useRef<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const rows = useMemo(() => items.filter(isLine), [items]);

  const touch = useCallback(() => { setDirty(true); setSaved(false); setError(null); setChanges([]); }, []);
  const change = (key: string, patch: Partial<Row>) => { setItems((is) => is.map((it) => (it.key === key && isLine(it) ? { ...it, ...patch } : it))); touch(); };
  const rename = (key: string, title: string) => { setItems((is) => is.map((it) => (it.key === key && !isLine(it) ? { ...it, title } : it))); touch(); };
  const focusIn = useCallback((key: string) => list.current?.querySelector<HTMLInputElement>(`[data-row="${key}"] [data-field="description"], [data-row="${key}"] [data-field="section"]`)?.focus(), []);

  // This workshop's own lines, once, for the description suggestions (the screen works without them).
  useEffect(() => {
    let live = true;
    estimateLineSuggestionsAction(jobCardId).then((s) => { if (live) setPast(s); }).catch(() => undefined);
    return () => { live = false; };
  }, [jobCardId]);
  const descriptions = useMemo(() => mergeDescriptionSuggestions(past, suggestions), [past, suggestions]);

  // A new line (or heading) takes the cursor.
  useEffect(() => {
    if (!focusKey.current) return;
    focusIn(focusKey.current);
    focusKey.current = null;
  }, [items, focusIn]);

  // Leaving with unsaved lines asks first.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  const addAfter = useCallback((key?: string, fill?: Partial<Row>) => {
    const row = { ...blankRow(), ...fill };
    focusKey.current = row.key;
    setItems((is) => {
      if (is.filter(isLine).length >= MAX_LINES) return is;
      const at = key ? is.findIndex((it) => it.key === key) : is.length - 1;
      return [...is.slice(0, at + 1), row, ...is.slice(at + 1)];
    });
  }, []);

  // One tap: a heading at the bottom, with a line under it (the empty line already there, if there is one).
  const addSection = () => {
    const h = heading();
    focusKey.current = h.key;
    setItems((is) => {
      const last = is[is.length - 1];
      if (last && isLine(last) && !last.id && !last.locked && !filled(last)) return [...is.slice(0, -1), h, last];
      return is.filter(isLine).length >= MAX_LINES ? [...is, h] : [...is, h, blankRow()];
    });
    touch();
  };
  const sectionCount = items.length - rows.length;

  // Enyo's suggested lines land here as a new line (never saved until Save estimate).
  useEffect(() => {
    if (!canAdd) return;
    const onPrefill = (e: Event) => {
      const p = cleanPrefill((e as CustomEvent<unknown>).detail, { wholeQuantity: false });
      if (!p || !isEntryType(p.type)) return;
      const fill: Partial<Row> = { type: p.type, description: p.description ?? '', quantity: String(p.quantity ?? 1), price: hideMoney || p.unitPrice == null ? '' : String(p.unitPrice) };
      setItems((is) => {
        const spare = is.find((it): it is Row => isLine(it) && !it.locked && !it.description.trim() && !it.price.trim());
        if (spare) return is.map((it) => (it.key === spare.key ? { ...spare, ...fill } : it));
        return is.filter(isLine).length >= MAX_LINES ? is : [...is, { ...blankRow(), ...fill }];
      });
      if (!EVERYDAY_TYPES.includes(p.type)) setMore(true);
      touch();
    };
    window.addEventListener(ESTIMATE_PREFILL_EVENT, onPrefill);
    return () => window.removeEventListener(ESTIMATE_PREFILL_EVENT, onPrefill);
  }, [canAdd, touch, hideMoney]);

  // A description written before here: its type, unit and price come with it, where this line has none yet.
  const describe = (r: Row, text: string) => {
    const patch: Partial<Row> = { description: text };
    const s = descriptionKey(text) !== descriptionKey(r.description) ? suggestionFor(past, text) : undefined;
    if (s) {
      const type = isEntryType(s.type) && EVERYDAY_TYPES.includes(s.type) && r.type === DEFAULT_TYPE ? s.type : r.type;
      if (type !== r.type) patch.type = type;
      if (!r.unit.trim() && s.unit) patch.unit = s.unit.slice(0, MAX_UNIT);
      if (!hideMoney && !r.price.trim() && s.unitPrice !== null && canPrice.includes(type)) patch.price = String(s.unitPrice);
    }
    change(r.key, patch);
  };

  /** Enter: on to the next line's description, or a new line after this one. */
  const onEnter = (e: KeyboardEvent<HTMLInputElement | HTMLSelectElement>, row: Row | Heading) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const at = items.findIndex((it) => it.key === row.key);
    const next = items.slice(at + 1).find((it): it is Row => isLine(it) && !it.locked);
    if (next) focusIn(next.key);
    else if (canAdd && (!isLine(row) || filled(row))) { addAfter(isLine(row) ? row.key : items[items.length - 1]?.key); touch(); }
  };

  // Several lines pasted at once (a spreadsheet, a WhatsApp note): one estimate line per line of text.
  const onPaste = (e: ClipboardEvent<HTMLInputElement>, row: Row) => {
    const text = e.clipboardData.getData('text');
    if (!canAdd || !/[\n\t]/.test(text.trim())) return;
    const pasted = parsePastedLines(text);
    if (pasted.length === 0) return;
    e.preventDefault();
    const fresh: Row[] = pasted.map((l) => ({ ...blankRow(), type: l.type, description: l.description, quantity: String(l.quantity), price: hideMoney || l.unitPrice === null ? '' : String(l.unitPrice) }));
    setItems((is) => {
      const at = is.findIndex((it) => it.key === row.key);
      const replace = !row.description.trim() && !row.price.trim();
      return capLines([...is.slice(0, replace ? at : at + 1), ...fresh, ...is.slice(at + 1)]);
    });
    touch();
  };

  // Until the page has started, a tap would be lost and the total could be an old one: the buttons wait.
  const ready = useHydrated();
  const figures = useMemo(() => {
    const priced = rows.filter((r) => !(r.id && notCharged?.[r.id])).map((r) => ({ type: r.type, description: r.description, quantity: quantityOf(r) || 0, unitPrice: priceOf(r) }));
    const store = fixedLines.filter((l) => l.charged).map((l) => ({ type: DEFAULT_TYPE, description: l.description, quantity: 1, unitPrice: l.amount }));
    return entryTotals({ lines: [...priced, ...store], discountAmount: parseMoney(discount) ?? 0, vatOn: withVat }, { vatEnabled: vat.enabled, vatRate: vat.rate });
  }, [rows, discount, withVat, vat.enabled, vat.rate, notCharged, fixedLines]);

  // Each heading's subtotal (its lines' totals, to the kobo) and how many filled lines it has.
  const sections = useMemo(() => {
    const totals = new Map<string, { kobo: number; lines: number }>();
    let current: { kobo: number; lines: number } | null = null;
    for (const it of items) {
      if (!isLine(it)) { current = { kobo: 0, lines: 0 }; totals.set(it.key, current); continue; }
      if (!current) continue;
      current.kobo += Math.round(amountOf(it) * 100);
      if (filled(it)) current.lines += 1;
    }
    return totals;
  }, [items]);

  // What the save would refuse, said on the line (or heading) before pressing Save.
  const problemOf = (r: Row): string | null => {
    if (!r.description.trim() && !r.price.trim()) return null;
    if (!r.description.trim()) return 'Say what this line is.';
    if (Number.isNaN(quantityOf(r))) return 'Enter a quantity of 0.01 or more, with up to 2 decimal places (for example 4.5).';
    if (r.price.trim() !== '' && priceOf(r) === null) return 'Enter the price in figures, for example 45,000.';
    return null;
  };
  const headingProblem = (h: Heading): string | null => (!h.title.trim() && (sections.get(h.key)?.lines ?? 0) > 0 ? 'Name this section (for example Brakes), or remove the heading.' : null);
  const firstProblem = items.map((it) => (isLine(it) ? problemOf(it) : headingProblem(it))).find(Boolean) ?? null;
  const filledCount = rows.filter(filled).length;

  /** The lines as they stand on the screen, in the order shown (each with the heading above it); or the first problem. */
  const entryNow = (): { entry: unknown } | { problem: string } => {
    if (firstProblem) return { problem: firstProblem };
    const d = discount.trim() === '' ? 0 : parseMoney(discount);
    if (d === null) return { problem: 'Enter the discount in figures, for example 5,000.' };
    if (km.trim() !== '' && !/^\d+$/.test(km.trim())) return { problem: 'Enter the mileage as a whole number of kilometres.' };
    let section: string | null = null;
    const entryLines: { id?: string; type: EntryType; description: string; quantity: number; unitPrice: number | null; unitOfMeasure: string | null; section: string | null }[] = [];
    for (const it of items) {
      if (!isLine(it)) { section = it.title.trim() || null; continue; }
      if (filled(it)) entryLines.push({ id: it.id, type: it.type, description: it.description.trim(), quantity: quantityOf(it), unitPrice: priceOf(it), unitOfMeasure: it.unit.trim() || null, section });
    }
    return { entry: { lines: entryLines, discountAmount: d, discountReason: reason.trim(), vatOn: withVat, mileage: km.trim() === '' ? null : Number(km.trim()) } };
  };
  /** Refused: the words, what changed since this page opened (if that is why), and the version to save against next. */
  const onRefused = (r: Refused) => {
    setError(r.error);
    setChanges(r.changes ?? []);
    if (r.version) setVer(r.version);
  };

  const save = () => {
    const now = entryNow();
    if ('problem' in now) { setError(now.problem); return; }
    startSave(async () => {
      const result = version === undefined ? await saveAction(jobCardId, now.entry) : await saveAction(jobCardId, now.entry, ver);
      if (!result.ok) { onRefused(result); return; }
      if (result.version) setVer(result.version);
      // The saved lines' ids, in order: the rows stay as typed, and the next save changes them rather than adding again.
      setItems((is) => {
        let k = 0;
        return is.filter((it) => !isLine(it) || filled(it)).map((it) => (isLine(it) ? { ...it, id: result.ids[k++] ?? it.id } : it));
      });
      setDirty(false);
      setSaved(true);
      router.refresh();
    });
  };

  // Stage 5: issued exactly as on the screen (the unsaved changes too), at the total shown here.
  const issueNow = () => {
    if (!issue) return;
    const now = entryNow();
    if ('problem' in now) { setError(now.problem); return; }
    startSave(async () => {
      const result = await issue.action(jobCardId, now.entry, ver, shownKobo(figures.total), zeroOk);
      if (!result.ok) { onRefused(result); return; }
      router.push(result.href);
    });
  };

  const types = more ? ENTRY_TYPES : EVERYDAY_TYPES;
  // Parts, Labour and External, above the discount and VAT.
  const byType = subtotalRows(subtotalsByType(rows.map((r) => ({ type: r.type, amount: lineTotal({ quantity: quantityOf(r) || 0, unitPrice: priceOf(r) }) ?? 0 }))));
  let lineNo = 0;
  let sectionNo = 0;

  return (
    <div className="@container mt-3" data-testid="estimate-editor">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {saveAction === saveEstimateAction ? (
        <div className="w-full sm:w-56">
          <label htmlFor="estimate-mileage" className="mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]">Mileage at check-in (km)</label>
          <input id="estimate-mileage" inputMode="numeric" value={km} onChange={(e) => { setKm(e.target.value.replace(/[^\d]/g, '')); touch(); }} placeholder="e.g. 88500" className={FIELD} />
        </div>
        ) : <span />}
        <button type="button" onClick={() => setMore((v) => !v)} aria-pressed={more} className="min-h-10 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]">
          More
        </button>
      </div>
      {more ? <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">More: other kinds of line (a workshop job, sundries). None of it is needed to save or send an estimate.</p> : null}

      <div ref={list} className="mt-4" role="group" aria-label="Estimate lines">
        <div className={`hidden gap-2 border-b border-[var(--ejo-border)] pb-2 text-left text-xs font-medium text-[var(--ejo-text-muted)] @[38rem]:grid ${hideMoney ? COLUMNS_NO_MONEY : COLUMNS}`} aria-hidden="true">
          <span>Description</span><span>Type</span><span className="text-right">Quantity</span><span>Unit</span>{hideMoney ? null : <><span className="text-right">Unit price</span><span className="text-right">Line total</span></>}<span />
        </div>
        {rows.length === 0 ? <p className="py-3 text-sm text-[var(--ejo-text-muted)]">No estimate lines yet.</p> : null}
        {items.map((it) => {
          if (!isLine(it)) {
            const h = it;
            const sn = (sectionNo += 1);
            const problem = headingProblem(h);
            return (
              <div key={h.key} data-row={h.key} data-testid="estimate-section" className="mb-3 mt-5 border-b-2 border-[var(--ejo-primary)]/40 pb-2 @[38rem]:mb-0">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2 @[38rem]:flex-nowrap">
                  <label htmlFor={`s-${h.key}`} className="sr-only">Section {sn} heading</label>
                  <input
                    id={`s-${h.key}`} aria-label={`Section ${sn} heading`} data-field="section" value={h.title} maxLength={MAX_SECTION} list="estimate-section-suggestions" autoComplete="off"
                    placeholder="Section, e.g. Brakes" onChange={(e) => rename(h.key, e.target.value)} onKeyDown={(e) => onEnter(e, h)}
                    className={`${FIELD} font-semibold @[38rem]:w-auto @[38rem]:min-w-0 @[38rem]:flex-1`}
                  />
                  {hideMoney ? null : (
                    <p className="text-sm text-[var(--ejo-text-muted)] @[38rem]:whitespace-nowrap">
                      {h.title.trim() || 'Section'} subtotal{' '}
                      <span className="font-semibold tabular-nums text-[var(--ejo-text)]" data-testid="estimate-section-subtotal">{naira((sections.get(h.key)?.kobo ?? 0) / 100)}</span>
                    </p>
                  )}
                  <button type="button" aria-label={`Remove the heading of section ${sn}`} onClick={() => { setItems((is) => is.filter((x) => x.key !== h.key)); touch(); }}
                    className="ml-auto flex min-h-10 items-center gap-1 rounded-[var(--ejo-radius-md)] px-2 text-sm text-[var(--ejo-text-muted)] hover:bg-[var(--ejo-error)]/10 hover:text-[var(--ejo-error)] @[38rem]:min-h-9">
                    <span aria-hidden="true">✕</span><span className="@[38rem]:sr-only">Remove heading</span>
                  </button>
                </div>
                {problem ? <p className="mt-1 text-xs text-[var(--ejo-error)]">{problem}</p> : null}
              </div>
            );
          }
          const r = it;
          const n = (lineNo += 1);
          const total = lineTotal({ quantity: quantityOf(r) || 0, unitPrice: priceOf(r) });
          const mayPrice = !r.locked && canPrice.includes(r.type);
          const problem = problemOf(r);
          return (
            <div
              key={r.key}
              data-row={r.key}
              data-testid="estimate-row"
              className={`mb-3 grid grid-cols-2 gap-3 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-3 @[38rem]:mb-0 @[38rem]:items-start @[38rem]:gap-2 @[38rem]:rounded-none @[38rem]:border-0 @[38rem]:border-b @[38rem]:bg-transparent @[38rem]:px-0 @[38rem]:py-2 ${hideMoney ? COLUMNS_NO_MONEY : COLUMNS}`}
            >
              <div className="col-span-2 @[38rem]:col-span-1">
                <label htmlFor={`d-${r.key}`} className={LABEL}>Line {n} description</label>
                <input
                  id={`d-${r.key}`} data-field="description" value={r.description} disabled={r.locked} maxLength={MAX_DESCRIPTION} list="estimate-line-suggestions" autoComplete="off"
                  placeholder={r.type === 'LABOUR' ? 'e.g. Front brake overhaul' : 'e.g. Brake pads, front set'}
                  onChange={(e) => describe(r, e.target.value)} onKeyDown={(e) => onEnter(e, r)} onPaste={(e) => onPaste(e, r)} className={FIELD}
                />
                {problem ? <p className="mt-1 text-xs text-[var(--ejo-error)]">{problem}</p> : null}
                {r.id && notCharged?.[r.id] ? <p className="mt-1 text-xs text-[var(--ejo-text-muted)]" data-testid="line-not-charged">{notCharged[r.id]}: not in the customer’s total.</p> : null}
              </div>
              <div className="min-w-0">
                <label htmlFor={`t-${r.key}`} className={LABEL}>Type</label>
                {/* One dropdown: Part, Labour or External (work done by another workshop). Arrow keys change it; Enter moves to the next line. */}
                <select
                  id={`t-${r.key}`} aria-label={`Line ${n} type`} data-field="type" value={r.type} disabled={r.locked}
                  onChange={(e) => change(r.key, { type: e.target.value as EntryType })} onKeyDown={(e) => onEnter(e, r)}
                  className={`${FIELD} cursor-pointer`}
                >
                  {(types.includes(r.type) ? types : [...types, r.type]).map((t) => <option key={t} value={t}>{ENTRY_TYPE_LABEL[t]}</option>)}
                </select>
              </div>
              <div className="min-w-0">
                <label htmlFor={`q-${r.key}`} className={LABEL}>Quantity</label>
                <input id={`q-${r.key}`} aria-label={`Line ${n} quantity`} inputMode="decimal" data-field="quantity" value={r.quantity} disabled={r.locked} onChange={(e) => change(r.key, { quantity: typedQuantity(e.target.value) })} onKeyDown={(e) => onEnter(e, r)} onFocus={(e) => e.target.select()} className={`${FIELD} @[38rem]:text-right`} />
              </div>
              <div className="min-w-0">
                <label htmlFor={`u-${r.key}`} className={LABEL}>Unit (optional)</label>
                {/* Suggestions (pcs, litre, set…); any other word is fine, and none is needed. */}
                <input id={`u-${r.key}`} aria-label={`Line ${n} unit`} data-field="unit" list="estimate-unit-suggestions" autoComplete="off" value={r.unit} disabled={r.locked} maxLength={MAX_UNIT} placeholder="pcs" onChange={(e) => change(r.key, { unit: e.target.value })} onKeyDown={(e) => onEnter(e, r)} className={FIELD} />
              </div>
              {hideMoney ? null : (
                <div className="min-w-0">
                  <label htmlFor={`p-${r.key}`} className={LABEL}>Unit price (₦)</label>
                  <input id={`p-${r.key}`} aria-label={`Line ${n} unit price`} inputMode="decimal" data-field="price" value={r.price} disabled={!mayPrice} placeholder={mayPrice ? '0.00' : 'Priced by the supervisor'} onChange={(e) => change(r.key, { price: e.target.value })} onKeyDown={(e) => onEnter(e, r)} onFocus={(e) => e.target.select()} className={`${FIELD} @[38rem]:text-right`} />
                </div>
              )}
              {hideMoney ? null : (
                <div className="col-span-2 flex items-center justify-between gap-3 @[38rem]:col-span-1 @[38rem]:block @[38rem]:pt-2 @[38rem]:text-right">
                  <span className="text-xs font-medium text-[var(--ejo-text-muted)] @[38rem]:hidden">Line total</span>
                  <span className="text-base font-semibold tabular-nums text-[var(--ejo-text)] @[38rem]:text-sm" data-testid="estimate-row-total">{total === null ? '—' : naira(total)}</span>
                </div>
              )}
              <div className="col-span-2 flex justify-end @[38rem]:col-span-1">
                {!r.locked && (canAdd || r.id) ? (
                  <button type="button" aria-label={`Remove line ${n}`} onClick={() => { setItems((is) => is.filter((x) => x.key !== r.key)); touch(); }}
                    className="flex min-h-10 items-center gap-1 rounded-[var(--ejo-radius-md)] px-2 text-sm text-[var(--ejo-error)] hover:bg-[var(--ejo-error)]/10 @[38rem]:min-h-9">
                    <span aria-hidden="true">✕</span><span className="@[38rem]:sr-only">Remove</span>
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <datalist id="estimate-line-suggestions">{descriptions.map((s) => <option key={s} value={s} />)}</datalist>
      <datalist id="estimate-unit-suggestions">{ESTIMATE_UNITS.map((u) => <option key={u} value={u} />)}</datalist>
      <datalist id="estimate-section-suggestions">{COMMON_SECTION_HEADINGS.map((t) => <option key={t} value={t} />)}</datalist>

      {canAdd ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <button type="button" onClick={() => { addAfter(); touch(); }} disabled={rows.length >= MAX_LINES}
            className="min-h-11 rounded-[var(--ejo-radius-md)] border border-dashed border-[var(--ejo-primary)] px-4 text-sm font-semibold text-[var(--ejo-primary)] hover:bg-[var(--ejo-primary)]/10 disabled:opacity-50">
            + Add a line
          </button>
          <button type="button" onClick={addSection} disabled={sectionCount >= MAX_SECTIONS}
            className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 text-sm font-semibold text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)] disabled:opacity-50">
            + Add section
          </button>
          <p className="text-xs text-[var(--ejo-text-muted)]">Enter moves to the next line. Paste several lines at once: one per line, with the quantity and price at the end. A section (Engine, Brakes…) holds the lines below it, with its own subtotal; sections are optional.</p>
        </div>
      ) : null}

      {hideMoney ? null : (
      <div className="mt-5 grid gap-4 @[38rem]:grid-cols-[minmax(0,1fr)_22rem]">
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
        {fixedLines.length > 0 ? (
          <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm" data-testid="store-lines">
            <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]">From the Store (not changed here)</p>
            <ul className="mt-2 divide-y divide-[var(--ejo-border)]">
              {fixedLines.map((l) => (
                <li key={l.id} className="flex items-start justify-between gap-3 py-1.5" data-testid="store-line">
                  <span className="text-[var(--ejo-text)]">{l.description}{l.charged ? '' : <span className="ml-1 text-xs text-[var(--ejo-text-muted)]">(not in the customer’s total)</span>}</span>
                  {hideMoney ? null : <span className="shrink-0 tabular-nums text-[var(--ejo-text)]">{naira(l.amount)}</span>}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        <dl className="space-y-1 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm" data-testid="estimate-figures">
          {byType.map((g) => (
            <div key={g.group} className="flex justify-between gap-3 text-[var(--ejo-text-muted)]" data-testid={`estimate-subtotal-${g.group}`}><dt>{g.label}</dt><dd className="tabular-nums text-[var(--ejo-text)]">{naira(g.amount)}</dd></div>
          ))}
          <div className="flex justify-between gap-3 border-t border-[var(--ejo-border)] pt-1 text-[var(--ejo-text-muted)]"><dt>Subtotal</dt><dd className="tabular-nums text-[var(--ejo-text)]">{naira(figures.subtotal)}</dd></div>
          {figures.discountAmount > 0 ? <div className="flex justify-between gap-3 text-[var(--ejo-success)]"><dt>Discount</dt><dd className="tabular-nums">−{naira(figures.discountAmount)}</dd></div> : null}
          {vat.enabled ? <div className="flex justify-between gap-3 text-[var(--ejo-text-muted)]"><dt>{withVat ? `VAT (${figures.vatRate}%)` : 'VAT (none on this estimate)'}</dt><dd className="tabular-nums text-[var(--ejo-text)]">{naira(figures.vatAmount)}</dd></div> : null}
          <div className="flex justify-between gap-3 border-t border-[var(--ejo-border)] pt-2 text-base font-bold text-[var(--ejo-text)]"><dt>Total</dt><dd className="tabular-nums" data-testid="estimate-total">{naira(figures.total)}</dd></div>
        </dl>
      </div>
      )}

      {error ? (
        <div role="alert" className="mt-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)]/40 bg-[var(--ejo-error)]/10 px-3 py-2 text-sm text-[var(--ejo-error)]" data-testid="editor-error">
          <p>{error}</p>
          {changes.length ? (
            <ul className="mt-1 list-disc pl-5 text-[var(--ejo-text)]" data-testid="editor-changes">{changes.map((c, i) => <li key={i}>{c}</li>)}</ul>
          ) : null}
        </div>
      ) : null}

      {/* On a phone the total and Save stay at the bottom of the screen; the corner is left free for the assistant's button. */}
      <div className="sticky bottom-[calc(-1*var(--ejo-launcher-room,0px))] z-10 -mx-6 mt-4 border-t border-[var(--ejo-border)] bg-[var(--ejo-surface)] px-6 py-3 @[38rem]:static @[38rem]:mx-0 @[38rem]:flex @[38rem]:items-center @[38rem]:justify-end @[38rem]:gap-3 @[38rem]:border-0 @[38rem]:bg-transparent @[38rem]:px-0">
        <div className="flex items-baseline justify-between gap-3 @[38rem]:hidden">
          <span className="text-xs font-medium text-[var(--ejo-text-muted)]">{hideMoney ? '' : 'Total · '}{filledCount} {filledCount === 1 ? 'line' : 'lines'}</span>
          {hideMoney ? null : <span className="text-lg font-bold tabular-nums text-[var(--ejo-text)]">{naira(figures.total)}</span>}
        </div>
        <p className="hidden text-sm text-[var(--ejo-text-muted)] @[38rem]:block" role="status">{pending ? 'Saving…' : saved && !dirty ? 'Saved.' : dirty ? 'Not saved yet.' : ''}</p>
        <button type="button" onClick={save} disabled={!ready || pending || (!dirty && filledCount === 0)}
          className="mt-2 min-h-12 w-[calc(100%-4.5rem)] rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-5 text-sm font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50 @[38rem]:mt-0 @[38rem]:min-h-10 @[38rem]:w-auto">
          {pending ? 'Saving…' : saved && !dirty ? 'Saved' : (saveLabel ?? 'Save estimate')}
        </button>
      </div>
      {issue ? (
        <div className="mt-4 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3" data-testid="prepare-issue">
          {!issue.ready ? (
            <p className="text-sm text-[var(--ejo-text-muted)]">The invoice is issued once the work is finished (QC passed and the job completed). Save the lines now; issue it then.</p>
          ) : (
            <>
              <p className="text-sm text-[var(--ejo-text)]">Issued exactly as on the screen, at <span className="font-semibold tabular-nums" data-testid="prepare-issue-total">{naira(figures.total)}</span>: what you changed is saved with it.</p>
              {filledCount === 0 || figures.total === 0 ? (
                <label className="mt-2 flex min-h-11 items-center gap-2 text-sm text-[var(--ejo-text)]"><input type="checkbox" checked={zeroOk} onChange={(e) => setZeroOk(e.target.checked)} className="h-5 w-5" /> Issue it at ₦0.00</label>
              ) : null}
              <button type="button" onClick={issueNow} disabled={!ready || pending}
                className="mt-2 min-h-11 w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-semibold text-white hover:opacity-90 disabled:opacity-50 sm:w-auto">
                {pending ? 'Working…' : ready ? 'Issue the invoice' : 'Loading…'}
              </button>
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
