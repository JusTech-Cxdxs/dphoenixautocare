import { redirect } from 'next/navigation';

/** Purchase Requests are raised from the job's Purchases and costs page (Stage 6). */
export default async function RequestProcurement({ params }: { params: Promise<{ id: string }> }): Promise<never> {
  const { id } = await params;
  redirect(`/workshop/job-cards/${encodeURIComponent(id)}/purchases`);
}
