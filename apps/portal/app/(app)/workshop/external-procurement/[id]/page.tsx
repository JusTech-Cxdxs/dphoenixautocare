import { redirect } from 'next/navigation';

/** Outside purchases are Purchase Requests now (Stage 6): the old address opens the request. */
export default async function ExternalProcurementRequest({ params }: { params: Promise<{ id: string }> }): Promise<never> {
  const { id } = await params;
  redirect(`/workshop/purchase-requests/${encodeURIComponent(id)}`);
}
