import { AccessDeniedView } from '@/components/AccessDenied';

export default async function AccessDenied({ searchParams }: { searchParams: Promise<{ area?: string }> }) {
  const { area } = await searchParams;
  return <AccessDeniedView area={area} />;
}
