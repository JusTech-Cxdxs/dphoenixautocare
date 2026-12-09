/**
 * The protected pages and the permission(s) any of which opens them (each
 * page's guardPage), and the pages everyone signed in may open. Shared by
 * the role matrix (e2e/role-matrix.spec.ts), the demo role tour
 * (lib/demo/tour.ts, tests/demo-tour.test.ts) and its e2e proof — so a
 * tour can never promise a page the catalogue refuses, or the reverse.
 */
import { STORE_COST_PERMISSIONS, scopeFor, type PermissionKey, type Principal } from './catalogue';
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
  { url: '/workshop/custody', needs: ['workshop.job_card.view'] },
  { url: '/workshop/refunds', needs: ['workshop.refund.record'] },
  { url: '/workshop/parts-requests', needs: ['store.view'] },
  { url: '/workshop/external-procurement', needs: ['procurement.epr.review', 'procurement.epr.approve', 'procurement.epr.disburse'] },
  { url: '/workshop/vehicle-service-custody', needs: ['crm.view', 'crm.manage', 'workshop.customer.manage'] },
  { url: '/workshop/staff', needs: ['staff.records.manage'] },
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
];
/** Pages whose guard is a pair (a layout's permission AND the page's own): both are needed. */
export const BOTH: { url: string; needs: PermissionKey[] }[] = [
  { url: '/workshop/service-tracker', needs: ['workshop.job_card.view'] },
  { url: '/workshop/vehicle-service-custody', needs: ['workshop.job_card.view'] },
  { url: '/settings/support', needs: ['admin.settings.manage', 'support.manage'] },
  { url: '/settings/enyo', needs: ['admin.settings.manage', 'enyo.manage'] },
  { url: '/crm/support', needs: ['crm.view', 'support.tickets.manage'] },
];
/**
 * Whether the guards on the way to an address let this person in, from the
 * map above: the most specific section the address sits in (a paired guard
 * needs both permissions). An address in no listed section counts as open.
 * Used to offer a link only to someone it will not refuse.
 */
export function pageOpens(href: string, allowed: (k: PermissionKey) => boolean, principal?: Principal): boolean {
  const path = (href.split(/[?#]/)[0] ?? '').replace(/(.)\/$/, '$1');
  // Do not offer a shortcut into an edition module that is switched off.
  const modulePath = path.split('/').filter(Boolean)[0];
  const moduleKey = modulePath === 'inventory' ? 'inventory' : modulePath === 'warranty' ? 'warranty' : modulePath === 'plant' ? 'plant' : modulePath === 'security' ? 'security' : null;
  if (moduleKey && !moduleIsOn(moduleKey)) return false;
  // Edition features are not platform modules, but their shortcuts must be hidden too.
  if ((path === '/workshop/external-procurement' || path.startsWith('/workshop/external-procurement/')) && !featureOn('externalProcurement')) return false;
  if ((path === '/data-requests' || path.startsWith('/data-requests/')) && !featureOn('dataRequests')) return false;
  if ((path === '/news' || path.startsWith('/news/')) && !featureOn('news')) return false;
  if ((path === '/roadmap' || path.startsWith('/roadmap/')) && !featureOn('roadmap')) return false;
  if ((path === '/support/speak-up' || path.startsWith('/support/speak-up/')) && !featureOn('speakUp')) return false;
  if ((path === '/data-exchange/sap' || path.startsWith('/data-exchange/sap/')) && !featureOn('sap')) return false;
  // Technicians have assigned-job access only; the vehicle history page intentionally refuses that scope.
  if (principal && (path === '/workshop/vehicles' || path.startsWith('/workshop/vehicles/')) && scopeFor(principal, 'workshop.job_card.view') === 'ASSIGNED') return false;
  const within = (url: string) => path === url || path.startsWith(`${url}/`);
  const longest = <T extends { url: string }>(list: T[]) => list.filter((x) => within(x.url)).sort((a, b) => b.url.length - a.url.length)[0];
  const area = longest(AREAS);
  if (area && !area.needs.some(allowed)) return false;
  const pair = longest(BOTH);
  return !pair || pair.needs.every(allowed);
}

/** Everyone signed in may open these (the roadmap only in editions that have one, lib/modules.ts). */
export const EVERYONE = ['/dashboard', '/approvals', '/profile', '/notifications', ...(moduleIsOn('security') ? ['/security/exit-passes'] : []), '/reminders', '/support/help', ...(featureOn('roadmap') ? ['/roadmap'] : [])];

