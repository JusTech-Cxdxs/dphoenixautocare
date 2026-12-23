import { INVENTORY_ENABLED, PLANT_ENABLED, WARRANTY_ENABLED } from './edition';

/** The organisation the seed creates (packages/database/prisma/seed.ts) — every fixture hangs off it. */
export const ORGANISATION_SLUG = 'dphoenix-autocare';
/** Its display name, as the workflows set it (E2E_ORG_NAME, else NEXT_PUBLIC_ORGANISATION_NAME). */
export const ORGANISATION_NAME = process.env.E2E_ORG_NAME || process.env.NEXT_PUBLIC_ORGANISATION_NAME || "D'Phoenix Autocare";

/** The test accounts (throwaway test database only). */
export const E2E_PASSWORD = 'E2e-Test-Pass-2026!';
export const MASTER = { email: 'master@e2e.test', password: 'E2e-Master-Pass-2026!' };
/** The demo people's sign-in (lib/demo/people.ts) in CI: the workflow runs `npm run demo:people` with DEMO_STAFF_PASSWORD set to this. */
export const DEMO_E2E_PASSWORD = 'Demo-E2e-Pass-2026!';

/** `branch: 'plant'` puts the person on the assembly-plant branch (only with E2E_PLANT=1); everyone else works at the workshop branch. */
export type Person = { email: string; name: string; role: string; dept?: string; extraRoles?: string[]; branch?: 'plant' };

/** The Store (E2E_INVENTORY=1). */
const STORE_PEOPLE: readonly Person[] = [
  { email: 'store@e2e.test', name: 'Stella Store', role: 'store-manager', dept: 'store' },
  { email: 'storeofficer@e2e.test', name: 'Oscar Storeofficer', role: 'store-officer', dept: 'store' },
];
/** Warranty (E2E_WARRANTY=1). */
const WARRANTY_PEOPLE: readonly Person[] = [
  { email: 'warrantyhod@e2e.test', name: 'Wale Warrantyhod', role: 'warranty-hod' },
  { email: 'warrantyofficer@e2e.test', name: 'Wura Warrantyofficer', role: 'warranty-officer' },
];
/** The assembly plant (E2E_PLANT=1). */
const PLANT_PEOPLE: readonly Person[] = [
  // The assembly plant: PDI inspector, PDI supervisor (approves colleagues' PDIs) and the plant manager.
  { email: 'pdi@e2e.test', name: 'Pius Pdiinspector', role: 'pdi-inspector', branch: 'plant', dept: 'plant-pdi' },
  { email: 'pdisupervisor@e2e.test', name: 'Peace Pdisupervisor', role: 'pdi-supervisor', branch: 'plant', dept: 'plant-pdi' },
  { email: 'plantmanager@e2e.test', name: 'Paul Plantmanager', role: 'plant-manager', branch: 'plant' },
  // Kits arriving at the plant: the kit inspector checks them, the quality supervisor releases them (never one they checked).
  { email: 'kitinspector@e2e.test', name: 'Kemi Kitinspector', role: 'kit-inspector', branch: 'plant', dept: 'plant-kit-receiving' },
  { email: 'qualitysupervisor@e2e.test', name: 'Quincy Qualitysupervisor', role: 'quality-supervisor', branch: 'plant', dept: 'plant-quality' },
  // The line: a production supervisor, an operator, a QC inspector (the gate) and the QA auditor.
  { email: 'production@e2e.test', name: 'Prosper Production', role: 'production-supervisor', branch: 'plant', dept: 'plant-production' },
  { email: 'operator@e2e.test', name: 'Obi Operator', role: 'line-operator', branch: 'plant', dept: 'plant-production' },
  { email: 'qc@e2e.test', name: 'Queen Qcinspector', role: 'qc-inspector', branch: 'plant', dept: 'plant-quality' },
  { email: 'qa@e2e.test', name: 'Qasim Qaauditor', role: 'qa-auditor', branch: 'plant', dept: 'plant-quality' },
];
/** The roles the flags above need, which the D'Phoenix edition's seed does not create (slug → name); the e2e seed upserts them. */
export const EDITION_ROLES: Record<string, string> = {
  'store-manager': 'Store Manager', 'store-officer': 'Store Officer',
  'warranty-hod': 'Warranty HOD', 'warranty-officer': 'Warranty Officer',
  'plant-manager': 'Plant Manager', 'pdi-inspector': 'PDI Inspector', 'pdi-supervisor': 'PDI Supervisor',
  'kit-inspector': 'Kit Inspector', 'quality-supervisor': 'Quality Supervisor', 'production-supervisor': 'Production Supervisor',
  'line-operator': 'Line Operator', 'qc-inspector': 'QC Inspector', 'qa-auditor': 'QA Auditor',
};

/**
 * The two-person workshop (solo-workshop.spec): the Owner / MD and the Front
 * Desk (Admin). Seeded switched off, so the other specs' counts of who is told
 * and who may approve stay as they were; the spec switches them on for its
 * own run and off again after.
 */
export const SOLO_OWNER: Person = { email: 'md@e2e.test', name: 'Musa Md', role: 'owner' };
export const SOLO_DESK: Person = { email: 'desk@e2e.test', name: 'Dupe Desk', role: 'front-desk-admin' };
/**
 * Their own copies for the who-sees-what and job-flow specs, seeded switched
 * off like the two above, so no spec switches off an account another spec is
 * signed in with.
 */
export const MATRIX_MD: Person = { email: 'md-matrix@e2e.test', name: 'Moji Mdmatrix', role: 'owner' };
export const MATRIX_ADMIN: Person = { email: 'admin-matrix@e2e.test', name: 'Ade Adminmatrix', role: 'front-desk-admin' };
export const FLOW_DESK: Person = { email: 'desk-flow@e2e.test', name: 'Funke Flowdesk', role: 'front-desk-admin' };
/** The MD who releases the job-flow spec's vehicle (release is the MD's alone). */
export const FLOW_MD: Person = { email: 'md-flow@e2e.test', name: 'Femi Flowmd', role: 'owner' };
/** The MD who releases the jobcard-lifecycle spec's vehicle; switched on only for that step. */
export const LIFE_MD: Person = { email: 'md-life@e2e.test', name: 'Lami Lifemd', role: 'owner' };
export const NOTICE_DESK: Person = { email: 'desk-notice@e2e.test', name: 'Nike Noticedesk', role: 'front-desk-admin' };
export const BIN_MD: Person = { email: 'md-bin@e2e.test', name: 'Bisi Mdbin', role: 'owner' };
/** Phase 2 (customers-phase2.spec): the MD who may find private customers and sets the vehicle number prefix, and the Administrator who may see them but not search for them. Switched on only for that spec. */
export const P2_MD: Person = { email: 'md-p2@e2e.test', name: 'Mosun Mdphase', role: 'owner' };
export const P2_ADMIN: Person = { email: 'admin-p2@e2e.test', name: 'Amaka Adminphase', role: 'front-desk-admin' };
/** Phase 3 (terms-and-checkin.spec): the MD who writes the Terms and the check-in tick boxes, and the Administrator who may read them only. Switched on only for that spec. */
export const P3_MD: Person = { email: 'md-p3@e2e.test', name: 'Tobi Termsmd', role: 'owner' };
export const P3_ADMIN: Person = { email: 'admin-p3@e2e.test', name: 'Ifeoma Termsadmin', role: 'front-desk-admin' };
/** Phase 4 (speed-and-clicks.spec): the MD and the Administrator who time the daily jobs, and a technician with a job title and staff ID for the pickers (and a second role for the union). Switched on only for that spec. */
export const P4_MD: Person = { email: 'md-p4@e2e.test', name: 'Kunle Speedmd', role: 'owner' };
export const P4_ADMIN: Person = { email: 'admin-p4@e2e.test', name: 'Yemi Speeddesk', role: 'front-desk-admin' };
export const P4_TECH: Person = { email: 'tech-p4@e2e.test', name: 'Obi Speedtech', role: 'technician', dept: 'workshop-passenger' };
/** The Front Desk refused the MD-only screens (stage4-refusals.spec); switched on only for that spec. */
export const REFUSE_DESK: Person = { email: 'desk-refuse@e2e.test', name: 'Rafiu Refusedesk', role: 'front-desk-admin' };

/** The MD and the Administrator of the role-scope specs (technician-day, front-desk-md-keep-everything, refusal-no-crash, wrong-role-replay); switched on only while those run. */
export const SCOPE_MD: Person = { email: 'md-scope@e2e.test', name: 'Soji Scopemd', role: 'owner' };
export const SCOPE_ADMIN: Person = { email: 'admin-scope@e2e.test', name: 'Sade Scopeadmin', role: 'front-desk-admin' };
/** Stage 7 (install and share): the MD and the Front Desk who send set-password links on WhatsApp; switched on only for that spec. */
export const INSTALL_MD: Person = { email: 'md-install@e2e.test', name: 'Ireti Installmd', role: 'owner' };
export const INSTALL_DESK: Person = { email: 'desk-install@e2e.test', name: 'Ini Installdesk', role: 'front-desk-admin' };

/** One account per role (the FIRST person with a role is the one `who(role)` returns). */
export const PEOPLE: readonly Person[] = [
  { email: 'admin@e2e.test', name: 'Hannah Admin', role: 'administrator' },
  { email: 'branchadmin@e2e.test', name: 'Bola Branchadmin', role: 'branch-administrator' },
  { email: 'frontdesk@e2e.test', name: 'Funmi Frontdesk', role: 'receptionist' },
  { email: 'supervisor@e2e.test', name: 'Sam Supervisor', role: 'workshop-supervisor', dept: 'workshop-passenger' },
  { email: 'tech@e2e.test', name: 'Tunde Technician', role: 'technician', dept: 'workshop-passenger' },
  { email: 'manager@e2e.test', name: 'Mary Manager', role: 'workshop-manager' },
  { email: 'finance@e2e.test', name: 'Femi Finance', role: 'finance-officer' },
  { email: 'security@e2e.test', name: 'Sule Security', role: 'security-officer' },
  { email: 'chiefsecurity@e2e.test', name: 'Chika Chiefsecurity', role: 'chief-security-officer' },
  { email: 'depthead@e2e.test', name: 'Dayo Depthead', role: 'department-head', dept: 'workshop-passenger' },
  { email: 'calendar@e2e.test', name: 'Cora Calendar', role: 'calendar-user' },
  { email: 'scheduler@e2e.test', name: 'Sade Scheduler', role: 'scheduling-admin' },
  { email: 'broadcaster@e2e.test', name: 'Bimbo Broadcaster', role: 'broadcaster' },
  // Helps colleagues on their behalf (assisted sessions).
  { email: 'assistant@e2e.test', name: 'Ada Assistant', role: 'branch-assistant' },
  // Leadership, IT and the support department.
  { email: 'executive@e2e.test', name: 'Eze Executive', role: 'executive' },
  { email: 'itadmin@e2e.test', name: 'Ifeoma Itadmin', role: 'it-administrator' },
  { email: 'care@e2e.test', name: 'Chidi Care', role: 'customer-care' },
  // Heads customer care across the organisation; with the Administrator, handles customers' data requests (one records, the other confirms who is asking).
  { email: 'carelead@e2e.test', name: 'Lola Carelead', role: 'customer-care-lead' },
  // Holds BOTH Workshop Supervisor and Workshop Manager — for the
  // segregation-of-duties checks (approves as supervisor, so may not also
  // give the Manager's final approval).
  { email: 'supermanager@e2e.test', name: 'Mike Supermanager', role: 'workshop-supervisor', dept: 'workshop-passenger', extraRoles: ['workshop-manager'] },
  // Only for user-administration tests (given roles / switched off during the run).
  { email: 'switchable@e2e.test', name: 'Sola Switchable', role: 'calendar-user' },
  // The Store, Warranty and the assembly plant are off in the D'Phoenix edition (edition.ts): their people
  // are only seeded — with their roles, which the edition's seed does not create — when the flag is on.
  ...(INVENTORY_ENABLED ? STORE_PEOPLE : []),
  ...(WARRANTY_ENABLED ? WARRANTY_PEOPLE : []),
  ...(PLANT_ENABLED ? PLANT_PEOPLE : []),
];
/** Only for the forgot-password test (its password changes during the run). */
export const RESET: Person = { email: 'reset@e2e.test', name: 'Rita Reset', role: 'calendar-user' };
export const SUPERMANAGER = PEOPLE.find((p) => p.email === 'supermanager@e2e.test')!;
export const SWITCHABLE = PEOPLE.find((p) => p.email === 'switchable@e2e.test')!;
export const OTHER_ORG_ADMIN = { email: 'other-admin@e2e.test', name: 'Olu Otheradmin' };
/** The workshop branch the seed creates (packages/database/prisma/seed.ts) — where everyone above works. */
export const WORKSHOP_BRANCH = 'Victoria Island Workshop';
/** A technician in a SECOND branch of the same organisation — for the branch fences. */
export const OTHER_BRANCH_TECH: Person = { email: 'otherbranch@e2e.test', name: 'Bisi Otherbranch', role: 'technician' };
export const SECOND_BRANCH = 'E2E Lekki Branch';
export const who = (role: string): Person => {
  const p = PEOPLE.find((x) => x.role === role);
  if (!p) throw new Error(`No seeded person for role ${role}`);
  return p;
};

/** Customers. */
export const CUSTOMER = { email: 'customer@e2e.test', name: 'Ada Customer' };
/** Customers who use the customer portal (known passwords). */
export const PORTAL_CUSTOMER = { email: 'portal-customer@e2e.test', name: 'Kemi Portal', password: 'Portal-Pass-2026!', plate: 'E2E-PORTAL-1' };
export const OTHER_PORTAL_CUSTOMER = { email: 'portal-other@e2e.test', name: 'Lanre Otherportal', password: 'Portal-Other-2026!', plate: 'E2E-PORTAL-2' };
/** Changes their own password (forgot password, change password) — nobody else signs in as them. */
export const PASSWORD_CUSTOMER = { email: 'portal-password@e2e.test', name: 'Tobi Passwordchange', password: 'Portal-Pwd-2026!', plate: 'E2E-PORTAL-3' };
/** Has their portal access switched off and on again by the front desk (CRM spec). */
export const SWITCH_CUSTOMER = { email: 'portal-switch@e2e.test', name: 'Funmi Switchoff', password: 'Portal-Switch-2026!', plate: 'E2E-PORTAL-4' };
/** Every customer with a portal password, seeded with a vehicle each. */
export const PORTAL_CUSTOMERS = [PORTAL_CUSTOMER, OTHER_PORTAL_CUSTOMER, PASSWORD_CUSTOMER, SWITCH_CUSTOMER] as const;
/** A fleet company that signs in to the customer portal (for testing each role by hand; no spec changes it). */
export const FLEET_PORTAL_CUSTOMER = { email: 'fleet-portal@e2e.test', name: 'Lagoon Haulage Ltd', password: 'Fleet-Portal-2026!', plate: 'E2E-FLEET-1' };

/** Store data seeded for the workflow specs (each spec uses its own part, so stock numbers never collide) — only with E2E_INVENTORY=1. */
export const SEED_PARTS = {
  /** Job Card lifecycle — carries the seeded part warranty. */
  brakePads: { type: 'E2E Brake Pads', name: 'E2E Brake Pad Set', number: 'E2ES-001', price: 15000, stock: 100 },
  /** Cancellation — reserved, then returned when the Job Card is cancelled. */
  oilFilter: { type: 'E2E Oil Filter', name: 'E2E Oil Filter Unit', number: 'E2ES-002', price: 4000, stock: 40 },
  /** Vehicle Service. */
  sparkPlug: { type: 'E2E Spark Plug', name: 'E2E Spark Plug', number: 'E2ES-003', price: 2500, stock: 60 },
} as const;
export const SEED_CATEGORY = { name: 'E2E Seed Parts', code: 'E2ES' };
export const SEED_WARRANTY = { provider: 'E2E Parts Warranty Co', policyCode: 'E2E-PART-12', policyName: 'E2E 12-month part warranty', vehiclePolicyCode: 'E2E-VEH-24', vehiclePolicyName: 'E2E 24-month vehicle warranty' };

/** The assembly plant branch the e2e seed creates with E2E_PLANT=1 (the D'Phoenix edition has none): SAP plant 1100. */
export const PLANT_BRANCH = 'E2E Assembly Plant';
