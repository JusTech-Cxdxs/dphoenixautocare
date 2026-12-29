/**
 * The protected pages and the permission(s) any of which opens them (each
 * page's guardPage), and the pages everyone signed in may open. Shared by
 * the role matrix (e2e/role-matrix.spec.ts), the demo role tour
 * (lib/demo/tour.ts, tests/demo-tour.test.ts) and its e2e proof — so a
 * tour can never promise a page the catalogue refuses, or the reverse.
 */
import { PURCHASE_REQUEST_KEYS, STORE_COST_PERMISSIONS, scopeFor, worksOwnJobs, type PermissionKey, type Principal } from './catalogue';
import { featureOn, moduleIsOn } from '../modules';

/** Protected areas and the permission(s) any of which opens them (from each page's guard). */
export const AREAS: { url: string; needs: PermissionKey[] }[] = [
  { url: '/users', needs: ['admin.users.manage'] },
  { url: '/roles', needs: ['admin.roles.manage'] },
  { url: '/permissions', needs: ['admin.roles.manage'] },
  { url: '/settings', needs: ['admin.settings.manage'] },
  { url: '/organisation', needs: ['admin.organisation.manage'] },
  { url: '/structure', needs: ['admin.structure.manage'] },
  { url: '/branches', needs: ['admin.structure.manage'] },
  { url: '/audit-logs', needs: ['audit.view'] },
  { url: '/recycle-bin', needs: ['admin.recycle_bin.manage'] },
  { url: '/data-exchange', needs: ['dataexchange.import.run', 'dataexchange.import.approve'] },
  { url: '/data-requests', needs: ['privacy.requests.manage'] },
  { url: '/analytics', needs: ['analytics.business.view'] },
  { url: '/workshop', needs: ['workshop.view'] },
  { url: '/workshop/job-cards', needs: ['workshop.job_card.view'] },
  { url: '/workshop/vehicle-service', needs: ['workshop.job_card.view'] },
  { url: '/workshop/customers', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { url: '/workshop/walk-in', needs: ['workshop.customer.manage'] },
  // Row 27: the MD gives and takes back the right to release.
  { url: '/workshop/release-right', needs: ['workshop.vehicle.release'] },
  // Flexible but documented: the MD's one page of everything skipped, by whom and when.
  { url: '/workshop/skipped', needs: ['workshop.vehicle.release'] },
  { url: '/workshop/custody', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { url: '/workshop/qc', needs: ['workshop.qc.perform', 'workshop.job.run_alone'] },
  { url: '/workshop/vehicle-service/book', needs: ['workshop.job_card.create'] },
  { url: '/workshop/refunds', needs: ['workshop.refund.record'] },
  { url: '/workshop/parts-requests', needs: ['store.view'] },
  { url: '/workshop/vehicle-service-custody', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { url: '/workshop/staff', needs: ['staff.records.manage'] },
  // Stage 5: what customers owe and what is overdue, with the reminders (the MD's).
  { url: '/workshop/owed', needs: ['finance.receivables.view'] },
  // Stage 6: Purchase Requests for those who work them; profit and cash for the MD.
  { url: '/workshop/purchase-requests', needs: PURCHASE_REQUEST_KEYS },
  { url: '/workshop/profit', needs: ['finance.profit.view'] },
  // Phase 5: the direct invoice (an invoice without the job card steps): the MD, the Front Desk, or a role the MD switches on.
  { url: '/workshop/invoices/new', needs: ['workshop.invoice.direct'] },
  { url: '/inventory', needs: ['store.view'] },
  { url: '/inventory/parts', needs: ['store.view'] },
  // Delivery costs and margins: the Store, Finance, management and Warranty — not the workshop floor.
  { url: '/inventory/goods-receipts', needs: STORE_COST_PERMISSIONS },
  { url: '/inventory/pricing', needs: STORE_COST_PERMISSIONS },
  { url: '/inventory/estimate-matching', needs: ['store.view'] },
  { url: '/inventory/analytics', needs: ['analytics.inventory.view'] },
  { url: '/warranty', needs: ['warranty.view'] },
  { url: '/warranty/claims', needs: ['warranty.view'] },
  { url: '/warranty/analytics', needs: ['analytics.warranty.view'] },
  { url: '/security/visitors', needs: ['security.view'] },
  { url: '/security/incidents', needs: ['security.view'] },
  { url: '/security/on-premises', needs: ['security.view'] },
  { url: '/security/deliveries', needs: ['security.view', 'store.grn.record'] },
  { url: '/security/contractors', needs: ['security.view', 'security.pass.approve'] },
  { url: '/security/road-tests', needs: ['security.view', 'workshop.job_card.view'] },
  { url: '/plant', needs: ['plant.view'] },
  { url: '/plant/vehicles', needs: ['plant.view'] },
  { url: '/plant/kits', needs: ['plant.view'] },
  { url: '/plant/shipments', needs: ['plant.view'] },
  { url: '/plant/shipments/new', needs: ['plant.kit.receive'] },
  { url: '/plant/line', needs: ['plant.view'] },
  { url: '/plant/routes', needs: ['plant.view'] },
  { url: '/plant/qa', needs: ['plant.view'] },
  { url: '/schedule', needs: ['schedule.view', 'schedule.manage'] },
  { url: '/schedule/rooms', needs: ['schedule.view', 'schedule.manage'] },
  { url: '/notifications/broadcasts/analytics', needs: ['notifications.broadcast.send'] },
  { url: '/notifications/broadcasts', needs: ['notifications.broadcast.send'] },
  { url: '/notifications/broadcasts/new', needs: ['notifications.broadcast.send'] },
  { url: '/headquarters', needs: ['analytics.business.view'] },
  { url: '/analytics/workflows', needs: ['analytics.business.view'] },
  { url: '/enyo/learning', needs: ['enyo.manage', 'analytics.business.view'] },
  { url: '/enyo/models', needs: ['enyo.manage', 'analytics.business.view'] },
  { url: '/it', needs: ['audit.view'] },
  { url: '/audit-logs/errors', needs: ['audit.view'] },
  { url: '/integrity', needs: ['integrity.review'] },
  { url: '/settings/whatsapp', needs: ['admin.settings.manage'] },
  { url: '/users/new', needs: ['admin.users.manage'] },
  { url: '/crm', needs: ['crm.view'] },
  { url: '/fleet', needs: ['crm.view'] },
  { url: '/fleet/vehicles', needs: ['crm.view'] },
  { url: '/fleet/jobs', needs: ['crm.view'] },
  { url: '/data-exchange/new', needs: ['dataexchange.import.run'] },
  { url: '/data-exchange/exports', needs: ['dataexchange.export.run'] },
  { url: '/workshop/vehicles', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { url: '/workshop/service-tracker', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { url: '/security/vehicles', needs: ['security.view'] },
  { url: '/security/register', needs: ['security.view'] },
  { url: '/security/overdue', needs: ['security.view'] },
  { url: '/security/people-out', needs: ['security.view'] },
  { url: '/security/vehicles-inside', needs: ['security.view'] },
  { url: '/news', needs: ['website.news.manage'] },
];
/** Pages whose guard is a pair (a layout's permission AND the page's own): both are needed. */
export const BOTH: { url: string; needs: PermissionKey[] }[] = [
  { url: '/workshop/walk-in', needs: ['workshop.customer.manage', 'workshop.job_card.create'] },
  { url: '/workshop/custody', needs: ['workshop.job_card.view'] },
  { url: '/workshop/service-tracker', needs: ['workshop.job_card.view'] },
  { url: '/workshop/vehicle-service-custody', needs: ['workshop.job_card.view'] },
  { url: '/settings/support', needs: ['admin.settings.manage', 'support.manage'] },
  { url: '/settings/enyo', needs: ['admin.settings.manage', 'enyo.manage'] },
  { url: '/crm/support', needs: ['crm.view', 'support.tickets.manage'] },
];
/**
 * Pages of one record (an id in the address, written [id] here) whose permission is not the section's: the person
 * needs ANY of `needs`, and ALL of `both` too. The longest matching address wins over a section in AREAS. `ownJobs`:
 * a person who sees only the jobs they are on (a technician, a supervisor) opens it too: the page then shows only
 * what is on their own jobs.
 */
export type RecordPage = { url: string; needs: PermissionKey[]; both?: PermissionKey[]; ownJobs?: true; /** Only the platform (super-admin) account, on top of `needs`. */ platformOnly?: true };
export const RECORD_PAGES: RecordPage[] = [
  // Check-in is the front desk's (and the Manager's, who closes jobs): not the technician's or the supervisor's.
  { url: '/workshop/job-cards/[id]/check-in', needs: ['workshop.job_card.create', 'workshop.close.approve'], both: ['workshop.job_card.view'] },
  { url: '/workshop/job-cards/[id]/examination', needs: ['workshop.inspection.perform', 'workshop.job.run_alone'] },
  { url: '/workshop/job-cards/[id]/qc', needs: ['workshop.qc.perform', 'workshop.job.run_alone'] },
  // Releasing the vehicle is the MD's alone.
  { url: '/workshop/job-cards/[id]/release', needs: ['workshop.vehicle.release'] },
  // Stage 5: preparing the invoice of a job that went ahead without a price agreed: whoever issues invoices, with money.
  { url: '/workshop/job-cards/[id]/invoice', needs: ['workshop.payment.record', 'workshop.close.approve'], both: ['workshop.job_card.money'] },
  { url: '/workshop/job-cards/[id]/request-parts', needs: ['sourcing.request'] },
  // Stage 6: a job's Purchases and costs (never a technician), its reconciliation and profit (the MD), and one Purchase Request.
  { url: '/workshop/job-cards/[id]/purchases', needs: ['procurement.epr.request', 'procurement.epr.disburse', 'procurement.epr.approve', 'workshop.cost.view'] },
  { url: '/workshop/job-cards/[id]/reconciliation', needs: ['finance.profit.view'] },
  { url: '/workshop/purchase-requests/[id]', needs: PURCHASE_REQUEST_KEYS },
  // Estimate versions are all prices: only the people who see money.
  { url: '/workshop/job-cards/[id]/revisions', needs: ['workshop.estimate.edit', 'workshop.estimate.revision_approve', 'workshop.customer.notify'], both: ['workshop.job_card.money'] },
  { url: '/workshop/vehicle-service/[id]/inspection', needs: ['workshop.inspection.perform', 'workshop.job.run_alone'] },
  { url: '/workshop/vehicle-service/[id]/request-parts', needs: ['sourcing.request'] },
  { url: '/data-exchange/documents', needs: ['dataexchange.export.sensitive'] },
  { url: '/data-exchange/sap', needs: ['dataexchange.export.run', 'dataexchange.import.approve'] },
  { url: '/data-exchange/sap/[id]', needs: ['dataexchange.export.run', 'dataexchange.import.approve'] },
  { url: '/inventory/goods-receipts/new', needs: ['store.grn.record'] },
  { url: '/inventory/parts/[id]/edit', needs: ['store.parts.manage'] },
  { url: '/inventory/reorder', needs: ['analytics.inventory.view'] },
  // The read-only look at an organisation's live data: the platform account only (the page checks audit.view, then the platform flag).
  { url: '/organisation/check', needs: ['audit.view'], platformOnly: true },
  { url: '/organisation/workshop/[id]', needs: ['admin.structure.manage'] },
  // Phase 3: Organisation → Documents (the Terms and Conditions, the check-in tick boxes): the MD edits, the Administrator reads.
  { url: '/organisation/documents', needs: ['documents.settings.view'] },
  // A vehicle's page (by VIN): the customer and vehicle lists, Warranty, Security and the plant; a person on their own jobs only, for a vehicle on one of them.
  { url: '/vehicles/[vin]', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage', 'warranty.view', 'security.view', 'plant.view'], ownJobs: true },
];

/** Does the address (or a section pattern with [id]s) sit inside this section? Segment by segment; [x] matches any one segment. */
function sectionMatches(section: string, path: string): boolean {
  const a = section.split('/').filter(Boolean);
  const b = path.split('/').filter(Boolean);
  if (a.length > b.length) return false;
  return a.every((seg, i) => (seg.startsWith('[') ? Boolean(b[i]) : seg === b[i]));
}
const segments = (url: string) => url.split('/').filter(Boolean).length;
function longestMatch<T extends { url: string }>(list: readonly T[], path: string): T | undefined {
  return list.filter((x) => sectionMatches(x.url, path)).sort((x, y) => segments(y.url) - segments(x.url) || y.url.length - x.url.length)[0];
}

/** The permissions the guard of this page needs (the page's own address, with [id] for its record), from the maps above. Null: no rule. */
export function ruleFor(url: string): { any: PermissionKey[]; all: PermissionKey[]; ownJobs: boolean } | null {
  const record = RECORD_PAGES.find((r) => r.url === url);
  if (record) return { any: record.needs, all: record.both ?? [], ownJobs: Boolean(record.ownJobs) };
  // A page of a record that has no rule of its own (/workshop/job-cards/[id]) takes its section's.
  const area = longestMatch(AREAS, url);
  const pair = longestMatch(BOTH, url);
  if (!area && !pair) return null;
  return { any: area?.needs ?? [], all: pair?.needs ?? [], ownJobs: false };
}

/** Whether an address belongs to a part of the platform this edition switches off (a module in lib/modules.ts, or an edition feature). Such pages are "not found" for everyone. */
export function pageOffInEdition(href: string): boolean {
  const path = (href.split(/[?#]/)[0] ?? '').replace(/(.)\/$/, '$1');
  const under = (prefix: string) => path === prefix || path.startsWith(`${prefix}/`);
  const modulePath = path.split('/').filter(Boolean)[0];
  const moduleKey = modulePath === 'inventory' ? 'inventory' : modulePath === 'warranty' ? 'warranty' : modulePath === 'plant' ? 'plant' : modulePath === 'security' ? 'security' : null;
  if (moduleKey && !moduleIsOn(moduleKey)) return true;
  // The Store's parts requests are the Store's pages.
  if (under('/workshop/parts-requests') && !moduleIsOn('inventory')) return true;
  // Asking the Store for parts, or for an outside purchase, needs the Store's request permission, which this edition switches off with it.
  if (/^\/workshop\/(job-cards|vehicle-service)\/[^/]+\/request-(parts|procurement)$/.test(path) && !moduleIsOn('inventory')) return true;
  if (under('/workshop/external-procurement') && !featureOn('externalProcurement')) return true;
  if (under('/data-requests') && !featureOn('dataRequests')) return true;
  if (under('/news') && !featureOn('news')) return true;
  if (under('/roadmap') && !featureOn('roadmap')) return true;
  if (under('/support/speak-up') && !featureOn('speakUp')) return true;
  if (under('/data-exchange/sap') && !featureOn('sap')) return true;
  if ((under('/branches') || under('/headquarters')) && !featureOn('multiBranch')) return true;
  if (under('/support/assist') && !featureOn('assistedSessions')) return true;
  if (path === '/workshop/vehicle-service/book' && !featureOn('separateVehicleService')) return true;
  return false;
}

/**
 * Whether the guards on the way to an address let this person in, from the
 * map above: the most specific section the address sits in (a paired guard
 * needs both permissions). An address in no listed section counts as open.
 * Used to offer a link only to someone it will not refuse.
 */
export function pageOpens(href: string, allowed: (k: PermissionKey) => boolean, principal?: Principal): boolean {
  const path = (href.split(/[?#]/)[0] ?? '').replace(/(.)\/$/, '$1');
  // Do not offer a shortcut into a part of the platform this edition switches off.
  if (pageOffInEdition(href)) return false;
  const record = longestMatch(RECORD_PAGES, path);
  const area = longestMatch(AREAS, path);
  // A record page that is more specific than the section it sits in decides on its own.
  if (record && (!area || segments(record.url) >= segments(area.url))) {
    if (record.platformOnly && !principal?.isSuperAdmin) return false;
    if (!record.needs.some(allowed) && !(record.ownJobs && principal && worksOwnJobs(principal) && allowed('workshop.job_card.view'))) return false;
    return (record.both ?? []).every(allowed);
  }
  if (area && !area.needs.some(allowed)) return false;
  const pair = longestMatch(BOTH, path);
  return !pair || pair.needs.every(allowed);
}

/**
 * Pages that open for Front Desk (the Administrator, the receptionist) only when an organisation setting says so: the quality
 * check queue is the MD's and the Manager's unless "Who does QC" (Organisation, How the workshop runs) is set to Front Desk.
 * The page itself answers "Page not found" otherwise, and the hub card follows (workshop/page.tsx). The table names it.
 */
export const FRONT_DESK_BY_SETTING: readonly string[] = ['/workshop/qc'];
/**
 * Phase 5: pages behind a permission the MD switches on or off for each role (Roles), not part of a role's grants:
 * the permission, and the roles that hold it by default (the organisation's list starts with them).
 */
export const SWITCHED_BY_MD: Record<string, { key: PermissionKey; onByDefault: readonly string[] }> = {
  '/workshop/invoices/new': { key: 'workshop.invoice.direct', onByDefault: ['front-desk-admin'] },
};

/** Everyone signed in may open these (the roadmap only in editions that have one, lib/modules.ts). */
export const EVERYONE = ['/dashboard', '/approvals', '/profile', '/notifications', ...(moduleIsOn('security') ? ['/security/exit-passes'] : []), '/reminders', '/support/help', ...(featureOn('roadmap') ? ['/roadmap'] : [])];

