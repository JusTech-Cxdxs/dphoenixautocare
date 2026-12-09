import { CustomerSignInForm } from './SignInForm';

const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? null;

/**
 * The client portal sign-in page. The address is read here, on the server,
 * rather than with useSearchParams in a Suspense boundary: that streamed the
 * whole page into a hidden copy that the browser moves into place later, and
 * on a slow load the form could be in the page twice.
 */
export default async function CustomerPortalLoginPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const q = await searchParams;
  return <CustomerSignInForm redirect={one(q.redirect)} reset={one(q.reset)} reason={one(q.error) ?? one(q.status)} />;
}
