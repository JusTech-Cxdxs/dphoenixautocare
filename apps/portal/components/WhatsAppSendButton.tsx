'use client';

import { useCallback, useEffect, useState, useTransition } from 'react';
import { makeWelcomeWhatsAppMessage, makeWhatsAppMessage, sendWhatsAppNow, type WhatsAppPrepared, type WhatsAppSentNow } from '@/lib/actions/whatsapp';
import { staffSetPasswordOnWhatsApp } from '@/lib/actions/users-admin';
import { linkWays, waysNote, whatsAppWebUrl, type WhatsAppWay } from '@/lib/share-pdf';
import { detectDevice } from '@ejo/utils/pwa';
import { SharePdfActions } from './SharePdfActions';

type Prepare =
  | { document: { kind: 'ESTIMATE' | 'INVOICE' | 'RECEIPT'; id: string } }
  | { access: { customerId: string; kind: 'welcome' | 'access' } }
  /** A staff member's set-password link (Stage 7): the same link as the email. */
  | { staff: { userId: string } };

const plain = 'inline-flex items-center rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-1.5 text-xs font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]';

/**
 * A prepared message without a PDF (a set-password link): on a phone the
 * WhatsApp app (wa.me); on a computer WhatsApp Web first, the app beside it.
 */
function WhatsAppLinks({ url, testId, className, onWays }: { url: string; testId: string; className: string; onWays?: (ways: WhatsAppWay[]) => void }) {
  const [mobile, setMobile] = useState(false);
  useEffect(() => { setMobile(detectDevice(navigator.userAgent, { maxTouchPoints: navigator.maxTouchPoints }).mobile); }, []);
  const web = mobile ? null : whatsAppWebUrl(url);
  useEffect(() => { onWays?.(linkWays({ mobile: !web })); }, [web, onWays]);
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-2">
      {web ? <a href={web} target="_blank" rel="noopener noreferrer" data-testid={`${testId}-web`} className={className}>Send on WhatsApp Web</a> : null}
      <a href={url} target="_blank" rel="noopener noreferrer" data-testid={`${testId}-open`} className={web ? plain : className}>
        Open WhatsApp
      </a>
    </span>
  );
}

const green = 'inline-flex items-center rounded-[var(--ejo-radius-md)] bg-[var(--ejo-success)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-60';

/**
 * "Send on WhatsApp" for a document (with its PDF as a secure link), the
 * portal set-password link, or a staff member's set-password link (the same
 * link as their email; Stage 7). Two steps, so it works on phones and past
 * pop-up blockers: the press asks the server to prepare the message (a new
 * link each time, audited), then "Open WhatsApp" appears as an ordinary link
 * the colleague taps; WhatsApp opens with the message written and they send
 * it themselves. Nothing is sent by the server. Shown only when the
 * customer's phone can take WhatsApp (the page decides).
 *
 * For a document, a phone also gets "Share PDF on WhatsApp" (the real PDF
 * file through the phone's share sheet) and everyone gets "Download PDF"
 * (components/SharePdfActions).
 *
 * With automatic sending set up (sendNow, from the page: Meta's WhatsApp
 * Business Platform configured), a document also offers "Send now on
 * WhatsApp": the server sends the approved template with the PDF, to a
 * customer who agreed to WhatsApp messages. "Open WhatsApp" stays beside it.
 */
export function WhatsAppSendButton({ prepare, label = 'Send on WhatsApp', testId = 'send-on-whatsapp', sendNow = false }: { prepare: Prepare; label?: string; testId?: string; sendNow?: boolean }) {
  const [state, setState] = useState<WhatsAppPrepared | null>(null);
  const [sent, setSent] = useState<WhatsAppSentNow | null>(null);
  const [pending, start] = useTransition();
  // The buttons this device shows once the message is ready: the note describes exactly those.
  const [ways, setWays] = useState<WhatsAppWay[]>([]);
  const onWays = useCallback((w: WhatsAppWay[]) => setWays(w), []);
  const run = () => start(async () => {
    setState(null);
    setState('document' in prepare ? await makeWhatsAppMessage(prepare.document) : 'staff' in prepare ? await staffSetPasswordOnWhatsApp(prepare.staff) : await makeWelcomeWhatsAppMessage(prepare.access));
  });
  const runNow = () => start(async () => {
    if (!('document' in prepare)) return;
    setSent(null);
    setSent(await sendWhatsAppNow(prepare.document));
  });
  const now = sendNow && 'document' in prepare;
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-1" data-testid={`${testId}-panel`}>
      {now ? (
        <span className="inline-flex flex-col items-start gap-1">
          <button type="button" onClick={runNow} disabled={pending || sent?.ok === true} data-testid={`${testId}-now`} className={green}>
            {pending ? 'Sending…' : sent?.ok ? 'Sent on WhatsApp' : 'Send now on WhatsApp'}
          </button>
          {sent ? (
            <span role={sent.ok ? 'status' : 'alert'} className={`max-w-xs text-[11px] ${sent.ok ? 'text-[var(--ejo-text-muted)]' : 'text-[var(--ejo-error)]'}`}>{sent.ok ? sent.note : sent.message}</span>
          ) : null}
        </span>
      ) : null}
      {state?.ok && 'document' in prepare ? (
        <SharePdfActions doc={prepare.document} whatsAppUrl={state.url} testId={testId} onWays={onWays} />
      ) : state?.ok ? (
        <WhatsAppLinks url={state.url} testId={testId} className={green} onWays={onWays} />
      ) : (
        <button type="button" onClick={run} disabled={pending} data-testid={testId} className={green}>
          {pending ? 'Preparing the message…' : label}
        </button>
      )}
      {state ? (
        <span role={state.ok ? 'status' : 'alert'} className={`max-w-xs text-[11px] ${state.ok ? 'text-[var(--ejo-text-muted)]' : 'text-[var(--ejo-error)]'}`} data-testid={`${testId}-note`}>
          {state.ok ? [state.note, waysNote(ways, 'document' in prepare ? 'document' : 'link')].filter(Boolean).join(' ') : state.message}
          {state.ok ? (
            <>
              {' '}
              <button type="button" onClick={run} disabled={pending} className="font-medium text-[var(--ejo-primary)] hover:underline">
                Prepare it again
              </button>
            </>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}
