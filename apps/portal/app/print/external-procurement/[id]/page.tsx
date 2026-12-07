import { redirect } from 'next/navigation';

/** The printed outside purchase is the Purchase Slip now (Stage 6). */
export default async function PrintExternalProcurement({ params }: { params: Promise<{ id: string }> }): Promise<never> {
  const { id } = await params;
  redirect(`/print/purchase-requests/${encodeURIComponent(id)}`);
}
