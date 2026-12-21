import { issueDocumentLink } from '@/lib/document-links';
import { customerLinks } from '@/lib/customer-links-core';
import { websiteBaseUrl } from '@/lib/portal-url';
import { customerWhatsAppUrl, estimateMessage } from '@/lib/whatsapp-messages';
import { workshopContactFor } from '@/lib/workshop-core';
import { whatsAppShareUrlFor } from '@ejo/utils/whatsapp';

/**
 * The estimate's WhatsApp message as a wa.me address: the same words as the
 * email, the approval link it is given (never a new one here, so the emailed
 * link keeps working) and the estimate PDF as a secure document link
 * (/d/<token>). The colleague opens it and sends it from their own phone;
 * the server sends nothing. Null when no phone on file can take WhatsApp.
 *
 * The callers check who may send (lib/actions/workshop
 * notifyCustomerOfApprovedEstimate, lib/actions/customer-approval).
 */
export async function estimateShareUrl(
  jc: {
    id: string; branchId: string; jobNumber: string; organisationId: string;
    customer: { fullName: string; title?: string | null; phone?: string | null; altPhone?: string | null; customerType: unknown };
    vehicle: { make?: string | null; model?: string | null; plateNumber?: string | null };
  },
  userId: string,
  a: { url: string | null; expiresAt: Date | null; total: number; deposit: number },
): Promise<string | null> {
  if (!whatsAppShareUrlFor([jc.customer.phone, jc.customer.altPhone], 'x')) return null;
  const pdf = await issueDocumentLink({ organisationId: jc.organisationId, kind: 'ESTIMATE', recordId: jc.id, createdById: userId });
  return customerWhatsAppUrl(jc.customer, estimateMessage({
    customerName: jc.customer.fullName, customerTitle: jc.customer.title, customerOrganisation: jc.customer.customerType === 'ORGANIZATION',
    organisation: String(jc.customer.customerType) === 'ORGANIZATION',
    vehicle: jc.vehicle,
    jobNumber: jc.jobNumber,
    total: a.total,
    deposit: a.deposit,
    approvalUrl: a.url,
    approvalExpiresOn: a.expiresAt,
    pdfUrl: pdf.url,
    portalUrl: customerLinks(websiteBaseUrl()).jobCard(jc.id),
    workshop: await workshopContactFor(jc.branchId),
  }));
}
