/**
 * Sharing a document's real PDF file from a phone (the Web Share API), and
 * what to do where a browser cannot: the plain rules, with nothing from the
 * browser imported, so they are tested as they are.
 *
 *   "Share PDF on WhatsApp"  the phone's share sheet opens with the PDF file
 *                            and the message; the colleague picks WhatsApp
 *                            and the customer. Free: nothing is sent by us.
 *   "Open WhatsApp"          where files cannot be shared (most computers):
 *                            the wa.me message with the secure document link.
 *   "Download PDF"           always there.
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
