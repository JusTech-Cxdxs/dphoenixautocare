import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { OrgTrail } from '@/components/OrgTrail';
import { PageHeader } from '@/components/ui';
import { DirectInvoiceForm } from '@/components/DirectInvoiceForm';
import { directInvoiceSettings } from '@/lib/actions/direct-invoice';

export const metadata = { title: 'Direct invoice' };

/**
 * Phase 5: the direct invoice. The MD or the Front Desk chooses the customer and the vehicle, writes the items and
 * issues the invoice: no check-in, inspection, QC or release. The same invoice numbers, payments, Owed, reminders
 * and history as every job (lib/actions/direct-invoice.ts).
 */
export default async function DirectInvoicePage() {
  const refused = await layoutGuardRoute('/workshop/invoices/new');
  if (refused) return refused;
  const s = await directInvoiceSettings();
  const hint = s.discountNeedsMd && s.discountApprovalPercent !== null
    ? `A discount above ${s.discountApprovalPercent}% of the subtotal needs the MD: ask the MD to issue it.`
    : null;
  return (
    <div className="mx-auto w-full max-w-3xl p-4 sm:p-8">
      <PageHeader
        icon="receipt"
        back={{ href: '/workshop', label: 'Back to Workshop' }}
        title="Direct invoice"
        description={<>An invoice for a customer and a vehicle, without the job card steps. <span className="block text-xs"><OrgTrail area="Workshop" /></span></>}
      />
      <DirectInvoiceForm vat={s.vat} discountHint={hint} />
    </div>
  );
}
