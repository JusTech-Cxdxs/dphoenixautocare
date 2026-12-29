import { redirect } from 'next/navigation';

/** Outside purchases are Purchase Requests now (Stage 6): the old address opens the new list. */
export default function ExternalProcurementList(): never {
  redirect('/workshop/purchase-requests');
}
