import { ResetPasswordForm } from './ResetPasswordForm';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/**
 * Set a new password from an emailed link. The token is read here, on the
 * server, so the form is in the first HTML (no Suspense boundary streamed in
 * beside it later).
 */
export default async function CustomerResetPasswordPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  return <ResetPasswordForm token={one(q.token) ?? ''} arrivedWith={one(q.error)} />;
}
