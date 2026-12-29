import type { ReactNode } from 'react';
import { AccessDeniedRedirect } from '@/components/AccessDeniedRedirect';
import { anyPageRefusal, organisationWideRefusal, pageRefusal, vehicleAccess } from './server';
import { RECORD_PAGES, ruleFor } from './page-areas';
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

/**
 * The guard of a page by its own address (with [id] for its record), taking
 * the permission from the page-access map (lib/authz/page-areas: AREAS, BOTH
 * and RECORD_PAGES), so the page, the menu, the hub, the dashboard and the
 * page-by-role table in docs/ROLES_AND_ACCESS.md all say the same thing
 * (tests/page-access-table.test.ts). Returns the refusal, like layoutGuard.
 *
 *   const refused = await layoutGuardRoute('/workshop/job-cards/[id]/check-in');
 *   if (refused) return refused;
 */
export async function layoutGuardRoute(url: string, where: string = url): Promise<ReactNode | null> {
  const rule = ruleFor(url);
  if (!rule) throw new Error(`No access rule for ${url}: add it to lib/authz/page-areas.ts`);
  // A person who works their own jobs (a technician, a supervisor; also when another role of theirs, such as
  // Accounts, reaches more jobs) may open the pages that say so, for what is on their own jobs: the page itself
  // checks the record is on one of them (the vehicle page: getVehiclePassport with onMyOwnJobs).
  const ownJobs = rule.ownJobs && RECORD_PAGES.some((r) => r.url === url && r.ownJobs) && (await vehicleAccess()) === 'own-jobs';
  if (!ownJobs && rule.any.length) {
    const refused = await layoutGuardAny(rule.any, where);
    if (refused) return refused;
  }
  for (const key of rule.all) {
    const refused = await layoutGuard(key, where);
    if (refused) return refused;
  }
  return null;
}
