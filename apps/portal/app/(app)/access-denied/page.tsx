import { AccessDeniedView } from '@/components/AccessDenied';
import { NoOwnerPointer } from '../organisation/no-owner-pointer';

export default async function AccessDenied({ searchParams }: { searchParams: Promise<{ area?: string }> }) {
  const { area } = await searchParams;
  // A refused section moves here (components/AccessDeniedRedirect), so the platform account's
  // "no Owner / MD yet" pointer shows on every refusal, not only on a typed-in address.
  return <AccessDeniedView area={area} extra={<NoOwnerPointer className="mt-6" />} />;
}
