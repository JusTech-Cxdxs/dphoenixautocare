'use client';

import { useEffect, useRef, useState } from 'react';
import { canShareFile, messageInWhatsAppUrl, pdfAddress, shareNote, sharePdf, whatsAppWays, whatsAppWebUrl, WHATSAPP_WEB_NOTE, type ShareKind, type ShareNavigator, type WhatsAppWay } from '@/lib/share-pdf';
import { detectDevice } from '@ejo/utils/pwa';

const green = 'inline-flex min-h-11 items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60';
const plain = 'inline-flex min-h-11 items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';

/**
 * The ways to get a customer document onto WhatsApp, free, from the
 * colleague's own phone or computer (lib/share-pdf has the rules and the
 * order, whatsAppWays):
 *
 *   Share PDF on WhatsApp   phones and tablets: the share sheet opens with
 *                           the real PDF file and the message. The file is
 *                           fetched as soon as this shows, so the press goes
 *                           straight to the share sheet.
 *   Send on WhatsApp Web    computers: WhatsApp Web opens with the message
 *                           and its secure link, and the PDF downloads.
 *   Open WhatsApp           the written message with a secure link to the
 *                           PDF (wa.me), in the WhatsApp app.
 *   Download PDF            always.
 *
 * `whatsAppUrl` is the prepared wa.me message (null: no usable number, so
 * only the file and the download are offered).
 */
export function SharePdfActions({ doc, address, whatsAppUrl, message, testId, onWays }: {
  /** A customer document (estimate, invoice, receipt)… */
  doc?: { kind: ShareKind; id: string };
  /** …or any other PDF a signed-in colleague may fetch (the fleet report): where to read it and where to download it. */
  address?: { view: string; download: string };
  whatsAppUrl: string | null;
  /** The words to go with the shared file when there is no prepared WhatsApp message. */
  message?: string;
  testId: string;
  /** Told which buttons this device shows (so the note above them describes exactly those). */
  onWays?: (ways: WhatsAppWay[]) => void;
}) {
  const view = address?.view ?? (doc ? pdfAddress(doc.kind, doc.id) : '');
  const download = address?.download ?? (doc ? pdfAddress(doc.kind, doc.id, true) : '');
  const [file, setFile] = useState<File | null>(null);
  const [canShare, setCanShare] = useState(false);
  // A computer until the browser says otherwise (decided after the page loads, so the server and the browser agree).
  const [mobile, setMobile] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const asked = useRef('');

  useEffect(() => {
    setMobile(detectDevice(navigator.userAgent, { maxTouchPoints: navigator.maxTouchPoints }).mobile);
  }, []);

  useEffect(() => {
    const nav = navigator as unknown as ShareNavigator;
    // Only phones and tablets that can share a PDF fetch the file at all.
    if (!detectDevice(navigator.userAgent, { maxTouchPoints: navigator.maxTouchPoints }).mobile) return;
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

  // On a computer: WhatsApp Web with the message, and the PDF downloads at the same time.
  const web = whatsAppWebUrl(whatsAppUrl, message);
  const openWeb = () => {
    if (!download) return;
    const a = document.createElement('a');
    a.href = download;
    a.download = '';
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setNote(WHATSAPP_WEB_NOTE);
  };

  const ways = whatsAppWays({ mobile, canShareFile: canShare, whatsAppUrl, message });
  const shown = ways.join(',');
  useEffect(() => { onWays?.(shown.split(',') as WhatsAppWay[]); }, [shown, onWays]);
  const look = (way: (typeof ways)[number]) => (ways[0] === way ? green : plain);
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1" data-testid={`${testId}-share`} data-device={mobile ? 'mobile' : 'desktop'}>
      <span className="inline-flex max-w-full flex-wrap items-center gap-2">
        {ways.map((way) => way === 'share-file' ? (
          <button key={way} type="button" onClick={share} disabled={!file || busy} data-testid={`${testId}-share-pdf`} className={look(way)}>
            {file ? 'Share PDF on WhatsApp' : 'Getting the PDF ready…'}
          </button>
        ) : way === 'whatsapp-web' && web ? (
          <a key={way} href={web} target="_blank" rel="noopener noreferrer" onClick={openWeb} data-testid={`${testId}-web`} className={look(way)}>
            Send on WhatsApp Web
          </a>
        ) : way === 'open-whatsapp' && whatsAppUrl ? (
          <a key={way} href={whatsAppUrl} target="_blank" rel="noopener noreferrer" data-testid={`${testId}-open`} className={look(way)}>
            Open WhatsApp
          </a>
        ) : way === 'download' ? (
          <a key={way} href={download} download data-testid={`${testId}-download`} className={look(way)}>
            Download PDF
          </a>
        ) : null)}
      </span>
      {note ? <span role="status" className="max-w-xs text-[11px] text-[var(--ejo-text-muted)]">{note}</span> : null}
    </span>
  );
}
