/**
 * EJO 100 Authorization Catalogue.
 *
 * The one definition of what can be done in EJO 100, and the default grants
 * per role. Model: User → Role → Permission → Scope → Record → State → Action.
 *
 *  • Permissions are defined here, in reviewed code: a permission needs code
 *    that enforces it. Organisations can add grants in the database
 *    (RolePermission), but only for permissions defined here.
 *  • Scope says which records: ALL · BRANCH · DEPARTMENT · ASSIGNED · OWN.
 *  • `decide()` is a pure function used everywhere (pages, actions, search,
 *    exports, notifications, realtime, analytics), tested with allowed and
 *    denied cases.
 *  • State rules (who may move a record to its next stage) stay in each
 *    workflow action, which checks the current status atomically.
 */
export type Scope = 'ALL' | 'BRANCH' | 'DEPARTMENT' | 'ASSIGNED' | 'OWN';
const RANK: Record<Scope, number> = { OWN: 1, ASSIGNED: 2, DEPARTMENT: 3, BRANCH: 4, ALL: 5 };

export const PERMISSIONS = {
  // Administration
  'admin.organisation.manage': { module: 'Administration', label: 'Manage the organisation profile' },
  // Phase 3: Organisation → Documents. The MD edits; the Administrator reads.
  'documents.settings.view': { module: 'Administration', label: 'Read the document settings (Organisation → Documents): the Terms and Conditions, notes, tagline and closing message printed on documents, the check-in tick boxes, and their history' },
  'documents.settings.manage': { module: 'Administration', label: 'Edit the document settings (Organisation → Documents): the Terms and Conditions, notes, tagline, closing message and the check-in tick boxes; each save is a new numbered version (the MD)' },
  'admin.structure.manage': { module: 'Administration', label: 'Manage business units, locations, branches, departments and teams' },
  'admin.users.manage': { module: 'Administration', label: 'Manage people and give them roles' },
  'staff.records.manage': { module: 'Administration', label: 'Add staff records (name, phones, address, department, job title) and send a record its invitation: no roles, no switching off, no deleting' },
  'admin.roles.manage': { module: 'Administration', label: 'Manage roles and permissions' },
  'admin.settings.manage': { module: 'Administration', label: 'Manage settings, branding and modules' },
  'audit.view': { module: 'Administration', label: 'View the full audit trail' },
  'admin.recycle_bin.manage': { module: 'Administration', label: 'Open the Recycle bin, restore records deleted by mistake, and delete such records' },
  'enyo.manage': { module: 'Administration', label: 'Manage Enyo (AI): switch features on or off, see what it is learning and how accurate it is' },
  'dataexchange.import.run': { module: 'Data Exchange', label: 'Bring records in from Excel or CSV files (Zoho, an old system, spreadsheets): upload a file, match its columns and check it (loading it needs a second person’s approval)' },
  'dataexchange.import.approve': { module: 'Data Exchange', label: 'Approve an import someone else prepared, load it, send it back, and undo a finished import' },
  'dataexchange.export.run': { module: 'Data Exchange', label: 'Export the lists they can open to Excel or CSV (what they see, with their filters; every export is recorded)' },
  'dataexchange.export.sensitive': { module: 'Data Exchange', label: 'Export files with customers’ contact details or payments' },
  'privacy.requests.manage': { module: 'Administration', label: 'Handle customers’ data requests (NDPA 2023): record a request, confirm who is asking (never the person who recorded it), give them a copy of their data, and close it with what was done' },
  // The platform account only (PLATFORM_ONLY_KEYS): never held by an organisation's own roles, never grantable on the Roles page.
  'platform.owner.appoint': { module: 'Administration', label: 'Appoint the Owner / MD of an organisation that has none, and give them a one-time set-password link (the platform account only)' },
  'integrity.review': { module: 'Administration', label: 'Review integrity alerts (unusual money, parts, warranty, gate and sign-in activity) and Speak up reports — never alerts about themselves' },
  // Analytics
  'analytics.business.view': { module: 'Analytics', label: 'View Business Analytics (sales, cost, profit, cash)' },
  'money.totals.view': { module: 'Analytics', label: 'See money totals on the dashboard, customer and fleet pages (spend and amounts owed)' },
  'analytics.inventory.view': { module: 'Analytics', label: 'View Inventory Analytics' },
  'analytics.warranty.view': { module: 'Analytics', label: 'View Warranty Analytics' },
  // Workshop
  'workshop.view': { module: 'Workshop', label: 'Open the Workshop' },
  // Assembly plant
  'plant.view': { module: 'Assembly plant', label: 'Open the Assembly plant: vehicles in the plant and their inspections' },
  'plant.vehicle.register': { module: 'Assembly plant', label: 'Register a vehicle in the plant (VIN, model, engine number, SAP numbers)' },
  'plant.pdi.perform': { module: 'Assembly plant', label: 'Carry out pre-delivery inspections (PDI)' },
  'plant.pdi.approve': { module: 'Assembly plant', label: 'Approve or reject a PDI result — never one they inspected (the SAP usage decision)' },
  'plant.kit.receive': { module: 'Assembly plant', label: 'Record arriving shipments and kits, check them against the packing list, and raise shortages and damage' },
  'plant.kit.release': { module: 'Assembly plant', label: 'Release a kit to the line, hold it or reject it — never one they checked (the SAP usage decision)' },
  'plant.line.operate': { module: 'Assembly plant', label: 'Work the line: record each station’s checks and times, raise defects and record their rework' },
  'plant.quality.gate': { module: 'Assembly plant', label: 'Pass a vehicle through the final quality gate and verify reworked defects — never a check they recorded' },
  'plant.qa.audit': { module: 'Assembly plant', label: 'Audit finished vehicles (the daily QA sample) and score them' },
  'plant.route.manage': { module: 'Assembly plant', label: 'Edit the line’s routes: stations, checks and standard times (a new version each time)' },
  'vehicles.label.print': { module: 'Workshop', label: 'Print a vehicle’s label (QR code and VIN barcode), traveller sheet and PDI certificate' },
  'workshop.job_card.view': { module: 'Workshop', label: 'View Job Cards and Vehicle Services' },
  'workshop.customer.contact': { module: 'Workshop', label: 'See customers’ phone numbers, emails and addresses on jobs, documents and messages' },
  'workshop.job_card.money': { module: 'Workshop', label: 'See prices, totals, payments and balances on Job Cards, estimates, invoices and receipts' },
  'workshop.job_card.create': { module: 'Workshop', label: 'Open Job Cards and Vehicle Services (front desk)' },
  'workshop.customer.manage': { module: 'Workshop', label: 'Register customers and vehicles (front desk)' },
  'workshop.job.run_alone': { module: 'Workshop', label: 'Run a job alone: do any step of a Job Card that normally waits for a supervisor, a technician or a manager, or skip it with a short reason (recorded in the job’s history)' },
  // Stage 5 (the owner's decision): one tap past the customer's answer. The MD always; the Front Desk by default; the MD switches it for each role (Roles). Never a technician.
  'workshop.job.continue_without_approval': { module: 'Workshop', label: 'Continue a job without waiting for the customer: "Customer agreed by phone or in person" or "MD’s instruction" (the MD; the Front Desk unless switched off; another role only if switched on here)' },
  'workshop.invoice.direct': { module: 'Workshop', label: 'Issue a direct invoice: a customer, a vehicle and the items, with no job card steps (the MD; the Front Desk unless switched off; another role only if switched on by the MD; never a technician)' },
  // Stage 5 (the owner's decision of 28 December): preparing and issuing invoices, on top of handling the job's money. The MD always;
  // Accounts, the Manager and the Front Desk by default; the MD switches it for each role (Roles). Never a technician.
  'workshop.invoice.prepare_issue': { module: 'Finance', label: 'Prepare and issue invoices (the MD; Accounts, the Manager and the Front Desk unless switched off; another role that records payments only if switched on here)' },
  'workshop.job.supervise': { module: 'Workshop', label: 'Accept or turn down supervising a job — as its assigned supervisor' },
  'workshop.estimate.approve': { module: 'Workshop', label: 'Approve estimates — as the assigned supervisor of the job' },
  'workshop.estimate.final_approve': { module: 'Workshop', label: 'Give final approval to estimates (Manager)' },
  'workshop.close.approve': { module: 'Workshop', label: 'Approve closing and cancelling jobs (Manager)' },
  'workshop.qc.perform': { module: 'Workshop', label: 'Do the quality check (QC) before release: who does it is a setting (Organisation, How the workshop runs)' },
  'workshop.vehicle.release': { module: 'Workshop', label: 'Release the vehicle to the customer (the MD; another role only if switched on here)' },
  'workshop.estimate.revision_approve': { module: 'Workshop', label: 'Approve a revised estimate (extra work found) before it goes to the customer (the MD; another role only if switched on here)' },
  'workshop.customer.notify': { module: 'Workshop', label: 'Notify customers of approved estimates and send reminders (front desk)' },
  'workshop.technician.assign': { module: 'Workshop', label: 'Assign technicians — on jobs they supervise' },
  'workshop.inspection.perform': { module: 'Workshop', label: 'Carry out vehicle inspections — on jobs assigned to them' },
  'workshop.estimate.edit': { module: 'Workshop', label: 'Prepare and submit estimates — on jobs assigned to them' },
  'workshop.job.work': { module: 'Workshop', label: 'Accept and carry out work — on jobs assigned to them' },
  'workshop.close.request': { module: 'Workshop', label: 'Request closing or cancellation — of jobs they opened (front desk) or supervise' },
  'store.prs.approve_hod': { module: 'Workshop', label: 'Parts requests — first approval, before the Store (Manager)' },
  'workshop.payment.record': { module: 'Finance', label: 'Record payments' },
  'finance.credit_note.approve': { module: 'Finance', label: 'Approve a credit note that corrects an issued invoice (the MD; another role only if switched on here)' },
  'finance.receivables.view': { module: 'Finance', label: 'See what customers owe and what is overdue, and send payment reminders (the MD; another role only if switched on here)' },
  'workshop.rework.decide': { module: 'Workshop', label: 'Decide whether a rework (comeback) is free or charged (the MD; another role only if switched on here)' },
  // Stage 5 (the owner's decision): a company's credit terms are the MD's alone (OWNER_ONLY_KEYS: no other role, no grant).
  'finance.release_rule.set': { module: 'Finance', label: 'Change the share an individual customer pays before the vehicle is released (the MD alone; never given to another role)' },
  // Who may continue a job without the customer, issue a direct invoice, and prepare and issue invoices is the MD's to
  // switch for each role (OWNER_ONLY_KEYS: no other role, no grant).
  'admin.approval_switches.set': { module: 'Administration', label: 'Switch on or off, for each role, continuing a job without the customer, issuing a direct invoice, and preparing and issuing invoices (the MD alone; never given to another role)' },
  'finance.credit_terms.set': { module: 'Finance', label: 'Set, change or remove a company’s payment days and credit limit, and let a release go over the credit limit (the MD alone; never given to another role)' },
  // Customers (CRM)
  'crm.view': { module: 'Customers', label: 'See customers, their 360 pages, spend and history' },
  'crm.manage': { module: 'Customers', label: 'Edit customers, their contacts, addresses, notes, tags and portal access' },
  'customer.private.view': { module: 'Customers', label: 'See private (VIP) customers and their vehicles by name, phone, address and plate, tick or untick “Private customer”, and print their documents with the real name (the MD and the Administrator)' },
  'customer.private.find': { module: 'Customers', label: 'Find private (VIP) customers in search, exports, analytics lists, bulk documents and the mail picker, and switch their service reminders on (the MD only)' },
  'support.tickets.manage': { module: 'Customers', label: 'Work the Support centre: answer support requests (email, chat hand-overs, calls) and see its numbers for their branch' },
  'support.manage': { module: 'Customers', label: 'Set up the Support centre: teams and their email addresses, who works them, opening hours, targets and how Enyo answers' },
  'workshop.refund.record': { module: 'Finance', label: 'Record refunds' },
  // Store & procurement
  'store.view': { module: 'Store', label: 'Open the Store — parts, stock, parts requests and outside purchases' },
  'store.parts.manage': { module: 'Store', label: 'Manage parts, prices, stock levels and pricing alerts' },
  'store.matching': { module: 'Store', label: 'Match estimate parts to items in stock' },
  'sourcing.request': { module: 'Store', label: 'Raise parts requests and outside purchases — on jobs assigned to them' },
  'store.grn.record': { module: 'Store', label: 'Record goods receipts' },
  'store.prs.release': { module: 'Store', label: 'Parts requests — approve, reserve and release (Store)' },
  // Stage 6: Purchase Requests (cash for a part bought outside or an outside job), raised from an approved estimate line.
  'procurement.epr.request': { module: 'Procurement', label: 'Raise a Purchase Request (cash for a part bought outside or an outside job) from an approved estimate line (front desk)' },
  'procurement.epr.review': { module: 'Procurement', label: 'Purchase Requests: review before the MD approves (Finance; only when "Finance reviews Purchase Requests" is switched on)' },
  'procurement.epr.approve': { module: 'Procurement', label: 'Approve a Purchase Request (the MD; another role only if switched on here)' },
  'procurement.epr.override': { module: 'Procurement', label: 'Raise a Purchase Request before the customer’s go-ahead: a warning, recorded on the MD’s page of skipped steps (the MD and the Front Desk; the MD still approves the cash)' },
  'procurement.epr.excess_approve': { module: 'Procurement', label: 'Approve a purchase that cost more than the cash given (the MD; another role only if switched on here)' },
  'procurement.epr.disburse': { module: 'Procurement', label: 'Purchase Requests: give the cash, print the Purchase Slip and record what was spent and the change (front desk)' },
  'workshop.cost.view': { module: 'Workshop', label: 'See and enter cost prices on estimate lines, and the locked selling price on a Purchase Request (staff only; never shown to customers). Profit and margin are the MD’s (see the purchase reconciliation and profit)' },
  'finance.profit.view': { module: 'Finance', label: 'See the expected and actual profit on a Purchase Request, the purchase reconciliation and profit on a job, the profit reports, the daily cash summary and cash outstanding per person (the MD; another role only if switched on here)' },
  // Warranty
  'warranty.view': { module: 'Warranty', label: 'View warranties and claims' },
  'warranty.manage': { module: 'Warranty', label: 'Register warranties and prepare claims' },
  'warranty.claim.approve': { module: 'Warranty', label: 'Approve warranty claims, decide who pays for estimate lines, and manage providers and policies' },
  // Security
  'security.exit_pass.request': { module: 'Security', label: 'Request an exit pass for themselves (every employee)' },
  'security.view': { module: 'Security', label: 'Open the Security desk — visitors, vehicles, passes and the gate log' },
  'security.gate.operate': { module: 'Security', label: 'Operate the gate — visitors, vehicles and passes in and out' },
  'security.reception.operate': { module: 'Security', label: 'Receive visitors at reception' },
  'security.pass.approve': { module: 'Security', label: 'Approve exit passes, road tests and contractor passes (heads of department and the branch manager)' },
  'security.incident.manage': { module: 'Security', label: 'Assign, close and reopen incidents' },
  // Scheduling & notifications
  'schedule.view': { module: 'Scheduling', label: 'Keep a calendar and book appointments (own calendar, or as an aide)' },
  'schedule.manage': { module: 'Scheduling', label: 'Manage meeting rooms and aides, and book on any calendar' },
  'notifications.broadcast.send': { module: 'Notifications', label: 'Send broadcasts' },
  'website.news.manage': { module: 'Website', label: 'Write and publish news & media on the public website' },
  // Support
  'support.assist': { module: 'Support', label: 'Help colleagues with their tasks (assisted session)' },
} as const;
export type PermissionKey = keyof typeof PERMISSIONS;

/**
 * The platform account's own steps: appointing an organisation's first Owner /
 * MD. Held by the platform account alone — no role's defaults, no grant on the
 * Roles page and no extra access ever gives them to anyone in an organisation
 * (scopeFor refuses them to everyone but the platform account).
 */
export const PLATFORM_ONLY_KEYS: readonly PermissionKey[] = ['platform.owner.appoint'];
/**
 * The MD's alone (role `owner`): never held through any other role, an added role permission or an access grant,
 * and never grantable on the Roles page. Stage 5: a company's credit terms, and the share an individual pays before
 * release, decide who drives away owing money.
 */
export const OWNER_ONLY_KEYS: readonly PermissionKey[] = ['finance.credit_terms.set', 'finance.release_rule.set', 'admin.approval_switches.set'];
export function isOwnerOnlyKey(key: string): boolean {
  return (OWNER_ONLY_KEYS as readonly string[]).includes(key);
}
export function isPlatformOnlyKey(key: string): boolean {
  return (PLATFORM_ONLY_KEYS as readonly string[]).includes(key);
}

/**
 * Everyone signed in: only requesting their own exit pass. Everything else
 * comes from the roles a person holds (the widest grant wins). Approvals the
 * workflow routes to a person (e.g. the requester's reporting manager on an
 * exit pass) are decided by that workflow, not by this list.
 */
const BASELINE: Partial<Record<PermissionKey, Scope>> = {
  'security.exit_pass.request': 'OWN',
};

const B = 'BRANCH' as const;
const A = 'ALL' as const;
/** Assignment-based: only on the job where they are the assigned supervisor / technician (or, for front desk, the job they opened). */
const MINE = 'ASSIGNED' as const;
/** Read-only view of a module, in their branch. */
const VIEW_WORKSHOP = { 'workshop.view': B, 'workshop.job_card.view': B } as const;
/**
 * The workshop as every role but the technician sees it: the jobs, and on them the
 * customer's contact details and the money. The technician's own grants (below) hold
 * neither: a technician never sees a phone number, an email, a price total or a payment.
 */
const WORKSHOP_WITH_CONTACT_AND_MONEY = { ...VIEW_WORKSHOP, 'workshop.customer.contact': B, 'workshop.job_card.money': B } as const;

/**
 * Default grants per role — modelled on how a dealership workshop actually
 * runs (segregation of duties, as in SAP): each department does its own
 * work and sees what that work needs, nothing else. Organisations can ADD
 * grants on the Roles page; these defaults are reviewed code.
 */
export const ROLE_GRANTS: Record<string, Partial<Record<PermissionKey, Scope>>> = {
  // ── Administration ───────────────────────────────────────────────
  // Headquarters: runs the organisation's set-up across every branch and
  // oversees everything (read-only) — but does not do the departments'
  // transactions (no opening jobs, approving money or recording payments).
  administrator: {
    'admin.organisation.manage': A, 'admin.structure.manage': A, 'admin.users.manage': A, 'admin.roles.manage': A, 'admin.settings.manage': A, 'website.news.manage': A,
    'audit.view': A, 'analytics.business.view': A, 'analytics.inventory.view': A, 'analytics.warranty.view': A, 'notifications.broadcast.send': A,
    'workshop.view': A, 'workshop.job_card.view': A, 'workshop.customer.contact': A, 'workshop.job_card.money': A, 'store.view': A, 'warranty.view': A, 'security.view': A, 'schedule.view': 'OWN', 'vehicles.label.print': A,
    'plant.view': A, 'plant.vehicle.register': A,
    'crm.view': A, 'crm.manage': A, 'admin.recycle_bin.manage': A, 'enyo.manage': A, 'support.tickets.manage': A, 'support.manage': A, 'integrity.review': A, 'privacy.requests.manage': A,
    // Bringing existing records in (SAP, old spreadsheets): prepares and approves — never both on the same import.
    'dataexchange.import.run': A, 'dataexchange.import.approve': A,
    'dataexchange.export.run': A, 'dataexchange.export.sensitive': A,
  },
  // One branch: its people and their roles, and oversight of that branch.
  'branch-administrator': {
    'admin.users.manage': B, ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.view': B, 'warranty.view': B, 'security.view': B, 'vehicles.label.print': B, 'plant.view': B,
    'analytics.business.view': B, 'analytics.inventory.view': B, 'analytics.warranty.view': B, 'schedule.view': 'OWN',
    'crm.view': B, 'crm.manage': B, 'admin.recycle_bin.manage': B, 'support.tickets.manage': B,
    'dataexchange.import.run': B, 'dataexchange.export.run': B,
  },
  // ── Workshop ─────────────────────────────────────────────────────
  // Front desk: the customer relationship — customers, vehicles, opening
  // Job Cards and Vehicle Services, telling customers, receiving visitors.
  receptionist: {
    ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'workshop.job_card.create': B, 'workshop.customer.manage': B, 'workshop.customer.notify': B, 'workshop.close.request': MINE, 'vehicles.label.print': B,
    'crm.view': B, 'crm.manage': B, 'support.tickets.manage': B,
    'security.view': B, 'security.reception.operate': B, 'schedule.view': 'OWN',
  },
  // Accepts the job, assigns the technician, prepares and APPROVES the estimate.
  'workshop-supervisor': {
    // Only the jobs they supervise (the list, the search, the counts, the pages), and no customer or vehicle lists.
    ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'workshop.job_card.view': MINE, 'store.view': B, 'vehicles.label.print': B,
    'workshop.job.supervise': MINE, 'workshop.technician.assign': MINE, 'workshop.estimate.edit': MINE, 'workshop.estimate.approve': MINE,
    'workshop.inspection.perform': MINE, 'workshop.job.work': MINE, 'workshop.close.request': MINE, 'sourcing.request': MINE,
  },
  // Accepts or turns down the job, inspects, works, writes the estimate — cannot approve it.
  // Sees and opens only the jobs assigned to them (D'Phoenix): never the rest of the workshop's jobs.
  technician: {
    ...VIEW_WORKSHOP, 'workshop.job_card.view': MINE, 'store.view': B,
    'workshop.job.work': MINE, 'workshop.estimate.edit': MINE, 'workshop.inspection.perform': MINE, 'sourcing.request': MINE,
  },
  // Approves and closes — never opens jobs.
  // Approves for the branch (passes, road tests, contractors included) but does
  // not run the gate: no Security desk registers.
  'workshop-manager': {
    ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.view': B, 'warranty.view': B, 'vehicles.label.print': B,
    'workshop.estimate.final_approve': B, 'workshop.close.approve': B, 'store.prs.approve_hod': B,
    // The Manager does the quality check where the role is used. Releasing the vehicle, approving a
    // revised estimate, a credit note or a Purchase Request, the owed-and-overdue list and the rework
    // decision stay the MD's (D'Phoenix): an organisation can add them to this role on the Roles page.
    'workshop.qc.perform': B,
    'warranty.manage': B, 'warranty.claim.approve': B, 'security.pass.approve': B,
    'analytics.business.view': B, 'analytics.inventory.view': B, 'analytics.warranty.view': B, 'schedule.view': 'OWN',
    'crm.view': B, 'crm.manage': B, 'support.tickets.manage': B,
    // The branch's customer records are the Manager's to approve when they come in from SAP or a spreadsheet.
    'dataexchange.import.approve': B,
    'dataexchange.export.run': B, 'dataexchange.export.sensitive': B,
  },
  // ── Finance ──────────────────────────────────────────────────────
  // Money only: payments, refunds, outside-purchase review and cash. Business
  // Analytics (revenue, profit, spend, cash) is the MD's, or whoever the MD
  // grants it to (ACCESS_GRANTS.analytics): not part of Accounts' own work.
  'finance-officer': {
    ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.view': B,
    'workshop.payment.record': B, 'workshop.refund.record': B, 'procurement.epr.review': B, 'procurement.epr.disburse': B,
    'analytics.inventory.view': B,
    'dataexchange.export.run': B, 'dataexchange.export.sensitive': B,
  },
  // ── Store ────────────────────────────────────────────────────────
  'store-manager': {
    'store.view': B, ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.matching': B, 'store.parts.manage': B, 'store.grn.record': B, 'store.prs.release': B,
    'analytics.inventory.view': B, 'security.pass.approve': 'DEPARTMENT',
    // The branch's parts, opening stock and suppliers coming in from SAP are the Store Manager's to approve.
    'dataexchange.import.approve': B,
    'dataexchange.export.run': B,
  },
  'store-officer': { 'store.view': B, ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.matching': B, 'store.parts.manage': B, 'store.grn.record': B, 'store.prs.release': B, 'analytics.inventory.view': B },
  // ── Warranty ─────────────────────────────────────────────────────
  // Warranty sets part warranties and follows parts back to their receipts — read-only Store.
  // The Warranty HOD approves the warranties and open claims brought in from SAP at the cut-over (P6): the only imports
  // whose department right (warranty.claim.approve) the HOD holds, so no other import can be approved with it.
  'warranty-hod': { 'warranty.view': B, ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.view': B, 'warranty.manage': B, 'warranty.claim.approve': B, 'analytics.warranty.view': B, 'security.pass.approve': 'DEPARTMENT', 'dataexchange.export.run': B, 'dataexchange.import.approve': B, 'vehicles.label.print': B, 'plant.view': B },
  'warranty-officer': { 'warranty.view': B, ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'store.view': B, 'warranty.manage': B, 'analytics.warranty.view': B, 'vehicles.label.print': B },
  // ── Assembly plant ───────────────────────────────────────────────
  // Runs the plant: every vehicle in it, registers vehicles, approves PDI results (never their own).
  'plant-manager': {
    'plant.view': B, 'plant.vehicle.register': B, 'plant.pdi.perform': B, 'plant.pdi.approve': B, 'vehicles.label.print': B,
    'plant.kit.receive': B, 'plant.kit.release': B, 'plant.line.operate': B, 'plant.quality.gate': B, 'plant.qa.audit': B, 'plant.route.manage': B,
    'warranty.view': B, 'security.pass.approve': 'DEPARTMENT', 'dataexchange.export.run': B, 'schedule.view': 'OWN',
    // Approves the plant's records brought in at the cut-over (P8): shipments, vehicles, kits and kit issues.
    'dataexchange.import.approve': B,
  },
  // Leads the PDI bay: inspects, and approves colleagues' inspections (never their own).
  'pdi-supervisor': { 'plant.view': B, 'plant.vehicle.register': B, 'plant.pdi.perform': B, 'plant.pdi.approve': B, 'vehicles.label.print': B, 'schedule.view': 'OWN' },
  // Inspects vehicles before delivery: the checklist, fault codes, readings and rework.
  'pdi-inspector': { 'plant.view': B, 'plant.vehicle.register': B, 'plant.pdi.perform': B, 'vehicles.label.print': B, 'schedule.view': 'OWN' },
  // Leads quality at the plant: releases, holds or rejects arriving kits (never one they checked).
  'quality-supervisor': { 'plant.view': B, 'plant.kit.receive': B, 'plant.kit.release': B, 'plant.line.operate': B, 'plant.quality.gate': B, 'plant.qa.audit': B, 'plant.route.manage': B, 'vehicles.label.print': B, 'dataexchange.export.run': B, 'schedule.view': 'OWN' },
  // Runs the line: every station, its times and defects; assigns rework. Does not pass the gate (quality does).
  'production-supervisor': { 'plant.view': B, 'plant.line.operate': B, 'plant.route.manage': B, 'vehicles.label.print': B, 'dataexchange.export.run': B, 'schedule.view': 'OWN' },
  // Builds at a station: records its checks and times, raises defects, records rework.
  'line-operator': { 'plant.view': B, 'plant.line.operate': B, 'schedule.view': 'OWN' },
  // Quality on the line: end-of-line tests, the final gate and defect verification (never a check they recorded).
  'qc-inspector': { 'plant.view': B, 'plant.line.operate': B, 'plant.quality.gate': B, 'vehicles.label.print': B, 'schedule.view': 'OWN' },
  // The daily audit of finished vehicles: a sample re-inspected and scored.
  'qa-auditor': { 'plant.view': B, 'plant.qa.audit': B, 'schedule.view': 'OWN' },
  // Receives kits: records the shipment, opens each kit, checks it against the packing list, raises shortages and damage.
  'kit-inspector': { 'plant.view': B, 'plant.kit.receive': B, 'schedule.view': 'OWN' },
  // ── People & security ────────────────────────────────────────────
  'department-head': { 'security.pass.approve': 'DEPARTMENT', 'schedule.view': 'OWN' },
  'chief-security-officer': { 'security.view': B, 'security.gate.operate': B, 'security.reception.operate': B, 'security.incident.manage': B, 'security.pass.approve': 'DEPARTMENT', 'dataexchange.export.run': B },
  'security-officer': { 'security.view': B, 'security.gate.operate': B, 'security.reception.operate': B },
  // ── Scheduling & communication ───────────────────────────────────
  'calendar-user': { 'schedule.view': 'OWN' },
  'scheduling-admin': { 'schedule.view': A, 'schedule.manage': A },
  broadcaster: { 'notifications.broadcast.send': A, 'website.news.manage': A },
  // ── Support ──────────────────────────────────────────────────────
  // Sits with a colleague who is not at ease with computers and works on
  // their behalf, with their password as consent. Nothing else: while
  // assisting, what can be done is exactly what the colleague can do.
  'branch-assistant': { 'support.assist': B },
  // Customer care — the support department. Works the Support centre (customer
  // and colleague requests, complaints, chat hand-overs) for their branch and
  // looks up what an answer needs (customers, jobs, warranties) — read-only
  // outside the Support centre, and never its set-up.
  'customer-care': { 'support.tickets.manage': B, 'crm.view': B, ...WORKSHOP_WITH_CONTACT_AND_MONEY, 'warranty.view': B, 'schedule.view': 'OWN' },
  // Heads customer care for the whole organisation: every branch's requests,
  // and keeping customer records right. Still not the Support centre's set-up.
  'customer-care-lead': {
    'support.tickets.manage': A, 'crm.view': A, 'crm.manage': A, 'workshop.view': A, 'workshop.job_card.view': A, 'workshop.customer.contact': A, 'workshop.job_card.money': A, 'warranty.view': A,
    'analytics.warranty.view': A, 'schedule.view': 'OWN', 'security.pass.approve': 'DEPARTMENT',
    // Keeping customer records right includes approving customer imports.
    'dataexchange.import.approve': A,
    'dataexchange.export.run': A, 'dataexchange.export.sensitive': A,
    // Customers' data requests (NDPA 2023): with the Administrator, so one records and the other confirms who is asking.
    'privacy.requests.manage': A,
  },
  // ── Leadership & IT ──────────────────────────────────────────────
  // A director or general manager: sees how the whole business is doing —
  // every module and all analytics, read-only, with the daily brief — and
  // approves nothing (decisions stay with the managers who own them).
  executive: {
    'analytics.business.view': A, 'analytics.inventory.view': A, 'analytics.warranty.view': A,
    'workshop.view': A, 'workshop.job_card.view': A, 'workshop.customer.contact': A, 'workshop.job_card.money': A, 'store.view': A, 'warranty.view': A, 'security.view': A, 'crm.view': A, 'plant.view': A,
    'schedule.view': 'OWN', 'security.pass.approve': 'DEPARTMENT', 'website.news.manage': A,
    // Leadership speaks to the organisation: notices to staff (and customers).
    'notifications.broadcast.send': A,
    'dataexchange.export.run': A,
  },
  // Group IT: people and their roles, settings and system health, the audit
  // trail and error log, and Enyo (AI), across the organisation — but none of
  // the business transactions or money (so not the Recycle bin, whose deleted
  // records carry amounts).
  'it-administrator': {
    'admin.users.manage': A, 'admin.roles.manage': A, 'admin.settings.manage': A, 'admin.structure.manage': A, 'audit.view': A,
    'enyo.manage': A, 'schedule.view': 'OWN', 'website.news.manage': A,
    // Migrations from SAP and old systems: IT prepares the file; the business approves what goes in.
    'dataexchange.import.run': A,
    // Exports of what they can open (users, roles, the audit trail) — never customers' contact details or payments.
    'dataexchange.export.run': A,
    // System notices: planned downtime, a security warning, a password reminder.
    'notifications.broadcast.send': A,
  },
};

/** Stage 5: the one-tap way past the customer's answer (see continuesWithoutApproval below). */
export const CONTINUE_WITHOUT_APPROVAL = 'workshop.job.continue_without_approval' as const;
/** Phase 5: the direct invoice (a customer, a vehicle and lines, issued at once), switched per role like the above. */
export const DIRECT_INVOICE = 'workshop.invoice.direct' as const;
/** Stage 5: preparing and issuing invoices, switched for each role by the MD (see issuesInvoices below). */
export const INVOICE_ISSUE = 'workshop.invoice.prepare_issue' as const;

/**
 * The one-person workshop (the D'Phoenix Autocare edition): two people run
 * the business, the owner and one person at the front desk who is also the
 * administrator. Both may do every step of a job themselves
 * ('workshop.job.run_alone'); the money rules (payments, refunds, credit)
 * and the audit trail are the same for them as for anyone.
 */
const EVERYTHING: Partial<Record<PermissionKey, Scope>> = Object.fromEntries((Object.keys(PERMISSIONS) as PermissionKey[])
  // Never by default: working on a colleague's account with their password.
  // Never at all: the platform account's own steps (PLATFORM_ONLY_KEYS).
  .filter((k) => k !== 'support.assist' && !isPlatformOnlyKey(k))
  .map((k) => [k, 'ALL' as Scope]));
/** Owner / MD: everything. */
ROLE_GRANTS.owner = { ...EVERYTHING };
/** Front Desk (Admin): everything except reviewing integrity alerts about staff and finding private customers in search and lists, which are the owner's. */
ROLE_GRANTS['front-desk-admin'] = Object.fromEntries(Object.entries(EVERYTHING).filter(([k]) => k !== 'integrity.review' && k !== 'customer.private.find' && !isOwnerOnlyKey(k) && k !== CONTINUE_WITHOUT_APPROVAL && k !== DIRECT_INVOICE && k !== INVOICE_ISSUE));

/**
 * Stage 5: continuing a job without the customer's approval. The MD holds it always (everything above); every other
 * role holds it only while the organisation lists it (Organisation.continueWithoutApprovalRoles, the Front Desk by
 * default), which the MD switches on the Roles screen. A role that works on the vehicle never holds it.
 */
export const NEVER_CONTINUES_WITHOUT_APPROVAL: readonly string[] = ['technician', 'line-operator', 'qc-inspector', 'qa-auditor', 'kit-inspector', 'pdi-supervisor', 'pdi-inspector', 'store-manager', 'it-administrator'];
/** May this role be switched on for it (Roles)? Not the MD's own (always on), never a technician's. */
export function mayContinueWithoutApprovalBeSwitched(slug: string): boolean {
  return slug !== 'owner' && !NEVER_CONTINUES_WITHOUT_APPROVAL.includes(slug);
}
/** The roles of a person that the organisation's list switches on for it. */
export function continuesWithoutApproval(roleSlugs: readonly string[], listed: readonly string[] | null | undefined): boolean {
  // A person who also works on the vehicle (a technician's role beside a switched-on one) never holds it; the MD holds it by role.
  if (roleSlugs.some((s) => NEVER_CONTINUES_WITHOUT_APPROVAL.includes(s))) return false;
  const on = listed ?? ['front-desk-admin'];
  return roleSlugs.some((s) => on.includes(s) && mayContinueWithoutApprovalBeSwitched(s));
}
/** Phase 5: the direct invoice follows the same per-role switch and the same never-list (a separate list on the organisation). */
export function issuesDirectInvoices(roleSlugs: readonly string[], listed: readonly string[] | null | undefined): boolean {
  return continuesWithoutApproval(roleSlugs, listed);
}

/**
 * Stage 5: preparing and issuing invoices. The MD holds it always (everything above); every other role only while the
 * organisation lists it (Organisation.invoiceRoles), which the MD switches on the Roles screen. The list starts with
 * the roles that issued invoices before the switch (Accounts, the Manager, the Front Desk; a role given "Record
 * payments" or "Approve close" on the Roles screen is added by scripts/predeploy/0034). It sits on top of handling the
 * job's money (workshop.payment.record or workshop.close.approve), which is unchanged. Never a technician.
 */
export const INVOICE_ROLES_BY_DEFAULT: readonly string[] = ['finance-officer', 'front-desk-admin', 'workshop-manager'];
export function issuesInvoices(roleSlugs: readonly string[], listed: readonly string[] | null | undefined): boolean {
  if (roleSlugs.some((s) => NEVER_CONTINUES_WITHOUT_APPROVAL.includes(s))) return false;
  const on = listed ?? INVOICE_ROLES_BY_DEFAULT;
  return roleSlugs.some((s) => on.includes(s) && mayContinueWithoutApprovalBeSwitched(s));
}

/** The roles this edition runs on; every other role is switched off until an organisation switches it on (Roles). */
export const CORE_ROLES: readonly string[] = ['owner', 'front-desk-admin'];

/** Whether an organisation uses a role: the edition's own roles always, any other once it is switched on. */
export function roleInUse(slug: string, extraRoles: readonly string[] | null | undefined): boolean {
  return CORE_ROLES.includes(slug) || Boolean(extraRoles?.includes(slug));
}

/**
 * "The MD approves every estimate" (Organisation → How the workshop runs).
 * Off: whoever may approve gives the final word. On: only the Owner / MD
 * does (or a Manager, where that role has been switched on), never the
 * Front Desk on its own estimate.
 */
export function givesFinalEstimateWord(p: { isSuperAdmin: boolean; roleSlugs: readonly string[] }, needsMd: boolean | null | undefined): boolean {
  if (!needsMd) return true;
  return p.isSuperAdmin || p.roleSlugs.includes('owner') || p.roleSlugs.includes('workshop-manager');
}

/** Steps only the platform team may take — never grantable to organisation roles. */
export const PLATFORM_ONLY: string[] = [
  'Permanently remove items from the Recycle bin before their time runs out',
  "Change a job's supervisor after it has been set",
  'Override a Job Card status directly',
  'Change the organisation-wide service interval',
];

/** orgBranchIds: the branches of the person's OWN organisation — the tenant
 * fence. No scope (not even ALL) reaches a record in another organisation's
 * branch. Absent for the platform team (and for an account not yet placed
 * in an organisation, which sees nothing of substance anyway). */
export type Principal = { userId: string; isSuperAdmin: boolean; roleSlugs: string[]; branchId: string | null; departmentId: string | null; organisationId?: string | null; orgBranchIds?: string[]; extraGrants?: Partial<Record<PermissionKey, Scope>>;
  /** The branch lens: an organisation-wide viewer looking at ONE branch for now (lists and analytics). Narrows, never widens; never used to decide a permission. */
  lensBranchId?: string | null;
  /** Permissions an organisation's own setting holds back from this person ("Front Desk sees money totals" switched off). Narrows, never widens. */
  withheld?: readonly PermissionKey[] };

/** What "Front Desk sees money totals" covers: the business figures (sales, profit, cash, spend). Estimates, invoices and payments are the Front Desk's daily work and stay. */
export const MONEY_TOTAL_KEYS: readonly PermissionKey[] = ['money.totals.view'];

/**
 * What the MD can hand to another person, on that person's staff record
 * (Users → the person → Extra access). Nobody but the MD holds these by
 * default in this edition: the Administrator does the daily work without them.
 */
export const ACCESS_GRANTS = {
  analytics: { label: 'Business Analytics', hint: 'Revenue, profit, spend and cash.', keys: ['analytics.business.view'] },
  settings: { label: 'System settings', hint: 'Settings, the organisation profile, departments and Enyo (roles stay with the MD).', keys: ['admin.settings.manage', 'admin.roles.manage', 'admin.organisation.manage', 'admin.structure.manage', 'enyo.manage'] },
  it: { label: 'IT control room', hint: 'The IT control room and the full audit trail.', keys: ['audit.view'] },
} as const satisfies Record<string, { label: string; hint: string; keys: readonly PermissionKey[] }>;
export type AccessGrant = keyof typeof ACCESS_GRANTS;
export const ACCESS_GRANT_KEYS = Object.keys(ACCESS_GRANTS) as AccessGrant[];
export function isAccessGrant(v: unknown): v is AccessGrant {
  return typeof v === 'string' && v in ACCESS_GRANTS;
}
/** The permissions a set of grants opens. */
export function grantedKeys(grants: readonly string[] | null | undefined): PermissionKey[] {
  return (grants ?? []).filter(isAccessGrant).flatMap((g) => [...ACCESS_GRANTS[g].keys]);
}

/** What the Administrator (Front Desk (Admin)) does not hold unless the MD grants it: the business figures, system settings and the IT control room. */
export const ADMIN_HELD_BACK: readonly PermissionKey[] = [...new Set(ACCESS_GRANT_KEYS.flatMap((g) => [...ACCESS_GRANTS[g].keys]))];

/**
 * The MD's own areas in this edition: people and their logins, roles, the
 * Recycle bin and Data Exchange (imports and exports). Always held back from
 * the Administrator, whatever the MD grants; single job cards, estimates and
 * reports are still printed and shared from their own pages.
 */
export const MD_ONLY_KEYS: readonly PermissionKey[] = [
  'admin.users.manage', 'admin.roles.manage', 'admin.recycle_bin.manage',
  // Phase 3: the Terms and Conditions and the check-in tick boxes are the MD's to change (the Administrator reads them).
  'documents.settings.manage',
  // Releasing the vehicle is the MD's alone (Stage 3): Front Desk never sees it.
  'workshop.vehicle.release',
  // Stage 4: a revised estimate and a credit note are the MD's to approve.
  'workshop.estimate.revision_approve', 'finance.credit_note.approve',
  // Stage 5: the Owed and overdue list and the rework decision are the MD's.
  'finance.receivables.view', 'workshop.rework.decide',
  // Stage 6: approving Purchase Requests, a cost above the cash given, the reconciliation and the profit and cash
  // reports are the MD's. (Row 19, flexible steps: raising one before the customer's go-ahead is the Front Desk's too,
  // a warning that is recorded; the MD still approves the cash.)
  'procurement.epr.approve', 'procurement.epr.excess_approve', 'finance.profit.view',
  // The owner's decision: credit terms (and going over the limit at release) are the MD's alone, and so is the
  // share an individual pays before release (the same money risk).
  'finance.credit_terms.set', 'finance.release_rule.set',
  'dataexchange.import.run', 'dataexchange.import.approve', 'dataexchange.export.run', 'dataexchange.export.sensitive',
];

/**
 * The platform support account (the master administrator): the IT control
 * room and system settings only. Customers, vehicles, job cards, money,
 * staff records and broadcasts are the workshop's own business.
 */
export const PLATFORM_KEYS: readonly PermissionKey[] = ['audit.view', 'admin.settings.manage', 'admin.roles.manage', 'admin.organisation.manage', 'admin.structure.manage', 'enyo.manage', 'platform.owner.appoint'];


/**
 * The permissions held back from a person: the Administrator's held-back
 * areas (minus what the MD granted them) and, with "Front Desk sees money
 * totals" switched off, the money totals.
 */
export function withheldFor(roleSlugs: readonly string[], settings: { frontDeskSeesMoney?: boolean | null } | null | undefined, grants?: readonly string[] | null): readonly PermissionKey[] | undefined {
  if (roleSlugs.includes('owner') || !roleSlugs.includes('front-desk-admin')) return undefined;
  const granted = new Set(grantedKeys(grants));
  const out: PermissionKey[] = ADMIN_HELD_BACK.filter((k) => !granted.has(k) && !MD_ONLY_KEYS.includes(k));
  out.push(...MD_ONLY_KEYS);
  if (settings?.frontDeskSeesMoney === false) out.push(...MONEY_TOTAL_KEYS);
  // Phase 4: a person with several roles gets what those roles allow together. What is held back here is the
  // Administrator role's own share; a key another of the person's roles grants on its own stays theirs
  // (an Administrator who is also Accounts keeps what Accounts may do). Release and the MD's other areas are
  // granted by no other role, so they stay the MD's.
  const others = roleSlugs.filter((s) => s !== 'front-desk-admin');
  const kept = out.filter((k) => !others.some((s) => ROLE_GRANTS[s]?.[k]));
  return kept.length ? kept : undefined;
}

/** The extra permissions a person's grants give them (organisation-wide). */
export function grantScopes(grants: readonly string[] | null | undefined): Partial<Record<PermissionKey, Scope>> {
  return Object.fromEntries(grantedKeys(grants).map((k) => [k, 'ALL' as Scope]));
}

/** The permissions whose organisation-wide holders get the branch lens (headquarters roles). */
export const LENS_KEYS: PermissionKey[] = ['analytics.business.view', 'workshop.view', 'crm.view', 'store.view', 'warranty.view', 'security.view', 'admin.users.manage', 'audit.view'];

/** Does this person see the whole organisation in any area, so the branch lens applies? */
export function hasBranchLens(p: Principal): boolean {
  return p.isSuperAdmin || LENS_KEYS.some((k) => scopeFor(p, k) === 'ALL');
}
/** homeBranch: for approvals and money — a branch-scoped person must BELONG to
 * the record's branch (someone with no branch on their profile is refused,
 * not treated as organisation-wide). */
export type RecordContext = { branchId?: string | null; departmentId?: string | null; ownerIds?: (string | null | undefined)[]; assigneeIds?: (string | null | undefined)[]; homeBranch?: boolean };
export type Decision = { allowed: boolean; scope: Scope | null; reason: string };

/** The widest scope this person holds for a permission (null = none). */
export function scopeFor(p: Principal, key: PermissionKey): Scope | null {
  // The platform support account: the IT control room and system settings only.
  if (p.isSuperAdmin) return PLATFORM_KEYS.includes(key) ? 'ALL' : null;
  // The platform account's own steps: nobody in an organisation, whatever their roles or grants.
  if (isPlatformOnlyKey(key)) return null;
  if (p.withheld?.includes(key)) return null;
  // The MD's own decisions: through the owner role only, whatever else the person holds.
  if (isOwnerOnlyKey(key)) return p.roleSlugs.includes('owner') ? (ROLE_GRANTS.owner?.[key] ?? null) : null;
  let best: Scope | null = BASELINE[key] ?? null;
  const consider = (s?: Scope) => { if (s && (!best || RANK[s] > RANK[best])) best = s; };
  for (const slug of p.roleSlugs) consider(ROLE_GRANTS[slug]?.[key]);
  consider(p.extraGrants?.[key]);
  return best;
}

/**
 * Whether one of this person's roles works its own jobs only (a technician, a supervisor: Job Cards with the
 * ASSIGNED scope), whatever wider reach another role adds. Phase 4, round 2: someone who is a technician AND
 * in Accounts keeps the technician's way to a vehicle (the page of a vehicle on one of their own jobs), on top
 * of what Accounts gives; roles add up, never take away.
 */
export function worksOwnJobs(p: Principal): boolean {
  const key: PermissionKey = 'workshop.job_card.view';
  if (p.isSuperAdmin || p.withheld?.includes(key)) return false;
  return p.roleSlugs.some((slug) => ROLE_GRANTS[slug]?.[key] === 'ASSIGNED') || p.extraGrants?.[key] === 'ASSIGNED';
}

/** Allow or deny, with the reason — the single rule used everywhere. */
export function decide(p: Principal, key: PermissionKey, record?: RecordContext): Decision {
  if (!(key in PERMISSIONS)) return { allowed: false, scope: null, reason: `Unknown permission ${key}` };
  const scope = scopeFor(p, key);
  if (!scope) return { allowed: false, scope: null, reason: 'No role grants this permission' };
  // Tenant fence — before any scope, ALL included.
  if (record?.branchId && !p.isSuperAdmin && p.orgBranchIds && !p.orgBranchIds.includes(record.branchId)) {
    return { allowed: false, scope, reason: 'Outside your organisation' };
  }
  if (!record || scope === 'ALL') return { allowed: true, scope, reason: scope === 'ALL' ? 'Granted for everything' : 'Granted' };
  const me = p.userId;
  const owns = (record.ownerIds ?? []).includes(me);
  const assigned = owns || (record.assigneeIds ?? []).includes(me);
  // A person with no branch on their profile is not limited to one branch (organisation-wide staff).
  const inBranch = record.homeBranch ? Boolean(p.branchId) && (!record.branchId || record.branchId === p.branchId) : !p.branchId || !record.branchId || record.branchId === p.branchId;
  const inDept = !p.departmentId || !record.departmentId ? inBranch : record.departmentId === p.departmentId;
  const ok = scope === 'BRANCH' ? inBranch : scope === 'DEPARTMENT' ? inDept : scope === 'ASSIGNED' ? assigned : owns;
  return ok ? { allowed: true, scope, reason: `Within ${scope.toLowerCase()} scope` } : { allowed: false, scope, reason: `Outside ${scope.toLowerCase()} scope` };
}

/** Which permission each protected area of the portal needs. */
export const PAGE_PERMISSIONS: Record<string, PermissionKey> = {
  organisation: 'admin.organisation.manage', structure: 'admin.structure.manage', 'business-units': 'admin.structure.manage', countries: 'admin.structure.manage', states: 'admin.structure.manage',
  cities: 'admin.structure.manage', branches: 'admin.structure.manage', departments: 'admin.structure.manage', teams: 'admin.structure.manage',
  users: 'admin.users.manage', roles: 'admin.roles.manage', permissions: 'admin.roles.manage', settings: 'admin.settings.manage', branding: 'admin.settings.manage',
  'module-registry': 'admin.settings.manage', 'audit-logs': 'audit.view', 'recycle-bin': 'admin.recycle_bin.manage', analytics: 'analytics.business.view', crm: 'crm.view', fleet: 'crm.view',
  integrity: 'integrity.review', plant: 'plant.view', 'data-requests': 'privacy.requests.manage',
};

/** How each role is named to people. */
export const ROLE_LABELS: Record<string, string> = {
  owner: 'Owner / MD', 'front-desk-admin': 'Front Desk (Admin)',
  administrator: 'Organisation Administrator (headquarters)', 'branch-administrator': 'Branch Administrator', 'workshop-manager': 'Manager', 'workshop-supervisor': 'Workshop Supervisor', technician: 'Technician',
  'finance-officer': 'Finance Officer', 'store-manager': 'Store Manager', 'store-officer': 'Store Officer', 'warranty-hod': 'Warranty HOD',
  'warranty-officer': 'Warranty Officer', 'department-head': 'Department Head', 'chief-security-officer': 'Chief Security Officer',
  'security-officer': 'Security Officer', receptionist: 'Front Desk (Receptionist)', 'calendar-user': 'Calendar User', 'scheduling-admin': 'Scheduling Admin', broadcaster: 'Broadcaster',
  'branch-assistant': 'Branch Assistant (IT support)',
  'customer-care': 'Customer Care', 'customer-care-lead': 'Customer Care Lead', executive: 'Executive (director / general manager)', 'it-administrator': 'IT Administrator',
  'plant-manager': 'Plant Manager', 'pdi-supervisor': 'PDI Supervisor', 'pdi-inspector': 'PDI Inspector', 'quality-supervisor': 'Quality Supervisor', 'kit-inspector': 'Kit Inspector', 'production-supervisor': 'Production Supervisor', 'line-operator': 'Line Operator', 'qc-inspector': 'QC Inspector', 'qa-auditor': 'QA Auditor',
};

/** The role a person is shown with (their most senior one), e.g. "Justice Enefola (Manager)". */
const ROLE_SENIORITY = ['owner', 'executive', 'administrator', 'front-desk-admin', 'it-administrator', 'branch-administrator', 'workshop-manager', 'customer-care-lead', 'chief-security-officer', 'store-manager', 'plant-manager', 'warranty-hod', 'department-head', 'quality-supervisor', 'production-supervisor', 'pdi-supervisor', 'finance-officer', 'workshop-supervisor', 'customer-care', 'store-officer', 'warranty-officer', 'qa-auditor', 'qc-inspector', 'pdi-inspector', 'kit-inspector', 'line-operator', 'receptionist', 'technician', 'security-officer', 'scheduling-admin', 'broadcaster', 'branch-assistant', 'calendar-user'];
export function primaryRoleLabel(slugs: string[], isSuperAdmin = false): string | null {
  if (isSuperAdmin) return 'Master Administrator';
  const best = ROLE_SENIORITY.find((s) => slugs.includes(s)) ?? slugs[0];
  // The short form ("Executive", "Front Desk"): it is shown inside brackets after a name.
  return best ? ROLE_LABELS[best]?.replace(/\s*\(.*\)\s*$/, '') ?? null : null;
}
/**
 * Headquarters people below the Executive (IT, administrators): their own passes
 * and permits go to the Executive. (The Executive and a branch's Manager approve
 * their own on the spot — see security.ts approvesOwn.)
 */
export const SENIOR_REQUESTER_SLUGS = ['administrator', 'it-administrator'];
/** Headquarters roles: they oversee every branch rather than belonging to one. */
export const HQ_ROLE_SLUGS = ['executive', 'administrator', 'it-administrator'] as const;
export const isHqRole = (slugs: string[]): boolean => HQ_ROLE_SLUGS.some((s) => slugs.includes(s));
/** "Name (Role)", or "You (Role)" for the person reading. */
export function nameWithRole(name: string, slugs: string[], opts: { isSuperAdmin?: boolean; isMe?: boolean } = {}): string {
  const role = primaryRoleLabel(slugs, opts.isSuperAdmin);
  const who = opts.isMe ? 'You' : name;
  return role ? `${who} (${role})` : who;
}

/**
 * What each role is for, in plain words — shown on the Roles page so an
 * administrator understands a role before giving it to someone.
 */
export const ROLE_DESCRIPTIONS: Record<string, string> = {
  owner: 'The owner or managing director. Sees and can do everything: every job from check-in to collection, estimates, invoices and payments, the fleets, the figures, people and settings. Gives the final word on an estimate when "The MD approves estimates" is switched on.',
  'front-desk-admin': 'The front desk, who also looks after the system. Runs a whole job alone: registers the customer and vehicle, opens the Job Card, writes and sends the estimate, records progress, completes and closes. A step that normally waits for someone else can be done or skipped with a short reason, which is kept in the job\'s history. Also does the daily workshop and fleet work, and adds staff records (Workshop, Staff records); Users, roles, the Recycle bin and Data Exchange stay with the MD.',
  administrator: 'Sets up the organisation for every branch: people, roles, structure, settings and branding. Sees every module read-only, the audit trail and all analytics. Does not open jobs, approve money or record payments.',
  'branch-administrator': 'Looks after one branch: adds people and gives them roles, and keeps an eye on the branch (workshop, store, warranty, security and analytics) without doing the departments\' work.',
  receptionist: 'The front desk. Registers customers and vehicles, opens Job Cards and Vehicle Services, tells customers when estimates are approved, asks for jobs to be closed, and receives visitors.',
  'workshop-supervisor': 'Runs the jobs given to them: accepts supervising a job, assigns the technician, checks and approves the estimate, and marks the work ready for collection.',
  technician: 'Does the work on the jobs assigned to them: accepts or turns down a job, inspects the vehicle, writes the estimate and raises parts requests.',
  'workshop-manager': 'The branch manager. Gives final approval to estimates, approves closing and cancelling jobs, parts requests, warranty claims, exit passes, road tests and contractor passes. Sees the branch analytics.',
  'finance-officer': 'Handles money: records payments and refunds, gives the cash for an approved Purchase Request (and reviews one first only where that step is switched on).',
  'store-manager': 'Runs the store: parts, prices, stock levels, goods receipts, matching estimate parts and releasing parts. Authorises exit passes for the store team.',
  'store-officer': 'Works in the store: records goods receipts, matches estimate parts to stock, and approves, reserves and releases parts requests.',
  'warranty-hod': 'Heads warranty: registers and verifies warranties, approves warranty claims and manages providers and policies. Authorises exit passes for the warranty team.',
  'warranty-officer': 'Registers warranties and prepares warranty claims for the head of warranty to approve.',
  'department-head': 'Authorises exit passes for the people in their department before the Manager approves them.',
  'chief-security-officer': 'Runs the Security desk: the gate, visitors, vehicles, deliveries and contractors, and assigns, closes and reopens incidents.',
  'security-officer': 'Works the gate: signs visitors, vehicles, deliveries and contractors in and out, records exit-pass times and reports incidents.',
  'calendar-user': 'Keeps their own calendar and books appointments and meeting rooms.',
  'scheduling-admin': 'Manages meeting rooms and calendar aides, and can book on anyone\'s calendar.',
  broadcaster: 'Sends broadcasts (notices) to staff and customers.',
  'branch-assistant': 'IT support at the branch. Helps colleagues who are not comfortable with computers: with the colleague\'s own password, works on their tasks for a limited time. Every action is recorded as done for that colleague, with the assistant named. Cannot help managers, supervisors, finance or administrators, and approves nothing.',
  'customer-care': 'The support department. Works the Support centre for their branch: customers\' emails, website and portal hand-overs, complaints and colleagues\' Get help requests — answers, uses Enyo\'s drafts, hands over and resolves. Can look up customers, jobs and warranties to answer, but changes nothing there and cannot open the Support centre\'s set-up.',
  'customer-care-lead': 'Heads customer care for the whole organisation: every branch\'s support requests and complaints, the Support centre\'s numbers, and keeping customer records right. Authorises exit passes for the customer care team. Not the Support centre\'s set-up.',
  executive: 'A director or general manager. Sees how the whole business is doing — every module and all analytics, read-only — with a daily brief of what needs attention. Branch decisions stay with the managers who own them; the Executive approves what is escalated (IT and administrator passes) and their own passes on the spot. Sends broadcasts (notices) to staff and customers. Authorises exit passes for their own department.',
  'plant-manager': 'Runs the assembly plant: every vehicle in it from kit to yard, registers vehicles with their SAP numbers, releases arriving kits to the line and approves pre-delivery inspections (never one they checked). Prints vehicle labels and PDI certificates. Approves the plant’s records brought in from SAP at the cut-over (and only those imports).',
  'quality-supervisor': 'Leads quality at the plant: checks arriving kits and releases colleagues\' kits to the line, holds them or rejects them (never one they checked), and follows shortages and damage to their supplier claims.',
  'production-supervisor': 'Runs the line: every vehicle at its station, each station’s checks and times, the defects and their rework; edits the routes (stations, checks, standard times). Does not pass the gate — quality does.',
  'line-operator': 'Builds at a station on the line: records its checks (pass/fail and measurements against limits) and times, raises defects and records the rework done.',
  'qc-inspector': 'Quality on the line: the end-of-line tests, the road test, the final quality gate and the verification of reworked defects — never a check they recorded themselves.',
  'qa-auditor': 'The daily QA audit: a sample of finished vehicles re-inspected and scored (demerits by severity); a failed audit goes back to rework.',
  'kit-inspector': 'Receives kits at the plant: records each shipment, opens every kit and checks it against the packing list — cases, seals, identity, body and parts — and raises shortages, damage, wrong parts and excess.',
  'pdi-supervisor': 'Leads the PDI bay: carries out pre-delivery inspections and approves colleagues\' results — accepted, or rejected back to rework (never their own).',
  'pdi-inspector': 'Carries out pre-delivery inspections on a tablet: every checklist item, the diagnostic scan and fault codes, the readings, and rechecks after rework. Prints the vehicle label.',
  'it-administrator': 'Group IT. Adds people and gives them roles, manages settings, structure and system health, reads the audit trail and the error log, looks after Enyo (AI) and sends system notices (broadcasts), for the whole organisation. Does none of the business transactions (no jobs, approvals, payments or stock). Cannot change a role they hold, or give the Administrator role.',
};

/** Permissions that DECIDE something (approve, authorise, release, pay) —
 * listed separately on the Roles page and used for the Approvals menu. */
export const APPROVAL_PERMISSIONS: PermissionKey[] = [
  'workshop.job.supervise', 'workshop.estimate.approve', 'workshop.estimate.final_approve', 'workshop.close.approve', 'workshop.vehicle.release', 'workshop.estimate.revision_approve', 'finance.credit_note.approve', 'workshop.rework.decide', 'finance.credit_terms.set', 'store.prs.approve_hod',
  'store.prs.release', 'procurement.epr.review', 'procurement.epr.approve', 'procurement.epr.override', 'procurement.epr.excess_approve', 'procurement.epr.disburse', 'warranty.claim.approve', 'security.pass.approve',
  'plant.pdi.approve', 'plant.kit.release', 'plant.quality.gate',
];

/** Stage 6: who works Purchase Requests and so may open them (never a technician). */
export const PURCHASE_REQUEST_KEYS: PermissionKey[] = ['procurement.epr.request', 'procurement.epr.disburse', 'procurement.epr.approve', 'procurement.epr.review'];

/** Store pages that show purchase costs and margins (goods receipts, pricing
 * alerts, cost per batch): the Store, Finance, management analytics and
 * Warranty (which traces parts back to their receipts). Not the workshop floor. */
export const STORE_COST_PERMISSIONS: PermissionKey[] = ['store.parts.manage', 'store.grn.record', 'analytics.inventory.view', 'warranty.view'];

/** How a scope reads to people. */
export const SCOPE_WORDS: Record<Scope, string> = {
  ALL: 'everywhere in the organisation', BRANCH: 'in their branch', DEPARTMENT: 'for their department', ASSIGNED: 'on work assigned to them', OWN: 'their own',
};
