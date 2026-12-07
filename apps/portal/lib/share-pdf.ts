/**
 * Sharing a document's real PDF file from a phone (the Web Share API), and
 * what to do where a browser cannot: the plain rules, with nothing from the
 * browser imported, so they are tested as they are.
 *
 *   "Share PDF on WhatsApp"     phones and tablets that can share files: the
 *                               share sheet opens with the PDF file and the
 *                               message; the colleague picks WhatsApp and the
 *                               customer. Free: nothing is sent by us.
 *   "Send on WhatsApp Web"      computers (Stage 7): WhatsApp Web opens with
 *                               the message and its secure link, and the PDF
 *                               downloads, to attach in the chat if wanted.
 *   "Open WhatsApp"             the wa.me message with the secure document
 *                               link: the WhatsApp app on a phone that cannot
 *                               share files, or on a computer.
 *   "Download PDF"              always there.
 *
 * whatsAppWays gives the order for each device.
 */

export const SHARE_KINDS = ['ESTIMATE', 'INVOICE', 'RECEIPT'] as const;
export type ShareKind = (typeof SHARE_KINDS)[number];

export function isShareKind(v: unknown): v is ShareKind {
  return typeof v === 'string' && (SHARE_KINDS as readonly string[]).includes(v);
}

/** The signed-in address of a document's PDF (app/api/documents/pdf). */
export function pdfAddress(kind: ShareKind, id: string, download = false): string {
  return `/api/documents/pdf?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}${download ? '&download=1' : ''}`;
}

type ShareData = { files?: unknown[]; text?: string; title?: string };
/** The part of the browser's navigator this uses. */
export type ShareNavigator = { canShare?: (data: ShareData) => boolean; share?: (data: ShareData) => Promise<void> };

/** Whether this browser can hand the file to another app (WhatsApp). */
export function canShareFile(nav: ShareNavigator | null | undefined, file: unknown): boolean {
  if (!nav || !file || typeof nav.share !== 'function' || typeof nav.canShare !== 'function') return false;
  try {
    return nav.canShare({ files: [file] }) === true;
  } catch {
    return false;
  }
}

export type ShareOutcome = 'shared' | 'cancelled' | 'unsupported' | 'failed';

/**
 * Opens the share sheet with the PDF and the message.
 *   shared       the sheet took it (the colleague picks WhatsApp and sends)
 *   cancelled    the colleague closed the sheet: nothing to report
 *   unsupported  this browser cannot share files: use "Open WhatsApp"
 *   failed       it could, but did not: use "Open WhatsApp"
 */
export async function sharePdf(nav: ShareNavigator | null | undefined, o: { file: unknown; text?: string; title?: string }): Promise<ShareOutcome> {
  if (!canShareFile(nav, o.file)) return 'unsupported';
  try {
    await nav!.share!({ files: [o.file], ...(o.text ? { text: o.text } : {}), ...(o.title ? { title: o.title } : {}) });
    return 'shared';
  } catch (err) {
    return (err as { name?: string } | null)?.name === 'AbortError' ? 'cancelled' : 'failed';
  }
}

/** Which way to offer first: the file where the phone can share it, the link everywhere else. */
export function shareWay(nav: ShareNavigator | null | undefined, file: unknown): 'file' | 'link' {
  return canShareFile(nav, file) ? 'file' : 'link';
}

/** The written message inside a wa.me address, to go with the shared file. */
export function messageInWhatsAppUrl(url: string | null | undefined): string {
  if (!url) return '';
  try {
    return new URL(url).searchParams.get('text') ?? '';
  } catch {
    return '';
  }
}

/** What to tell the colleague after a share attempt (null: say nothing). */
export function shareNote(outcome: ShareOutcome): string | null {
  if (outcome === 'shared') return 'Choose WhatsApp, then the customer, and send.';
  if (outcome === 'cancelled') return null;
  return 'This device could not share the file. Use “Open WhatsApp” (it carries a link to the PDF) or “Download PDF”.';
}

/** The ways to send a document, in the order they are offered (the first is the main button). */
export type WhatsAppWay = 'share-file' | 'whatsapp-web' | 'open-whatsapp' | 'download';

/**
 * The order for this device (Stage 7):
 *   phone or tablet that can share files  share the PDF, then the wa.me link, then download
 *   phone or tablet that cannot           the wa.me link, then download
 *   computer                              WhatsApp Web (and the PDF downloads), the wa.me link, download
 * Without a prepared message there is no WhatsApp link; a computer still
 * gets WhatsApp Web when there are words to send (the colleague picks the
 * chat there).
 */
export function whatsAppWays(o: { mobile: boolean; canShareFile: boolean; whatsAppUrl: string | null | undefined; message?: string | null }): WhatsAppWay[] {
  const ways: WhatsAppWay[] = [];
  if (o.mobile) {
    if (o.canShareFile) ways.push('share-file');
    if (o.whatsAppUrl) ways.push('open-whatsapp');
  } else {
    if (o.whatsAppUrl || o.message) ways.push('whatsapp-web');
    if (o.whatsAppUrl) ways.push('open-whatsapp');
  }
  ways.push('download');
  return ways;
}

/**
 * WhatsApp Web with the same message as a wa.me address: to the same
 * number with the same words (or, with no number, the words alone: the
 * colleague picks the chat). Null when there is nothing to send.
 */
export function whatsAppWebUrl(waUrl: string | null | undefined, message?: string | null): string | null {
  let phone = '';
  let text = message ?? '';
  if (waUrl) {
    try {
      const u = new URL(waUrl);
      if (u.hostname === 'wa.me' || u.hostname === 'api.whatsapp.com') {
        phone = (u.hostname === 'wa.me' ? u.pathname.slice(1) : u.searchParams.get('phone') ?? '').replace(/\D/g, '');
        text = u.searchParams.get('text') ?? text;
      }
    } catch {
      // not an address: the words alone
    }
  }
  if (!phone && !text) return null;
  const q = new URLSearchParams();
  if (phone) q.set('phone', phone);
  if (text) q.set('text', text);
  return `https://web.whatsapp.com/send?${q.toString().replace(/\+/g, '%20')}`;
}

/** What to tell the colleague after WhatsApp Web opened (the PDF downloads at the same time). */
export const WHATSAPP_WEB_NOTE = 'WhatsApp Web opened with the message and the secure link. The PDF is downloading: attach it in the chat if you want to send the file too.';

/**
 * What the buttons shown on THIS device do, for the note under a prepared
 * message (the server's note says only that it is ready). It names only
 * the buttons in `ways`, so a computer is never told about the phone's
 * share sheet and a phone is never told about WhatsApp Web.
 *   document   an estimate, invoice or receipt (the PDF can go too)
 *   link       a message with a link only (a set-password link)
 */
export function waysNote(ways: readonly WhatsAppWay[], what: 'document' | 'link'): string {
  const has = (w: WhatsAppWay) => ways.includes(w);
  const parts: string[] = [];
  if (has('share-file')) parts.push('“Share PDF on WhatsApp” sends the PDF itself with the message');
  if (has('whatsapp-web')) {
    parts.push(what === 'document'
      ? '“Send on WhatsApp Web” opens WhatsApp Web with the message and its link to the PDF, and downloads the PDF to attach if you want'
      : '“Send on WhatsApp Web” opens WhatsApp Web with the message');
  }
  if (has('open-whatsapp')) {
    parts.push(has('whatsapp-web')
      ? '“Open WhatsApp” sends the same message from the WhatsApp app instead'
      : what === 'document' ? '“Open WhatsApp” sends the message with a link to the PDF' : '“Open WhatsApp” opens WhatsApp with the message: check it and send');
  }
  if (what === 'document' && has('download') && !has('share-file') && !has('whatsapp-web')) parts.push('“Download PDF” saves the file');
  return parts.length ? `${parts.join('; ')}.` : '';
}

/** The ways a message with a link only (no PDF) is offered: WhatsApp Web first on a computer, the WhatsApp app everywhere. */
export function linkWays(o: { mobile: boolean }): WhatsAppWay[] {
  return o.mobile ? ['open-whatsapp'] : ['whatsapp-web', 'open-whatsapp'];
}
