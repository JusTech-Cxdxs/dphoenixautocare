import { redirect } from 'next/navigation';
import { printGuard } from '@/lib/authz/print-guard';
import { PURCHASE_REQUEST_KEYS } from '@/lib/authz/catalogue';
import { orNotFound } from '@/lib/or-not-found';
import { getPurchaseRequest } from '@/lib/actions/purchase-requests';

/** The printed outside purchase is the Purchase Slip now (Stage 6): the old address opens it, for those who may. */
export default async function PrintExternalProcurement({ params }: { params: Promise<{ id: string }> }) {
  const refused = await printGuard({ any: PURCHASE_REQUEST_KEYS }, '/print/purchase-requests');
  if (refused) return refused;
  const { id } = await params;
  const { r } = await orNotFound(getPurchaseRequest(id));
  redirect(`/print/purchase-requests/${encodeURIComponent(r.id)}`);
}
