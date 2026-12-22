import { NextResponse, type NextRequest } from 'next/server';
import { prisma } from '@ejo/database';
import { allows, getPrincipal, seeJobCard } from '@/lib/authz/server';
import { estimatePdfFor, invoicePdfFor, receiptPdfFor } from '@/lib/document-pdfs';
import { isShareKind } from '@/lib/share-pdf';
import { logError } from '@/lib/errors';
import { canRevealPrivate } from '@/lib/private-customers';

export const dynamic = 'force-dynamic';
// The PDF renderer and its fonts need Node.js, not the edge.
export const runtime = 'nodejs';
export const maxDuration = 60;

const NO_STORE = { 'Cache-Control': 'private, no-store, max-age=0', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex, nofollow' } as const;
const gone = () => NextResponse.json({ error: 'This document is not available.' }, { status: 404, headers: NO_STORE });

/**
 * GET /api/documents/pdf?kind=ESTIMATE|INVOICE|RECEIPT&id=…[&download=1]
 *
 * A customer document's PDF for a signed-in colleague: the file behind
 * "Share PDF on WhatsApp" (the phone's share sheet takes the real file) and
 * "Download PDF". The same layout as the emailed copy (lib/document-pdfs), but drawn for the colleague: a private customer
 * appears as "Private client P-…" to anyone who may not see private customers.
 *
 *   ESTIMATE  id = the Job Card; only once the estimate is approved
 *   INVOICE   id = the invoice
 *   RECEIPT   id = the payment
 *
 * Who: anyone who may open the document's Job Card (the same fence as its
 * printed copy), within their own organisation. Read-only.
 */
export async function GET(request: NextRequest): Promise<Response> {
  try {
    const p = await getPrincipal().catch(() => null);
    if (!p?.userId) return NextResponse.json({ error: 'Sign in first.' }, { status: 401, headers: NO_STORE });
    // Estimates, invoices and receipts are money documents with the customer's contact details on them.
    if (!(await allows('workshop.job_card.money')) || !(await allows('workshop.customer.contact'))) return NextResponse.json({ error: 'Your role does not include these documents.' }, { status: 403, headers: NO_STORE });
    const q = request.nextUrl.searchParams;
    const kind = q.get('kind');
    const id = (q.get('id') ?? '').trim();
    if (!isShareKind(kind) || !/^[A-Za-z0-9_-]{8,64}$/.test(id)) return gone();

    // The document's Job Card decides who may have it.
    let jobCardId: string | null = null;
    if (kind === 'ESTIMATE') jobCardId = id;
    else if (kind === 'INVOICE') jobCardId = (await prisma.invoice.findUnique({ where: { id }, select: { jobCardId: true } }))?.jobCardId ?? null;
    else jobCardId = (await prisma.payment.findUnique({ where: { id }, select: { jobCardId: true } }))?.jobCardId ?? null;
    if (!jobCardId) return gone();
    try {
      await seeJobCard(jobCardId, 'documentPdf');
    } catch {
      return gone();
    }

    const organisationId = p.organisationId ?? undefined;
    // A colleague's copy: a private customer is shown only to someone who may see private customers (the customer's own copy is another route).
    const reveal = await canRevealPrivate();
    const doc = kind === 'ESTIMATE' ? await estimatePdfFor(id, organisationId, reveal) : kind === 'INVOICE' ? await invoicePdfFor(id, organisationId, reveal) : await receiptPdfFor(id, organisationId, reveal);
    if (!doc) return gone();
    return new Response(new Uint8Array(doc.pdf), {
      status: 200,
      headers: {
        ...NO_STORE,
        'Content-Type': 'application/pdf',
        'Content-Disposition': `${q.get('download') === '1' ? 'attachment' : 'inline'}; filename="${doc.fileName}"`,
        'Content-Length': String(doc.pdf.length),
      },
    });
  } catch (err) {
    const ref = logError('documents.pdf', err);
    return NextResponse.json({ error: `The PDF could not be made. Reference ${ref}.` }, { status: 500, headers: NO_STORE });
  }
}
