'use client';

import { useEffect, useRef, useState } from 'react';
import { canShareFile, messageInWhatsAppUrl, pdfAddress, shareNote, sharePdf, type ShareKind, type ShareNavigator } from '@/lib/share-pdf';

const green = 'inline-flex min-h-11 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60';
const plain = 'inline-flex min-h-11 items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';

/**
 * The ways to get a customer document onto WhatsApp, free, from the
 * colleague's own phone (lib/share-pdf has the rules):
 *
 *   Share PDF on WhatsApp   on phones: the share sheet opens with the real
 *                           PDF file and the message. The file is fetched
 *                           as soon as this shows, so the press goes
 *                           straight to the share sheet.
 *   Open WhatsApp           the written message with a secure link to the
 *                           PDF (wa.me): the only way on most computers.
 *   Download PDF            always.
 *
 * `whatsAppUrl` is the prepared wa.me message (null: no usable number, so
 * only the file and the download are offered).
 */
export function SharePdfActions({ doc, address, whatsAppUrl, message, testId }: {
  /** A customer document (estimate, invoice, receipt)… */
  doc?: { kind: ShareKind; id: string };
  /** …or any other PDF a signed-in colleague may fetch (the fleet report): where to read it and where to download it. */
  address?: { view: string; download: string };
  whatsAppUrl: string | null;
  /** The words to go with the shared file when there is no prepared WhatsApp message. */
  message?: string;
  testId: string;
}) {
  const view = address?.view ?? (doc ? pdfAddress(doc.kind, doc.id) : '');
  const download = address?.download ?? (doc ? pdfAddress(doc.kind, doc.id, true) : '');
  const [file, setFile] = useState<File | null>(null);
  const [canShare, setCanShare] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef('');

  useEffect(() => {
    const nav = navigator as unknown as ShareNavigator;
    // Only phones and tablets that can share a PDF fetch the file at all.
    let probe: File;
    try {
      probe = new File([new Uint8Array([37, 80, 68, 70])], 'document.pdf', { type: 'application/pdf' });
    } catch {
      return;
    }
    if (!canShareFile(nav, probe)) return;
    setCanShare(true);
    if (!view || asked.current === view) return;
    asked.current = view;
    setFile(null);
    let stop = false;
    (async () => {
      try {
        const res = await fetch(view, { credentials: 'same-origin', cache: 'no-store' });
        if (!res.ok) throw new Error(String(res.status));
        const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') ?? '')?.[1] ?? 'document.pdf';
        const made = new File([await res.blob()], name, { type: 'application/pdf' });
        if (!stop) setFile(made);
      } catch {
        if (!stop) { setCanShare(false); asked.current = ''; }
      }
    })();
    return () => { stop = true; };
  }, [view]);

  const share = async () => {
    setBusy(true);
    setNote(null);
    const outcome = await sharePdf(navigator as unknown as ShareNavigator, { file, text: messageInWhatsAppUrl(whatsAppUrl) || message, title: file?.name });
    setNote(shareNote(outcome));
    if (outcome === 'unsupported' || outcome === 'failed') setCanShare(false);
    setBusy(false);
  };

  return (
    <span className="inline-flex flex-col items-start gap-1" data-testid={`${testId}-share`}>
      <span className="inline-flex flex-wrap items-center gap-2">
        {canShare ? (
          <button type="button" onClick={share} disabled={!file || busy} data-testid={`${testId}-share-pdf`} className={green}>
            {file ? 'Share PDF on WhatsApp' : 'Getting the PDF ready…'}
          </button>
        ) : null}
        {whatsAppUrl ? (
          <a href={whatsAppUrl} target="_blank" rel="noopener noreferrer" data-testid={`${testId}-open`} className={canShare ? plain : green}>
            Open WhatsApp
          </a>
        ) : null}
        <a href={download} download data-testid={`${testId}-download`} className={plain}>
          Download PDF
        </a>
      </span>
      {note ? <span role="status" className="max-w-xs text-[11px] text-[var(--ejo-text-muted)]">{note}</span> : null}
    </span>
  );
}
