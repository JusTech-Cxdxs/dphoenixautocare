/**
 * Sending a document: email and WhatsApp in one step, the real PDF file
 * through the phone's share sheet, and the fallback where a browser cannot
 * share files (lib/share-pdf.ts). Then the wiring, read from the source:
 * "Send estimate" returns the WhatsApp message with the emailed approval
 * link, invoices and receipts get the same choices, and the PDF route is
 * fenced by the document's Job Card.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canShareFile, isShareKind, messageInWhatsAppUrl, pdfAddress, shareNote, sharePdf, shareWay, type ShareNavigator } from '../lib/share-pdf';

const ROOT = join(__dirname, '..', '..');
const src = (p: string) => readFileSync(join(ROOT, p), 'utf8');
const body = (s: string, fn: string) => { const a = s.indexOf(`function ${fn}(`); assert.ok(a >= 0, `${fn} exists`); return s.slice(a, s.indexOf('\n}\n', a)); };
const FILE = { name: 'Estimate-JC-2026-000001.pdf', type: 'application/pdf' };

test('a phone that can share files gets the file; everything else gets the link', () => {
  const phone: ShareNavigator = { canShare: (d) => Boolean(d.files?.length), share: async () => undefined };
  assert.equal(canShareFile(phone, FILE), true);
  assert.equal(shareWay(phone, FILE), 'file');
  // No Web Share at all (most computers), share without files (older phones), or a browser that says no.
  for (const nav of [undefined, null, {}, { share: async () => undefined }, { canShare: () => false, share: async () => undefined }, { canShare: () => { throw new Error('no'); }, share: async () => undefined }] as (ShareNavigator | null | undefined)[]) {
    assert.equal(canShareFile(nav, FILE), false);
    assert.equal(shareWay(nav, FILE), 'link');
  }
  // No file yet (still being fetched): never offered.
  assert.equal(canShareFile(phone, null), false);
});

test('sharing hands over the PDF and the message; a closed sheet is not an error', async () => {
  const got: unknown[] = [];
  const phone: ShareNavigator = { canShare: () => true, share: async (d) => { got.push(d); } };
  assert.equal(await sharePdf(phone, { file: FILE, text: 'Hello', title: FILE.name }), 'shared');
  assert.deepEqual(got, [{ files: [FILE], text: 'Hello', title: FILE.name }]);
  const closes: ShareNavigator = { canShare: () => true, share: async () => { throw Object.assign(new Error('closed'), { name: 'AbortError' }); } };
  assert.equal(await sharePdf(closes, { file: FILE }), 'cancelled');
  const breaks: ShareNavigator = { canShare: () => true, share: async () => { throw Object.assign(new Error('denied'), { name: 'NotAllowedError' }); } };
  assert.equal(await sharePdf(breaks, { file: FILE }), 'failed');
  assert.equal(await sharePdf({}, { file: FILE }), 'unsupported');
  assert.equal(await sharePdf(undefined, { file: FILE }), 'unsupported');
});

test('the fallback is said in plain words, and points at the link and the download', () => {
  assert.equal(shareNote('shared'), 'Choose WhatsApp, then the customer, and send.');
  assert.equal(shareNote('cancelled'), null);
  for (const o of ['unsupported', 'failed'] as const) assert.match(shareNote(o)!, /Open WhatsApp.*Download PDF/);
});

test('the message inside a wa.me address, and the PDF address', () => {
  assert.equal(messageInWhatsAppUrl('https://wa.me/2348031234567?text=Hello%20Ada%0AEstimate%20ready'), 'Hello Ada\nEstimate ready');
  assert.equal(messageInWhatsAppUrl(null), '');
  assert.equal(messageInWhatsAppUrl('not a url'), '');
  assert.equal(pdfAddress('INVOICE', 'abc12345'), '/api/documents/pdf?kind=INVOICE&id=abc12345');
  assert.equal(pdfAddress('ESTIMATE', 'abc12345', true), '/api/documents/pdf?kind=ESTIMATE&id=abc12345&download=1');
  assert.equal(isShareKind('RECEIPT'), true);
  assert.equal(isShareKind('SERVICE_ESTIMATE'), false);
});

test('"Send estimate": the email with the PDF and the WhatsApp message in one step, with one approval link', () => {
  const ws = src('lib/actions/workshop.ts');
  const fn = body(ws, 'notifyCustomerOfApprovedEstimate');
  assert.match(fn, /Promise<EstimateSent( \| ContactRefused)?>/);
  // One approval link is made, and both the email and the WhatsApp message carry it.
  assert.equal(fn.split('issueApprovalLink(').length - 1, 1);
  assert.match(fn, /sent\.whatsAppUrl = await estimateShareUrl\([\s\S]*\{ url: approvalUrl, expiresAt: approval\?\.expiresAt \?\? null/);
  assert.match(fn, /const made = await estimatePdfFor\(jobCardId\);[\s\S]*sent\.emailed = true;[\s\S]*return sent;/);
  const share = src('lib/whatsapp/estimate-share.ts');
  assert.ok(!share.includes('issueApprovalLink'), 'the share message never makes a second approval link');
  assert.match(share, /issueDocumentLink\(\{ organisationId: jc\.organisationId, kind: 'ESTIMATE'/);
  // The screen: one button, then the choices, in one place before and after sending.
  const panel = src('components/SendEstimatePanel.tsx');
  assert.match(panel, /label="Send estimate"/);
  assert.match(panel, /<SharePdfActions key=\{sent\.at\} doc=\{\{ kind: 'ESTIMATE', id: jobCardId \}\} whatsAppUrl=\{sent\.whatsAppUrl\}/);
  const page = src('app/(app)/workshop/job-cards/[id]/page.tsx');
  // Stage 5: a free rework not yet sent is started without the customer's approval instead (ReworkPanel).
  assert.match(page, /\{estimate\?\.status === 'MANAGER_APPROVED' && !direct && !\(reworkView\?\.charge === 'FREE' && !estimate\.customerNotifiedAt\) \? \(\s*<SendEstimatePanel/);
  assert.ok(!page.includes('Notify customer'), 'the old button is gone');
});

test('estimates, invoices and receipts all offer: share the PDF, open WhatsApp, download', () => {
  const actions = src('components/SharePdfActions.tsx');
  for (const must of ['Share PDF on WhatsApp', 'Open WhatsApp', 'Download PDF', 'canShareFile(', 'sharePdf(', 'pdfAddress(doc.kind, doc.id, true)', 'pdfAddress(doc.kind, doc.id)']) assert.ok(actions.includes(must), must);
  // The file is fetched before the press, so the press opens the share sheet at once.
  assert.match(actions, /useEffect\(\(\) => \{[\s\S]*fetch\(view, /);
  const button = src('components/WhatsAppSendButton.tsx');
  assert.match(button, /state\?\.ok && 'document' in prepare \? \(\s*<SharePdfActions doc=\{prepare\.document\} whatsAppUrl=\{state\.url\} testId=\{testId\} onWays=\{onWays\} \/>/);
  // Nothing paid: no template send is added by this step.
  assert.ok(!actions.includes('sendWhatsAppNow'));
});

test('the PDF route: signed in, fenced by the Job Card, the same PDFs as the email', () => {
  const route = src('app/api/documents/pdf/route.ts');
  assert.match(route, /if \(!p\?\.userId\) return NextResponse\.json\(\{ error: 'Sign in first\.' \}, \{ status: 401/);
  assert.match(route, /await seeJobCard\(jobCardId, 'documentPdf'\)/);
  assert.ok(route.indexOf('seeJobCard(') < route.indexOf('estimatePdfFor('), 'the fence comes before the PDF is made');
  for (const fn of ['estimatePdfFor(id, organisationId, reveal)', 'invoicePdfFor(id, organisationId, reveal)', 'receiptPdfFor(id, organisationId, reveal)']) assert.ok(route.includes(fn), fn);
  // A colleague's copy is drawn for what that colleague may see: a private customer is masked unless they may reveal.
  assert.match(route, /const reveal = await canRevealPrivate\(\);/);
  assert.match(route, /no-store/);
  // Not one of the addresses open without signing in.
  assert.ok(!/ALWAYS_PUBLIC = \[[^\]]*documents/.test(src('middleware.ts')));
});
