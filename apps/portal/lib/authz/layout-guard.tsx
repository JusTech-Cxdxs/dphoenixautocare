import type { ReactNode } from 'react';
import { AccessDeniedRedirect } from '@/components/AccessDeniedRedirect';
import { anyPageRefusal, organisationWideRefusal, pageRefusal } from './server';
import type { PermissionKey } from './catalogue';

/**
 * The server-side guard for a LAYOUT (everything under a folder, pasted
 * links included). Null when allowed; otherwise the refusal to show in place
 * of the section, which moves the browser to the access-denied page. The
 * section's pages are never shown, and each page keeps its own guardPage.
 *
 * Not a redirect: a redirect thrown by a layout while the page streams in
 * breaks the router in the browser (React error #310, "rendered more hooks
 * than during the previous render"), although the access-denied page still
 * shows. A page's own redirect does not.
 *
 *   const refused = await layoutGuard('admin.users.manage', '/users');
 *   if (refused) return refused;
 */
export async function layoutGuard(key: PermissionKey, where: string): Promise<ReactNode | null> {
  const to = await pageRefusal(key, where);
  return to ? <AccessDeniedRedirect href={to} /> : null;
}

/** layoutGuard for sections open to people with ANY of several permissions. */
export async function layoutGuardAny(keys: PermissionKey[], where: string): Promise<ReactNode | null> {
  const to = await anyPageRefusal(keys, where);
  return to ? <AccessDeniedRedirect href={to} /> : null;
}

/** layoutGuard for pages about the whole organisation (Headquarters): holding the permission for one's own branch is not enough. */
export async function layoutGuardOrganisationWide(key: PermissionKey, where: string): Promise<ReactNode | null> {
  const to = await organisationWideRefusal(key, where);
  return to ? <AccessDeniedRedirect href={to} /> : null;
}
