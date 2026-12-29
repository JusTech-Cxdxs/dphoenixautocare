/**
 * What this edition of the platform switches on — read by the seed, the specs
 * and playwright.config.ts.
 *
 * The D'Phoenix Autocare edition is the vehicle workshop: apps/portal/lib/modules.ts
 * keeps the Store (inventory), Warranty and the assembly plant in code with
 * status DISABLED (off the menu, the dashboard, search, Enyo and the customer
 * portal), and featureOn() switches SAP, the roadmap,
 * news & media, Speak Up and data requests off. The seed creates no store,
 * warranty or plant roles, so the specs (and the e2e seed's people and
 * fixtures) for them only run when the matching flag is set — E2E_INVENTORY=1,
 * E2E_WARRANTY=1 and so on — against an edition that has them.
 */
export const INVENTORY_ENABLED = process.env.E2E_INVENTORY === '1';
export const INVENTORY_OFF = "The Store (inventory, parts, goods receipts, parts requests) is off in the D'Phoenix edition";

export const WARRANTY_ENABLED = process.env.E2E_WARRANTY === '1';
export const WARRANTY_OFF = "Warranty (policies, registrations, claims) is off in the D'Phoenix edition";

export const PLANT_ENABLED = process.env.E2E_PLANT === '1';
export const PLANT_OFF = "The assembly plant (kits, the line, PDI) is off in the D'Phoenix edition";

/** SAP postings and the SAP history import (featureOn('sap')). */
export const SAP_ENABLED = process.env.E2E_SAP === '1';
export const SAP_OFF = "SAP postings and history are off in the D'Phoenix edition";

/**
 * Buying outside the Store. Stage 6 switched featureOn('externalProcurement')
 * on as Purchase Requests: raised on the job card, approved by the MD, cash
 * given and retired (e2e/stage6-purchase-requests.spec.ts). The older steps
 * (a technician's request page, Finance review, the Manager, Finance paying
 * out) are closed in this edition, so their specs only run with
 * E2E_EXTERNAL_PROCUREMENT=1 against an edition that keeps them.
 */
export const EXTERNAL_PROCUREMENT_ENABLED = process.env.E2E_EXTERNAL_PROCUREMENT === '1';
export const EXTERNAL_PROCUREMENT_OFF = "The older outside-purchase steps are replaced by Purchase Requests in the D'Phoenix edition";
/** Purchase Requests (Stage 6): on in this edition. */
export const PURCHASE_REQUESTS_ENABLED = true;

export const NEWS_ENABLED = process.env.E2E_NEWS === '1';
export const NEWS_OFF = "News & media is off in the D'Phoenix edition";

export const DATA_REQUESTS_ENABLED = process.env.E2E_DATA_REQUESTS === '1';
export const DATA_REQUESTS_OFF = "Customers' data requests are off in the D'Phoenix edition";

export const ROADMAP_ENABLED = process.env.E2E_ROADMAP === '1';
export const ROADMAP_OFF = "The roadmap is off in the D'Phoenix edition";

export const SPEAK_UP_ENABLED = process.env.E2E_SPEAK_UP === '1';
export const SPEAK_UP_OFF = "Speak Up is off in the D'Phoenix edition";

/**
 * A separate Vehicle Service flow for new work (featureOn('separateVehicleService')).
 * Off in the D'Phoenix edition: a service is a Job Card with "Service" chosen;
 * old Vehicle Services stay readable by link and search.
 */
export const SEPARATE_VEHICLE_SERVICE = process.env.E2E_SEPARATE_VEHICLE_SERVICE === '1';
export const SEPARATE_VEHICLE_SERVICE_OFF = "New Vehicle Services are off in the D'Phoenix edition (a service is opened as a Job Card with Service chosen)";

/**
 * The demo people and records (lib/demo, docs/DPHOENIX_DEMO.md) live in their
 * own organisation, dphoenix-demo, made only when the platform owner asks
 * (DEMO_STAFF_PASSWORD, `npm run demo:reset`). The demo specs need it loaded
 * first, so they only run with E2E_DEMO=1.
 */
export const DEMO_ENABLED = process.env.E2E_DEMO === '1';
export const DEMO_OFF = 'The demo organisation (dphoenix-demo) is loaded only on request: run npm run demo:reset with DEMO_STAFF_PASSWORD set, start the portal with DEMO_STAFF_PASSWORD set (the demo is switched off without it), and set E2E_DEMO=1';

/** Several branches, headquarters and the branch bar (featureOn('multiBranch')). Off: one workshop. */
export const MULTI_BRANCH = process.env.E2E_MULTI_BRANCH === '1';
export const MULTI_BRANCH_OFF = "Branches and headquarters are off: D'Phoenix Autocare is one workshop";

/** Security: visitors, incidents, deliveries, exit passes, road tests and the Security roles (moduleIsOn('security')). */
export const SECURITY_ENABLED = process.env.E2E_SECURITY === '1';
export const SECURITY_OFF = "Security (visitors, incidents, deliveries, exit passes) is off in the D'Phoenix edition";

/** Assisted sessions: a Branch Assistant working on a colleague's account (featureOn('assistedSessions')). */
export const ASSISTED_SESSIONS = process.env.E2E_ASSISTED_SESSIONS === '1';
export const ASSISTED_SESSIONS_OFF = "Assisted sessions are off in the D'Phoenix edition";

/** The staff portal's addresses that belong to an area switched off above: not found in this edition (their layouts say so), never "Access denied". */
export const OFF_URL_PREFIXES: string[] = [
  ...(INVENTORY_ENABLED ? [] : ['/inventory', '/workshop/parts-requests']),
  ...(WARRANTY_ENABLED ? [] : ['/warranty']),
  ...(PLANT_ENABLED ? [] : ['/plant']),
  ...(SAP_ENABLED ? [] : ['/data-exchange/sap']),
  ...(NEWS_ENABLED ? [] : ['/news']),
  ...(DATA_REQUESTS_ENABLED ? [] : ['/data-requests']),
  ...(ROADMAP_ENABLED ? [] : ['/roadmap']),
  ...(SPEAK_UP_ENABLED ? [] : ['/support/speak-up']),
  ...(SEPARATE_VEHICLE_SERVICE ? [] : ['/workshop/vehicle-service/book']),
  ...(MULTI_BRANCH ? [] : ['/branches', '/headquarters']),
  ...(SECURITY_ENABLED ? [] : ['/security']),
  ...(ASSISTED_SESSIONS ? [] : ['/support/assist']),
];
/** Whether an address is in this edition (not under OFF_URL_PREFIXES). */
export const inEdition = (url: string): boolean => !OFF_URL_PREFIXES.some((p) => url === p || url.startsWith(`${p}/`) || url.startsWith(`${p}?`));

/** Where an imported file is recorded as coming from: "SAP" only while the SAP link is on (lib/modules.ts); otherwise an old system or a spreadsheet. */
export const IMPORT_SOURCE = SAP_ENABLED ? 'SAP' : 'LEGACY';
/** How the origin of an imported record is worded on screen ("SAP" only while the SAP link is on). */
export const IMPORT_SOURCE_WORDS = SAP_ENABLED ? 'SAP' : 'the old system';
