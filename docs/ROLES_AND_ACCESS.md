# Roles and access — what each person sees

This is the role walkthrough for EJO100 V1: for every role seeded in the test
database (`apps/portal/e2e/people.ts`), what that job does in a dealership
workshop, what the portal shows them, what they approve, and what they never
see. The rules live in code — `apps/portal/lib/authz/catalogue.ts` (permissions
and default grants), `lib/authz/navigation.ts` (the menu) and each page's
server-side guard — and the Roles page shows the same descriptions to
administrators.

Three things hold for everyone:

- **Pasted links do not get round the menu.** Every page checks the permission
  on the server and sends people without it to *Access denied*; every server
  action checks again. `e2e/role-matrix.spec.ts` opens every protected address
  as every role and fails if a forbidden page opens.
- **Everyone can request their own exit pass** and follow it under
  *My exit passes* (or *Exit passes* for the Security desk), and sees the
  visitors who came to see them under *My visitors*. That is the only thing
  every employee is granted by default (see *Security for people who are not
  on the desk* below).
- **Notifications are personal.** The bell and the dashboard's *Needs your
  attention* list only steps waiting on that person. The activity feed shows
  the records they are part of (jobs they work on, supervise or opened, their
  own requests and passes); heads of a department (Workshop Manager, Store
  Manager, Warranty HOD, Chief Security Officer, Scheduling Admin) also see
  their whole area, and the Organisation Administrator sees everything — all
  limited to their own organisation, and to their branch for branch-scoped
  people.

## One workshop (the D'Phoenix Autocare edition)

D'Phoenix Autocare is one small workshop that also manages vehicle fleets for
client companies. Technicians write on paper job cards; the Administrator
enters everything. Everything else is switched off, not removed.

**One branch.** Headquarters, branches, regions, the branch bar and "all
branches" reports are hidden behind one setting, `multiBranch` (off) in
`apps/portal/lib/modules.ts`. Every record belongs to the one branch on its
own; no form asks for a branch. The tables and code stay, so several branches
can be switched on later.

**Security is off.** Visitors, incidents, deliveries, exit passes, road tests
and the Security roles (Security Officer, Chief Security Officer) are switched
off: the Security module is `DISABLED` in `apps/portal/lib/modules.ts`, so its
menu, pages (not found, pasted links included), permissions, roles, search and
dashboard cards are gone. The code and the records stay; setting it back to
`LIVE` brings it all back.

**Assisted sessions are off.** Working on a colleague's account (the Branch
Assistant) is hidden everywhere behind `assistedSessions` (off) in
`apps/portal/lib/modules.ts`: no menu item, `/support/assist` is not found, the
permission and the Branch Assistant role are not offered.

**The dashboard.** With one workshop there is no "Branches side by side" or
any other branch comparison; every card and shortcut on the MD's and the
Administrator's dashboards opens a page they may use
(`e2e/dashboard-one-workshop.spec.ts`).

**Who sees what.**

| Person | Role | What they see |
|---|---|---|
| **MD** (owner) | `owner` | Everything, Business Analytics (revenue, profit, spend, cash) and Settings included. Releasing a vehicle is the MD's alone. Users, Roles, the Recycle bin and Data Exchange are the MD's, the Org admin's and the IT admin's (see the table), never the front desk's. |
| **Administrator** | `front-desk-admin` | All the daily workshop and fleet work: customers, vehicles, job cards, estimates, sending to customers, fleet, schedule, broadcasts, prices and payments. Never Users, Roles, the Recycle bin, Data Exchange or the release. |
| **Supervisor** | `workshop-supervisor` | The jobs they supervise (and one they turned down, with the reason, while it stays rejected). Prices and customer contact details, as the job shows them. No customer or vehicle lists. |
| **Technician** | `technician` | "My jobs": only the jobs assigned to them. They accept or turn down a job, inspect and examine the vehicle, take work photos, add estimate lines (the description and the quantity only: there is no price box for them, the supervisor prices every line, and the server refuses a price from them) and raise parts requests. No prices, payments, totals, customer phone numbers, emails or addresses; no customer or vehicle lists; no refunds, custody, service tracker, CRM, fleet, check-in or release. |
| **Accounts** | `finance-officer` | Money: payments, invoices, receipts, refunds and the job's contact details. No customer or vehicle lists. |
| **Platform support account** | platform | The IT control room, system settings, roles and the audit trail only: no customers, jobs, fleet or money. |

Two permissions decide what a job shows: **`workshop.job_card.money`** (prices,
totals, discounts, VAT, payments, balances, invoices, receipts, refunds, and the
documents that print them) and **`workshop.customer.contact`** (phone numbers,
emails and addresses). Every role holds both except the technician. Where a
person lacks one, the data is cut where it is read (the Job Card, the estimate,
payments, refunds, the history, search, the prints and PDFs, the messages), not
only hidden on the screen.

The rule is enforced in four places: the menu, the page (a blocked address
typed into the browser shows "You don't have access to this page"), every
server action and the API. `apps/portal/e2e/who-sees-what.spec.ts` signs in as
each person and opens every page; `apps/portal/tests/page-access-table.test.ts`
fails when a page has no rule, when a page's guard disagrees with the rule, or
when the table below is not what the code says. After a change, regenerate the
table with `WRITE_ROLE_TABLE=1 npm test --workspace=apps/portal` and read the
diff.

How to read the table: **Opens** = the page opens; **Own jobs** = opens, and shows
only what is on that person's own jobs; **–** = blocked ("You don't have access
to this page"; the menu, hub and dashboard never offer it); **If set** = the
page opens only where the organisation's setting says so (the QC queue for Front
Desk: Organisation, How the workshop runs, "Who does QC"; otherwise it is "Page
not found" for them and the hub does not offer it); **On (MD)** = open by
default, and the MD switches it off or on for the role on the Roles page;
**If MD** = open only once the MD switches it on for the role there (the direct
invoice); **Off** = the part of
the platform is switched off in this edition (Store, Warranty, the assembly
plant, Security, SAP, headquarters and branches, outside purchases, news,
roadmap, Speak Up, data requests, assisted sessions, new Vehicle Services), so
the page is "not found" for everyone. A page with `[id]` or `[vin]` is one
record. The Organisation check page opens for the platform account only (the
MD and the Org admin hold the permission, but the page asks for the platform
account too, so the table shows it for the Platform column alone). The Manager keeps Data Exchange (imports, exports and the documents in
bulk), the service tracker and the customer and vehicle lists, and no longer
opens the refunds register (the Administrator, Accounts and the MD do): read
the table for any other page.

<!-- page-table:begin (generated: WRITE_ROLE_TABLE=1 npm test --workspace=apps/portal) -->

| Page | MD | Administrator | Executive | Org admin | IT admin | Manager | Supervisor | Technician | Accounts | Receptionist | Care lead | Care | Branch admin | Dept head | Scheduling | Broadcaster | Calendar | Assistant | Platform |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| `/analytics` | Opens | – | Opens | Opens | – | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | – |
| `/analytics/workflows` | Opens | – | Opens | Opens | – | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | – |
| `/audit-logs` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/audit-logs/errors` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/crm` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/crm/customers/[id]` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/crm/support` | Opens | Opens | – | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/crm/support/[id]` | Opens | Opens | – | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/crm/support/analytics` | Opens | Opens | – | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/crm/support/enyo` | Opens | Opens | – | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/crm/support/new` | Opens | Opens | – | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/data-exchange` | Opens | – | – | Opens | Opens | Opens | – | – | – | – | Opens | – | Opens | – | – | – | – | – | – |
| `/data-exchange/cutover` | Opens | – | – | Opens | Opens | Opens | – | – | – | – | Opens | – | Opens | – | – | – | – | – | – |
| `/data-exchange/cutover/[branchId]` | Opens | – | – | Opens | Opens | Opens | – | – | – | – | Opens | – | Opens | – | – | – | – | – | – |
| `/data-exchange/documents` | Opens | – | – | Opens | – | Opens | – | – | Opens | – | Opens | – | – | – | – | – | – | – | – |
| `/data-exchange/exports` | Opens | – | Opens | Opens | Opens | Opens | – | – | Opens | – | Opens | – | Opens | – | – | – | – | – | – |
| `/data-exchange/exports/[id]` | Opens | – | Opens | Opens | Opens | Opens | – | – | Opens | – | Opens | – | Opens | – | – | – | – | – | – |
| `/data-exchange/imports/[id]` | Opens | – | – | Opens | Opens | Opens | – | – | – | – | Opens | – | Opens | – | – | – | – | – | – |
| `/data-exchange/new` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | Opens | – | – | – | – | – | – |
| `/data-exchange/timeline` | Opens | – | – | Opens | Opens | Opens | – | – | – | – | Opens | – | Opens | – | – | – | – | – | – |
| `/enyo/learning` | Opens | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | Opens |
| `/enyo/models` | Opens | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | Opens |
| `/fleet` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/fleet/[id]` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/fleet/jobs` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/fleet/vehicles` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/fleet/vehicles/[id]` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/integrity` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/integrity/[id]` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/it` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/notifications/broadcasts` | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – | – | – | – | – | Opens | – | – | – |
| `/notifications/broadcasts/[id]` | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – | – | – | – | – | Opens | – | – | – |
| `/notifications/broadcasts/analytics` | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – | – | – | – | – | Opens | – | – | – |
| `/notifications/broadcasts/new` | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – | – | – | – | – | Opens | – | – | – |
| `/organisation` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/organisation/check` | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/organisation/documents` | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/organisation/people` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/organisation/workshop/[id]` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/permissions` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/recycle-bin` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | Opens | – | – | – | – | – | – |
| `/roles` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/roles/[id]` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/schedule` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/[id]` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/[id]/edit` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/[id]/visitors/[visitId]` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/[id]/visitors/new` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/aides` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/appointments` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/availability` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/calendar` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/new` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/schedule/rooms` | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | Opens | Opens | Opens | Opens | Opens | Opens | – | Opens | – | – |
| `/settings` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/settings/enyo` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/settings/support` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/settings/support/enyo` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/settings/support/follow-ups` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/settings/support/hours` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/settings/support/teams` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/settings/support/teams/[id]` | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/settings/whatsapp` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/structure` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | Opens |
| `/users` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | Opens | – | – | – | – | – | – |
| `/users/new` | Opens | – | – | Opens | Opens | – | – | – | – | – | – | – | Opens | – | – | – | – | – | – |
| `/vehicles/[vin]` | Opens | Opens | Opens | Opens | – | Opens | Own jobs | Own jobs | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/custody` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/customers` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/external-procurement` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/external-procurement/[id]` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/invoices/new` | Opens | On (MD) | If MD | If MD | – | If MD | If MD | – | If MD | If MD | If MD | If MD | If MD | – | – | – | – | – | – |
| `/workshop/job-cards` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/job-cards/[id]` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/check-in` | Opens | Opens | – | – | – | Opens | – | – | – | Opens | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/examination` | Opens | Opens | – | – | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/invoice` | Opens | Opens | – | – | – | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/purchases` | Opens | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/qc` | Opens | Opens | – | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/reconciliation` | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/release` | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/job-cards/[id]/revisions` | Opens | Opens | – | – | – | – | Opens | – | – | Opens | – | – | – | – | – | – | – | – | – |
| `/workshop/owed` | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/profit` | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/purchase-requests` | Opens | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | – | – | – | – | – |
| `/workshop/purchase-requests/[id]` | Opens | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | – | – | – | – | – |
| `/workshop/qc` | Opens | If set | – | – | – | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/refunds` | Opens | Opens | – | – | – | – | – | – | Opens | – | – | – | – | – | – | – | – | – | – |
| `/workshop/release-right` | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/service-tracker` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/skipped` | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/staff` | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/vehicle-service` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/vehicle-service-custody` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/vehicle-service/[id]` | Opens | Opens | Opens | Opens | – | Opens | Opens | Opens | Opens | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/vehicle-service/[id]/inspection` | Opens | Opens | – | – | – | – | Opens | Opens | – | – | – | – | – | – | – | – | – | – | – |
| `/workshop/vehicles` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/vehicles/[id]/edit` | Opens | Opens | Opens | Opens | – | Opens | – | – | – | Opens | Opens | Opens | Opens | – | – | – | – | – | – |
| `/workshop/walk-in` | Opens | Opens | – | – | – | – | – | – | – | Opens | – | – | – | – | – | – | – | – | – |

**Open to everyone signed in** (each person sees only their own): `/access-denied`, `/approvals`, `/dashboard`, `/mail`, `/mail/compose`, `/mail/connect`, `/mail/consent`, `/mail/settings`, `/notifications`, `/profile`, `/profile/enyo`, `/reminders`, `/reminders/[id]/edit`, `/reminders/new`, `/support/features`, `/support/help`, `/support/help/[id]`.

**Switched off in this edition, not found for anyone** (the Store, Warranty, Security and assembly-plant modules and the features this edition does not have): `/branches`, `/branches/[id]`, `/data-exchange/sap`, `/data-exchange/sap/[id]`, `/data-requests`, `/data-requests/[id]`, `/data-requests/new`, `/headquarters`, `/headquarters/team`, `/inventory`, `/inventory/analytics`, `/inventory/estimate-matching`, `/inventory/estimate-matching/[jobCardId]`, `/inventory/goods-receipts`, `/inventory/goods-receipts/[id]`, `/inventory/goods-receipts/new`, `/inventory/part-types`, `/inventory/parts`, `/inventory/parts/[id]`, `/inventory/parts/[id]/edit`, `/inventory/pricing`, `/inventory/reorder`, `/inventory/service-estimate-matching/[vehicleServiceId]`, `/inventory/suppliers`, `/news`, `/news/[id]`, `/news/new`, `/plant`, `/plant/kits`, `/plant/kits/[id]`, `/plant/line`, `/plant/line/[id]`, `/plant/pdi/[id]`, `/plant/qa`, `/plant/qa/[id]`, `/plant/routes`, `/plant/shipments`, `/plant/shipments/[id]`, `/plant/shipments/new`, `/plant/vehicles`, `/roadmap`, `/roadmap/[module]`, `/security`, `/security/contractors`, `/security/contractors/[id]`, `/security/contractors/new`, `/security/deliveries`, `/security/deliveries/[id]`, `/security/deliveries/new`, `/security/exit-passes`, `/security/exit-passes/[id]`, `/security/exit-passes/new`, `/security/incidents`, `/security/incidents/[id]`, `/security/incidents/new`, `/security/my-visitors`, `/security/on-premises`, `/security/overdue`, `/security/people-out`, `/security/register`, `/security/road-tests`, `/security/road-tests/[id]`, `/security/road-tests/new`, `/security/vehicles`, `/security/vehicles-inside`, `/security/vehicles/exits`, `/security/vehicles/exits/[id]`, `/security/vehicles/release/[kind]/[id]`, `/security/visitors`, `/security/visitors/[id]`, `/security/visitors/[id]/edit`, `/support/assist`, `/support/speak-up`, `/warranty`, `/warranty/[id]`, `/warranty/analytics`, `/warranty/claims`, `/warranty/claims/[id]`, `/warranty/claims/new`, `/warranty/policies`, `/warranty/policies/[id]`, `/warranty/providers`, `/warranty/providers/[id]`, `/warranty/register`, `/workshop/job-cards/[id]/request-parts`, `/workshop/job-cards/[id]/request-procurement`, `/workshop/parts-requests`, `/workshop/parts-requests/[id]`, `/workshop/vehicle-service/[id]/request-parts`, `/workshop/vehicle-service/book`.

<!-- page-table:end -->

(The Store role belongs to the Inventory module, which is switched off in this
edition.)

**Staff.** Every staff member has a staff record (name, role, department,
phone, employee ID), with or without a login; "Give this person a login" is
separate and optional. Departments are simple (Workshop, Front Office…).
Only people with a login and an email get notifications. Only the MD
permanently deletes a staff member (typing their email or full name to
confirm). Removing anything else from the Recycle bin for good (once its restore
period is over, or before) is also the MD's.

**Several roles on one person (Phase 4).** A staff record can hold more than
one role: the main role, and any others ticked under **Also does** (Staff
records, and Users for the MD). The person gets what those roles allow
together, the union: every permission any of their roles grants, and every
page any of them opens. The Administrator's held-back areas (the MD's own:
people and roles, the Recycle bin, Terms and Conditions, release, revisions and
credit notes) stay held back only where no other role of theirs grants them;
no role but the MD's grants release, so release stays the MD's alone. The
Front Desk gives no role wider than Technician, as the main role or under
**Also does**, with or without a login (round 2): the form offers only those
roles, each role chosen is checked again on the server, and a staff record
holding a role the Front Desk may not give is not theirs to change. "No wider
than Technician" means everything the role allows, Technician allows too, as
widely (its defaults and anything added on the Roles page); in this edition
that is Technician alone. `tests/page-access-table.test.ts` checks the union
for every pair of roles in the table. Vehicles add up the same way: a role that
works its own jobs (Supervisor, Technician) opens the page of a vehicle on one
of their own jobs; paired with Accounts (which sees every job card but opens no
vehicle page) the person keeps exactly that, and a plate on someone else's job
is plain text for them, not a link.

**Job title and staff ID.** The staff pickers (supervisor, technician, QC,
service consultant) read "Name (Job title, Department) · Staff ID"; the staff
card shows the job title beside the name and the staff ID under it; the Staff
records search finds a person by staff ID, name, phone or job title.

**The job flow.** Check in → Inspection (optional; skip with a reason) →
Estimate → Send to customer → Work in progress → Ready for collection →
Collected and closed. Supervisor and technician approval steps are off by
default; when a job needs them, the Administrator picks the people from the
staff list (no login needed) and the job card records their names. The
Administrator can approve, do or skip any step on someone's behalf in one tap,
with a short reason kept in the job's history. No step needs another person to
sign in.

- **"The MD approves every estimate"** (*Organisation → How the workshop
  runs*, off by default). When on, the Administrator sends each estimate to
  the MD and cannot approve it.
- **"Front Desk sees money totals"** (same place, on by default). When off,
  the Administrator has no spend on the Fleet pages and no fleet report.
  Prices on the jobs they work on stay visible.
- **Message all staff** (*Broadcasts*): an email to every staff member with a
  login, or one department. Only the MD and the Administrator can send it.

### Sending documents

"Send estimate" emails the customer the estimate with the PDF attached and
offers WhatsApp in the same step. On a phone that can share files, "Share PDF
on WhatsApp" hands the PDF itself to WhatsApp (the Web Share API); elsewhere
"Open WhatsApp" opens a message with the document's link, and "Download PDF"
is always there. Invoices and receipts have the same three choices. No paid
WhatsApp service is used. The PDF is served by `/api/documents/pdf` to people
who may see the document's Job Card, and to nobody else.

### Fleet

*Fleet* (on the menu for the people who see customers: `crm.view`) shows each
client company with its vehicles in one view.

- **Per vehicle:** plate, make and model, mileage, last service, next service
  due (by date or mileage, whichever comes first), open jobs, total spent.
- **Per fleet:** vehicles due or overdue for service, vehicles in the workshop
  now, spend this month and this year, what is still owed, and the full job
  history. Spend is money received less refunds, plus invoices brought in
  from the system used before (the same rule as the customer's page).
- **The fleet report**, for a chosen period, as a PDF on the letterhead and
  as Excel: downloaded, emailed to the fleet contact with both files, or
  shared from a phone. It shows money, so it needs money totals
  (`fleet.report_sent`, `fleet.report_downloaded`).
- **The service reminder:** one message to the fleet contact naming every
  vehicle due or overdue and not already in the workshop, by email, with the
  same words ready for WhatsApp. It needs `workshop.customer.notify`, and is
  recorded on each vehicle and as `fleet.service_reminder_sent`.
- A fleet is read inside the organisation and the branches the person
  reaches; a pasted address to another organisation's fleet opens nothing.

### Money rules: release, credit, what is owed, and reworks (Phase 5, Stage 5)

- **Release.** An individual customer's vehicle is released once at least
  80% of the invoice (after approved credit notes) is paid; the percentage is
  a setting on *Organisation* (`releaseMinPaidPercent`, 80 by default). Only
  the MD changes it (`finance.release_rule.set`, owner-only like the credit
  terms): everyone else, the Organisation Administrator included, sees it as
  text, and the server refuses a change from them. With less paid, only the
  MD can release, giving a reason (invisible characters alone count as no
  reason): the release records `MD_OVERRIDE` and the reason, and
  `job_card.release_payment_override` goes into the history. Who, when, the
  amount paid, the amount owed and the reason show in the job card's history
  and on the release record, to those who may see money (the entry is hidden
  from anyone who may not). The over-limit release shows the same way. The
  balance stays owed on an invoice with a due date, due at once. "Paid" is
  always payments less refunds (`paidNet`), so a refund is owed again.
- **Fleet credit (the MD only).** A client company's payment days (one tap
  for 1, 2, 3, 7, 12, 14, 30 or 31 days, or any whole number from 1 to 31
  typed in digits; rows set earlier with more days stay and show as they are),
  a credit limit above ₦0, and "Remove credit" as its own button. These
  are set, changed or removed by the MD alone, on its fleet page or its
  customer page (`finance.credit_terms.set`). It is an owner-only permission:
  no other role holds it, it cannot be added to a role on the Roles page, and
  the server refuses everyone else, Accounts, the Administrator and the
  Manager included, and refuses it during an assisted session. Customer
  edits and the customer imports never write the terms.
  - The Administrator and the Manager see the payment days and the credit
    limit as plain text on both pages, with no form, button or "Put on
    credit". The fleet page shows the terms even when money totals are
    switched off for the Front Desk; that setting hides the totals only.
  - A limit is required with the days. A company with no terms gets no
    credit: its vehicle leaves only when paid in full. A company that has
    days but no limit (set before this rule) also gets no credit until the
    MD enters a limit, and its page says so.
  - Every set, change and removal is saved together with a history row (who,
    when, payment days and credit limit before and after) in one
    transaction, and audited (`credit_terms_set` / `credit_terms_removed`).
    The MD reads the history on the fleet page and the customer page.
  - On credit, its vehicle leaves once invoiced while its unpaid invoices
    stay within the limit, and the invoice shows the due date. Going over the
    limit is the MD's own decision, ticked at the release: it records
    `CREDIT_OVER_LIMIT` and `job_card.release_over_credit_limit`, even when a
    Manager approved the close.
- **Owed and overdue** (`/workshop/owed`, a card on the Workshop hub) needs
  `finance.receivables.view`: the MD's alone, never handed to the
  Administrator, and to another role only if switched on. It lists what is
  owed by company and by invoice, 25 or 50 to a page, with a search by name,
  company, plate, invoice or job number (a private client is found only by
  Job Card number, P-number or workshop number by anyone who may not find
  private customers). A reminder goes by email or by
  one-tap WhatsApp (`wa.me`), and each is logged with who sent it. The daily
  run (`/api/cron/pricing-alerts`, recorded as `payment-reminders`) emails
  the reminder due that day once per stage. A private customer is listed
  only for someone who may find private customers, is named as "Private
  client P-…" for anyone who may not see them, is contacted only through the
  private-customer guard, and gets automatic reminders only when the MD has
  switched reminders on for them.
- **Reworks (comebacks).** A rework is opened from the finished job on the
  same vehicle and the two are linked both ways; if the original is not
  fully paid, the MD is told. Only the MD decides whether it is free or
  charged (`workshop.rework.decide`, the MD's alone). A free rework needs no
  customer approval: once its estimate is approved, the MD or the Front Desk
  starts the work with one press, nothing is charged and nothing is sent to
  the customer (`estimate.customer_approval_not_needed` in the history). Its
  invoice comes out at no charge.

### Purchase Requests, cost prices and profit (Phase 5, Stage 6)

- **A Purchase Request** is cash for a part bought outside or an outside
  job, raised on the job from an approved estimate line (*Purchases and
  costs*, `/workshop/job-cards/[id]/purchases`) by the front desk
  (`procurement.epr.request`). Raising one locks that line's selling price.
  A job continued without the customer (by phone or in person, the MD's
  instruction, a payment) counts as gone ahead; it is never called the
  customer's approval. Before the go-ahead, the MD or the Front Desk can still
  raise one (`procurement.epr.override`, row 19): a one-line warning, with the
  reason if they give one, kept on the MD's page of skipped steps. The MD still
  approves the cash. While it is open, a job in progress reads
  *Awaiting parts*.
- **The MD approves** (`procurement.epr.approve`, the MD's alone). Where
  *Finance reviews Purchase Requests* is switched on, Accounts reviews first
  (`procurement.epr.review`).
- **The cash** is given by the front desk or Accounts
  (`procurement.epr.disburse`), naming who collected it; the *Purchase
  Slip* prints for signatures (`/print/purchase-requests/[id]`). The
  purchase is retired with what was actually spent, the change brought back
  and a photo of the receipt. A cost above the cash given waits for the MD
  (`procurement.epr.excess_approve`).
- **Cost prices** on estimate lines (`workshop.cost.view`) are staff only:
  a line bought through a Purchase Request takes its cost from the
  purchase. Customers never see a cost, a purchase or a Purchase Request.
- **Profit is the MD's alone** (`finance.profit.view`): the expected and
  actual profit on a request, the reconciliation and profit on a job
  (`/workshop/job-cards/[id]/reconciliation`), and *Profit and cash*
  (`/workshop/profit`): profit per job, vehicle, customer and month, the
  daily cash summary and the cash still out with each person, on screen, in
  Excel and as a PDF. The Front Desk never sees profit; a technician sees no
  money, no Purchase Request and no cost.
- The list (`/workshop/purchase-requests`, a card on the Workshop hub for
  those who work them) and the profit lists page at 25 or 50 with a search;
  a private customer is named as "Private client P-…" for anyone who may
  not see them. The old outside-purchase addresses open the new pages.

### Continuing a job without the customer's approval

The MD and the Administrator can continue a job without waiting for the
customer, in one tap ("Continue without the customer" on the job), while the
job waits for the customer's answer (the estimate sent or not yet). They choose
one of two; a note is optional:

- **Customer agreed by phone or in person.** A staff-recorded approval of the
  total on the screen (the shown-total check). It is shown as "Customer agreed
  by phone or in person, recorded by" the colleague, and the job is never
  charged above that total without a new approval.
- **MD's instruction.** Not a customer approval: no approved price is stored,
  so there is no price limit. Any approval link still open stops working. The
  invoice is not issued by itself: **Prepare the invoice** (on the job, and
  from the release page) starts from the estimate and lets them change the
  lines, quantities and prices to the work done, with the discount and VAT by
  the usual rules, or **Use the estimate as it is** in one tap. The number is
  given only at issue; after it, a change is a credit note. The estimate as it
  stood before the first change is kept and printable as "Original estimate".
  A charged rework may continue this way before its work starts; a free or
  undecided rework may not.

Who, when and which choice are in the job's history. The MD sees a small
**No customer approval** tag on such jobs (on the job page always, in the job
list on open jobs only); it is information only, never a block, and the
customer never sees it. It goes once the customer approves. Jobs whose
customer step was skipped before this keep their history and show the tag.

The permission is `workshop.job.continue_without_approval`: the MD always
holds it, the Administrator by default, and the MD switches it on or off for
each role on the Roles page ("Continue a job without the customer"), each
change recorded. Only the MD sees and uses that switch
(`admin.approval_switches.set`, the MD's alone): the Administrator and the
Organisation Administrator, who may manage the rest of the Roles page, cannot
change it, not by a forged request and not with the key added to their role.
A role that works on the vehicle (Technician, QC, PDI,
store) never holds it, on screen or by a forged request. Running a job alone
(`workshop.job.run_alone`) no longer moves a job past the customer's answer:
the status form sends people to this control. Others who take the customer's
answer keep the "Customer approved by phone or WhatsApp" form.

### A payment while the estimate waits for the customer

A payment is never the customer's approval. Where a deposit is required and
the payments received (after refunds, all of them, counted under the job's
lock) now cover it in full, on the estimate and deposit as they were sent, the
job starts by itself. It reads "Started on a payment: ₦X received, recorded by"
the colleague, everywhere, and the price the customer was sent stays the limit.
A smaller payment, a payment where no deposit is required, or one after the
estimate or its deposit changed is recorded only: the job keeps waiting, no
price is kept and no one is told it was approved. The MD and the Administrator
are then offered **Continue the job** (above); Accounts and others see
"Payment recorded. The job is still waiting for the customer." A refund later
does not stop a job that started. Jobs recorded this way before keep their
record and read with the new words.

### Preparing and issuing invoices

`workshop.invoice.prepare_issue`: the MD always holds it; Accounts, the Manager
and the Administrator by default (who issued invoices before), and any role the
organisation had given "Record payments" or "Approve close" on the Roles page
(scripts/predeploy/0034, once, on the deploy that adds the switch). The MD
switches it on or off for each role on the Roles page ("Prepare and issue
invoices", beside "Continue a job without the customer"), with the same rules:
the MD's alone (`admin.approval_switches.set`), a compare-and-set on the list,
each change in the history, never a role that works on the vehicle, and never
given through the role editor. It sits on top of handling the job's money
(`workshop.payment.record` or `workshop.close.approve`), which is unchanged; the
switch lists only the roles that handle money. A person switched off does not
see Prepare the invoice or Issue invoice, and the server refuses them on every
route that issues one: Issue invoice, Prepare the invoice (save and issue),
Use the estimate as it is (job and release pages), check-out, a close and its
decision, and leaving on credit. The MD always may, so a release by the MD
never waits for anyone else.

The invoice a step issues by itself (completing the work on an agreed price, or
the MD's rework decision on finished work) follows the same switch:

- switched on (the MD always): issued in that person's name, and emailed;
- a role the switch is not for (it does not handle the job's money, such as a
  supervisor completing the work): issued and emailed, and every copy says
  "Issued automatically when the job was completed" (or "when the rework was
  decided"), never as that person's act;
- a money role the MD switched off: the step is saved, nothing is issued or
  emailed, and the job shows **Invoice waiting**, on the job and on the
  to-do list of the MD and of everyone switched on, until one of them issues
  it. The vehicle still never leaves without its invoice.

### Direct invoice

The MD and the Administrator can invoice a customer without the job card
steps: **Direct invoice** (first among the dashboard shortcuts, and on the
Workshop page) opens `/workshop/invoices/new`. They choose the customer (the
same search and private-customer masking as a Job Card) and one of the
customer's vehicles, write the items (Part, Labour or External, with the
quantity and the price), and tap **Issue the invoice**. There is no check-in,
inspection, QC or release.

- It uses the same invoice numbers, the same payments (bank transfer, cash),
  part payments, refunds and credit notes, the same Owed list, reminders and
  history as every job. On the job page it reads **Direct invoice**, with the
  invoice number first.
- Due date: a company on credit gets its payment terms; everyone else is due on
  the day it is issued, so an unpaid one is on Owed and in the reminders.
- Credit limit: never a block. If the invoice takes a company over its limit,
  the page says so before it is issued and asks for a tick; the invoice is
  issued, the history records it, and it counts in the limit at the next
  vehicle release.
- If the vehicle has an open job, the page says so with a link. The direct
  invoice never closes, releases or changes that job.
- It counts in sales, Owed, profit, the customer's history and the Client
  Portal (shown there as an invoice, not as a visit). It is never counted in
  custody, the vehicles in the workshop, the tracker, technicians' lists and
  performance, turnaround, QC, visit counts, the "No customer approval" tag or
  the automatic "your car is ready" messages.
- Exports and lists: the Job Cards and Estimates exports leave it out (it is no
  job in the workshop); the Invoices export lists it with "Direct invoice"
  under Kind. The Job Card list, the vehicle's history and a fleet's jobs show
  it marked "Direct invoice" (the fleet's and the vehicle's by its invoice
  number); a fleet counts it in spend and what is owed, never as a job or a
  visit. Enyo never learns estimates or turnaround from it, and it is not an
  approval in the decisions insight.
- Profit and cash (Stage 6, the MD only): profit by job lists it under its
  invoice number, marked "Direct invoice", and profit by vehicle, customer and
  month count it. Its lines have no cost price unless one is entered; a part
  bought outside for it is a Purchase Request like on any job (raised by the
  Front Desk, approved by the MD, cash given, retired), even though the
  direct invoice is closed, and its cost is the cash given until it is
  retired. The daily cash reads "Payment on direct invoice INV-…" and the
  cash for its purchases; what the collector still holds is in cash
  outstanding. The Purchases page, the request, the Purchase Slip and the
  messages name it by its invoice number.
- A ₦0 invoice asks for a tick first. Two taps on Issue (or the page sent
  twice) make one invoice. A mistake is put right with a full credit note.
- A discount follows the usual rule: above the organisation's percentage it is
  the MD's.

The permission is `workshop.invoice.direct`: the MD always holds it, the
Administrator by default, and the MD switches it on or off for each role on
the Roles page ("Direct invoice"), each change recorded. A role that works on
the vehicle (Technician, QC, PDI, store) never holds it, on screen or by a
forged request. It is its own switch: "Prepare and issue invoices" (above) is
for the job's invoice and does not change it, and a role need not handle a
job's money to be given it. All three switches on the Roles page (this one, "Prepare and
issue invoices" and "Continue a job without the customer") are the MD's alone
(`admin.approval_switches.set`): the Administrator, who manages roles, cannot
change them.

### Flexible but documented: warnings, skipped steps and the MD's page (Phase 5)

Staff are warned, not blocked, and what they do is recorded. Only these are
refused: money that would be recorded wrongly, one customer seeing another's
details, someone doing what their role does not allow, and changing history or
issued invoices.

- **One tap to continue.** A warning is one line on the page with one button to
  go on; the page keeps what was typed. A warning gone past is never shown again
  on the same job. Each is recorded (`step.skipped`) with who, when, what it
  said and the reason if one was given. The warnings: a customer with the same
  name, a second open job card on a vehicle, an estimate before the supervisor
  approved, a required check-in tick not ticked, the quality check not finished
  or an item Not OK, a payment over the balance, and a company over its credit
  limit.
- **Quality check (row 16).** With the check unfinished or an item Not OK, only
  the MD releases the car, with a short reason. The job card print and the
  release list exactly what was not checked and what was Not OK; nothing says it
  passed.
- **Release (row 27).** Release is the MD's. On *Who may release cars*
  (`/workshop/release-right`) he gives the right to one named person for the
  days he is away and takes it back at any time; it covers an ordinary release
  only (a car with the check not passed, less paid than the rule asks or over a
  credit limit waits for him). "Owner collected" is one tap, with no name to
  type.
- **Closing or cancelling (row 28).** The MD does it alone, and the history says
  "Done by the MD alone" (`job_card.md_alone`). Everyone else still needs a
  second person.
- **Advances and credit (rows 17 and 18).** A payment can be taken from check-in.
  Until the estimate goes ahead (the customer's approval, continued on the MD's
  instruction, a direct invoice or an issued invoice), money on a job is an
  **advance held for this job**: it counts towards that job and can be refunded,
  but is never used elsewhere (the server refuses). Money over the total of a
  job whose price is settled is the **customer's credit**. A payment over the
  balance is a one-tap warning naming the extra. The credit shows on the job,
  the customer's page, the Client Portal and *Owed and overdue* ("Held for
  customers"), and can be used on another job of the same customer
  ("Customer's credit", recorded on both jobs) or refunded. Credit and
  advances are never sales or profit, and credit moved between jobs is never
  counted as money in or out: takings, collections, cash, postings, branch
  totals, Enyo's figures and the money alerts leave it out
  (`tests/money-by-date-readers.test.ts` lists every place that adds up
  payments or refunds by date).
- **Direct invoice and no-plate vehicles (rows 20 and 21).** The direct invoice
  adds a vehicle in place (the make, the model or the plate is enough). A
  vehicle with no plate, typed or imported, gets the system number; the number
  is searched, printed on the job card and its check-in record, and used in
  messages and payment references wherever there is no plate. Search finds a
  customer or a car by name, phone, plate, company, system number or job number.
- **Purchase before the go-ahead (row 19, Stage 6).** The MD or the Front Desk
  can raise a Purchase Request before the customer's go-ahead: one line of
  warning, an optional reason, recorded on the MD's page. The MD still approves
  the cash; a job continued without the customer counts as gone ahead.
- **A car changes owner (extra A).** "Sold? Move it to the new owner" on the
  vehicle page (`workshop.customer.manage`) moves the car only: the previous
  owner's jobs, invoices, payments and warranties stay theirs, and the new owner
  never sees them. Each customer sees the car on their own records as they knew
  it: the seller keeps the plate and details it had when sold, whatever it is
  given later (kept on the change, `vehicle_owner_changes`). A car sold by or
  to a private customer stays private, so a private seller's old records never
  show its plate; staff who may not see private customers see the system number
  in lists ("This car keeps its system number because an earlier owner was
  private" on its page). The new owner's own papers, messages and Client Portal
  still show their real plate and name. The new owner's copy of their data
  holds the car's reminders and gate exits only from the day it became theirs.
- **Skipped steps** (`/workshop/skipped`, the MD only, a card on the Workshop
  hub) lists every warning gone past, every job that went ahead without the
  customer's approval, every job started on a payment and what the MD did
  alone: who, when and which job, newest first, 25 or 50 to a page. It is read
  only, and nothing on it stops the work.

### Bringing records in and taking them out

*Data Exchange* (the MD's) opens with "Moving from Zoho": customers, vehicles, past
invoices and past jobs, in the order they load. Every import card ends the
same way, on desktop and phone: the **Import** button and **Excel template**
side by side on one row, in the same place on each card. Each file is checked and
previewed before anything is saved, and a finished import can be undone. In
this edition the person who prepared an import may approve it themselves
(they hold `workshop.job.run_alone`); it is recorded as
`separation_of_duties.waived`. Customers, vehicles, Job Cards, estimates and
invoices export to Excel from the same page.

### Private customers (VIPs) and vehicles with no plate

A customer can be marked **private**. The tick appears only for people who hold
`customer.private.view` (the MD and the Administrator). A private customer is
numbered in their organisation, with no gaps: **P-0007**.

| Who | What they see of a private customer |
| --- | --- |
| MD (`customer.private.view` and `customer.private.find`) | Everything: name, phone, address, plate and VIN; finds them in search, exports, analytics lists, bulk documents and the mail recipient and record pickers, the Job Card customer picker and the vehicle Owner field; switches private reminders on or off. |
| Administrator (`customer.private.view`) | Name, phone, address, plate and VIN when opening the customer or one of their records; does not find them in search, exports, analytics lists, bulk documents or the mail recipient and record pickers, the Job Card customer picker and the vehicle Owner field. |
| Everyone else | "Private client P-0007" instead of the name, the workshop number instead of the plate. Phone, email, address and VIN are not shown anywhere: no screen, print page, link, export, search result, notification, audit line or assistant answer. |

- The masking is done where each screen gets its data (the display getters), and it fails closed: a record that does not say whether it is private is not shown.
- Staff-facing stored text (notifications, history, audit labels) always uses the private label, whoever reads it later. Messages to the customer use their real name.
- A private customer keeps their Client Portal (the account, the welcome email and sign-in work as for anyone, and they see their own name there). They are never in a broadcast. Service reminders go to them only when the MD switches private reminders on for that customer.
- Marking a customer private changes who on the staff side sees them and marks their vehicles private. It does not change their portal access.

**Vehicles with no plate** get the organisation's own number, from 1 and with no
gap, such as **DPX-V-0012**. The prefix is a setting of the MD (Organisation, Vehicle
numbers). A private customer's vehicles always get a number. The plate can be added
later; the number stays. Every screen, print page, export and the Client Portal
write a vehicle's plate through one helper, `vehicleRef`, which shows the plate, or
the workshop number when there is no plate (or the vehicle is private to the viewer).
Exports keep the "Plate" column and add "Workshop number".

**Quick check-in** (`/workshop/walk-in`) takes the customer (Individual or Fleet), the
vehicle (or "no plate") and the complaints on one screen and opens the Job Card. It needs
`workshop.customer.manage` and `workshop.job_card.create` (the MD, the Administrator and
the receptionist; a technician does not see it). If the Job Card step fails, the customer
and the vehicle stay saved and the message says so.

### Terms and Conditions, and the check-in tick boxes (Organisation → Documents)

**Organisation → Documents** (`/organisation/documents`) holds what every customer
document prints at its foot: the numbered **Terms and Conditions**, the **Notes**,
the **Tagline** and the **Closing message**, and the **check-in tick boxes** (the
wording of each box, and whether it is required before a check-in can be saved).

| Who | Organisation → Documents |
| --- | --- |
| MD (`documents.settings.manage`) | Opens the page and edits everything on it. |
| Administrator (`documents.settings.view`) | Opens the page and reads it ("Only the MD can change these"); the menu's Organisation entry leads there. No edit form, and a save sent by hand is refused by the server. |
| Everyone else | Does not see it; a pasted link says "You don't have access to this page". |

- Every save makes a new numbered **version** (who saved it, when, and what changed),
  listed under History. Editing the Terms and the tick boxes share one number.
- Each document is stamped with the version in force when it is issued: the Job Order
  when the check-in is first saved, the estimate when it is sent to the customer, the
  invoice when it is issued, each receipt when the payment is recorded. A reprint, a PDF,
  an email, the WhatsApp `/d/` link and the Client Portal copy show that version, never a
  later one. Documents issued before the Terms existed have no version and print none.
- Estimates and invoices (and their emails, and the Client Portal approval screens) say
  "By approving you agree to our Terms and Conditions." with the Terms underneath. When
  the customer approves (by the link, in the Client Portal, by a deposit, or recorded by a
  colleague after a call or WhatsApp message), the approval notes the Terms version.
- **Tick boxes** are read to the customer at check-in (the Job Order and the quick check-in)
  and ticked with them present; each tick keeps who ticked it, when and the exact wording
  as it stood. A required box must be ticked before the check-in can be saved: the server
  checks it, whatever the form sent. The customer can also tick a box not ticked yet on
  that job in the Client Portal. The ticks print on the Job Order with who and when (a
  private customer's own name only for staff who may see it).

## Branches have a kind, and the plant is its own branch

Every branch is one kind of place (`apps/portal/lib/branch-types.ts`):
**Workshop** (job cards, vehicle services and the parts store), **Assembly
plant** (kits, the line, quality, PDI, the yard), **Vehicle sales**, **Head
office** or **Warehouse**. D'Phoenix Autocare's set-up is one workshop (the
*Victoria Island Workshop*); the assembly plant is switched off in this
edition. A company with a workshop inside its plant opens two branches.

What this means for access:

- **Plant pages only ever show assembly-plant branches.** A branch-scoped
  person (PDI Inspector, Kit Inspector, Quality Supervisor, Plant Manager)
  sees their own plant. An organisation-wide person sees every plant, or the
  one their branch lens points at. A person with plant rights but no plant
  branch in reach (a branch administrator of the workshop, say) sees an
  explanation, never another branch's records; an administrator looking at
  the workshop through the lens is told the plant is elsewhere and switches
  with one tap.
- **Workshop work anchors only on workshop branches.** A department named
  "Workshop" on an assembly plant never takes job cards; parts, opening stock
  and invoice history load only into a branch that keeps a store (workshop or
  warehouse).
- **Registering a vehicle or recording a shipment** needs an assembly plant in
  reach; with one plant in reach, it is chosen for you (a tablet in the plant
  never asks).
- **A branch holding records of its kind keeps that kind.** The kind can be
  changed under Branches only while no job cards (for a workshop) or kits,
  vehicles and PDIs (for a plant) live there; otherwise open the new place as
  its own branch. The deploy opens the plant branch for an organisation that
  has plant records but no plant yet, and moves those records and the
  plant-only staff onto it (postdeploy 0011, audited). Anything that lands on
  a workshop later is moved from the Branches page, all together and audited.
- **The plant's departments** are created with the branch: Kit receiving &
  plant store, Production (the line), Quality (QC and QA audit), PDI, Yard &
  dispatch, Plant maintenance. Plant roles are the existing ones — Plant
  Manager, PDI Supervisor, PDI Inspector, Quality Supervisor, Kit Inspector —
  scoped to the plant branch — joined by the line roles below; yard roles
  arrive with the yard (D4).

### The line (D3)

Four permissions and four roles, all scoped to the plant branch:

| Permission | What it allows | Roles |
| --- | --- | --- |
| `plant.line.operate` | Start a build, record checks, finish a station, raise and rework defects | Line Operator, Production Supervisor, Quality Supervisor, Plant Manager |
| `plant.quality.gate` | Verify or reopen a reworked defect; pass the final gate | QC Inspector, Quality Supervisor, Plant Manager |
| `plant.qa.audit` | Start, score and finish a QA audit | QA Auditor, Quality Supervisor, Plant Manager |
| `plant.route.manage` | Save a new version of a route | Production Supervisor, Plant Manager |

Separation of duties the code enforces, whatever the role: a defect is never
verified by the person who reworked it; the gate is never passed by the
person who recorded its checks; a vehicle never passes the gate with an open
A- or B-defect or an unfinished station; a failed QA audit reverses the gate.
Reworked defects and recorded gates appear under **Approvals → Plant** for
the people who can act on them. All of these are refused while Enyo is
assisting (`refuseDuringAssist`).

### Job card history (P4)

Importing past job cards needs the Data Exchange permissions like every
import; approval is a **Workshop manager or an administrator**
(`workshop.close.approve`). The branch chosen is a **workshop** (never the
assembly plant). The technician's name on a past job card is seen by staff
on the vehicle's workshop page only — never on the customer's page or in the
customer portal. A past job card can be marked *attended to* or its vehicle's
tracking stopped by the people who may manage customers in the workshop
(`workshop.customer.manage`), checked against the vehicle's branch.

### Open job cards at the cut-over (P5)

Approval is a **Workshop manager or an administrator**; **Finance** then
confirms the opening payments (the same sign-off as opening stock and
invoice history). The loader writes the job cards directly in the chosen
workshop branch (never the assembly plant) with the approving person as the
record's creator; it sends no email or notification. Technician and
supervisor are matched to active staff of the organisation by employee ID or
name and otherwise left unset. Undo may bin a job card with a payment only
when the payment came in with the import and nothing has been recorded on
the job card since — the desk's own delete still refuses any job card with a
payment.

### Staff from a staff list (P7)

The file is run by the IT Administrator (`dataexchange.import.run`) and
approved by an **Organisation Administrator** (`dataexchange.import.approve`
with `admin.users.manage` for the **whole organisation** — a Branch
Administrator, who manages one branch's people, can neither approve, undo
nor send the invitations of a file that reaches every branch; the server
refuses and the button is not shown). **No administrator role is ever given
by a file** — by name or by slug — nor any platform role. The accounts come
in switched off with an unusable password; nothing is emailed at load.
**Send the invitations** (an administrator of the whole organisation:
Organisation or IT Administrator) switches each waiting account on and sends
the welcome with a one-time set-password link — no password is ever sent or
seen; each person once, compare-and-set, audited `user.invited`. An address
with an account in another organisation is refused (never taken over).
Undo bins only accounts never invited or used; the bin never holds a
password, a session or a link (governance inventory: `recycleBin:
'IMPORT_UNDO'`).

### Open services and bookings at the cut-over (P6b)

Approval is a **Workshop manager or an administrator**, as for the open job
cards. The loader writes the services directly in the chosen workshop
branch (never the assembly plant), with the approving person as the
record's creator, and sends no email or notification. Staff are matched to
active colleagues of the organisation by employee ID or name, and otherwise
left unset. Checking a booking in is the front desk's own step
(`workshop.job_card.create` for that branch), exactly as for any booking.
Undo bins a service only when nothing has been recorded on it since the
import — no audited step, no payment, parts request, inspection or estimate.

### Warranties and open claims at the cut-over (P6)

Approval is **the Warranty HOD or a Branch Manager** (`warranty.claim.approve`
on top of `dataexchange.import.approve`, which the Warranty HOD now holds for
exactly this: no other import needs a right the HOD has). Both imports are
organisation-wide and read only the organisation's own customers, vehicles,
parts, policies and warranties. The person who ran the import is recorded as
each warranty's registration and the approver as its verification — the
desk's two-person rule, kept — so the two can never be the same person (the
platform administrator excepted, and recorded). Claims are created by the
person who ran the import, so they cannot approve them afterwards; the steps
taken before EJO name nobody in EJO. Nothing is emailed or notified. Undo
(the same two rights) bins only what nobody has used since; it is the only
way a warranty or a claim reaches the Recycle bin (governance inventory:
`recycleBin: 'IMPORT_UNDO'`), and restoring needs the Recycle bin right as
for anything else.

### The plant's records at the cut-over (P8)

Approval is **the Plant Manager or an administrator** (`plant.kit.release`
on top of `dataexchange.import.approve`, which the Plant Manager now holds
for exactly this, scoped to the plant branch: no other import needs a right
the Plant Manager has). The four imports — shipments, plant vehicles, kits,
kit issues — load only into an **assembly plant** branch, and read only that
plant's shipments and kits and the organisation's own plant vehicles and
people. Checks done before EJO name nobody in EJO (no inspector is recorded
as having answered them, and no one as passing the gate), so the desk's
separation of duties starts clean from the first decision taken in EJO.
Nothing is emailed or notified. Undo (the same two rights) bins only what
nobody has used since and nothing hangs on; it is the only way a plant
record reaches the Recycle bin (governance inventory: `recycleBin:
'IMPORT_UNDO'`), and restoring needs the Recycle bin right as for anything
else.

### Postings for SAP (C1a)

Switched off in this edition (no SAP link).

### Updates from an edited export (P10)

Preparing needs `dataexchange.import.run`; approving needs
`dataexchange.import.approve` and the list's own right — `crm.manage` for
customers and vehicles, `store.parts.manage` for parts and suppliers — as
for any import of that list. Rows are matched only by EJO record, fenced to
the organisation (parts to the import's branch): a file can never reach
another organisation's or another branch's records. Each change is audited
on the record with its from and to; undo needs the same rights.

### The cut-over checklist (P9)

Anyone with a Data Exchange right (`dataexchange.import.run` or
`.approve`) sees every branch's checklist in their organisation. Marking a
step not needed, signing a branch off as cut over and reopening it need
`dataexchange.import.approve` **at that branch** (the Manager at a
workshop, the Plant Manager at the plant, an administrator anywhere), a
reason for every mark but the sign-off, and are refused during an assisted
session. Each is an audit entry, never edited; the sign-off is refused
while any step is unsettled.

### The plant demo (P3)

Loading or removing the demo records needs `admin.structure.manage` (an
administrator), typed words to confirm, and is refused during an assisted
session; both are audited. The 13 demo people on the plant carry role
names only (the plant is off in the D'Phoenix edition).

### The demo people (D1)

One sign-in for every role of the edition — seven at Headquarters (no
branch, so organisation-wide), twelve at the Victoria Island Workshop — and
two customer-portal sign-ins (`docs/DPHOENIX_DEMO.md`, generated from
`apps/portal/lib/demo/people.ts`), each named by their role. They live in
their own organisation, `dphoenix-demo` (`apps/portal/lib/demo/organisation.ts`),
never in the real one. What keeps them safe:

- **Only a demo organisation** (`organisations.isDemo`) ever gets them, and
  the real organisation (`dphoenix-autocare`) never; a demo person found
  anywhere else is switched off and signed out on the next run, never
  deleted.
- **No password in code.** The accounts exist only while
  `DEMO_STAFF_PASSWORD` (8+ characters) is set in the environment; nothing
  is printed. A password already set is never changed, and an account an
  administrator switched off stays off, unless `RESET_DEMO_PASSWORDS=yes`
  is set for one run (which also signs those accounts out).
- **Nothing is emailed:** every address is on `demo.dphoenix.example`, a
  reserved name; company contacts are on example.com.
- **The rules hold for them as for anyone:** a demo technician works only
  on their jobs; the calendar user sees nothing of the workshop
  (`e2e/demo-people.spec.ts`).
- Every run is audited (`demo.people_loaded`); making the accounts is a
  deploy-time or terminal step (`npm run demo:people`, `npm run demo:reset`)
  or the platform team's button (IT control room → Demo organisation).

### The workshop demo (D2)

Seven months of the Victoria Island Workshop (docs/DPHOENIX_DEMO.md), loaded
only into the demo organisation, by the build the first time and by
`npm run demo:reset` after. Every record it makes is written as the demo
people and obeys the same rules the actions enforce (the tests in
`apps/portal/tests/workshop-demo.test.ts` check them: the customer's answer
and an individual's deposit before work, VAT fixed at the Manager's
approval, a discount above the limit approved by the Manager, an individual
paid in full before closing, a fleet on credit leaving only with its
invoice, refunds only after a cancellation). Every record is listed in
`demo_records`, so removing the demo deletes exactly those — a person's own
records are never touched. The load and the removal are audited
(`demo.workshop_loaded`); the demo's own audit entries are removed with it
under the trail's recorded maintenance switch, in one transaction, so a
reload never doubles a history.

### The role tour and its proofs (D4)

`docs/DPHOENIX_DEMO.md` gives each demo sign-in a first view, three clicks
and what it **must not** do; it is generated from
`apps/portal/lib/demo/tour.ts` (`npm run demo:tour-doc`). The promises are
checked twice: `tests/demo-tour.test.ts` runs each against the
authorization catalogue (a must-not page is refused by the person's roles, a
protected click is granted — using the same page list as the role matrix,
`lib/authz/page-areas.ts`), and `e2e/demo-tour.spec.ts` signs in as every
demo person and proves it in the browser, plus the fences on real demo
records and the reset refusing a hosted database.

### The demo every day, and the console (D3)

- **The daily pulse** writes as the demo people, only into an organisation
  marked as a demo with its workshop demo loaded, once per Lagos day
  (a unique marker claimed first, inside one transaction), and never money,
  stock, warranty, the plant or an email. Each record is listed in
  `demo_records` and goes with a reset. Audited (`demo.pulse`).
- **The console** (IT control room → Demo organisation) is the **platform
  team's only** (the Master Administrator): an organisation's
  Administrator and the IT Administrator never see it, and every action
  checks again on the server. Typed words confirm each change, it is
  refused during an assisted session, and it is audited
  (`demo.refreshed`, `demo.removed`, `demo.organisation_marked` /
  `_unmarked`). Unmarking switches the organisation's demo sign-ins off at
  once; a person's own records are never touched by a refresh or removal.

## The walkthrough

| Role | What this role does | What they see (menu · dashboard) | What they approve | What they never see |
|---|---|---|---|---|
| **Front Desk (Receptionist)** | Registers customers and vehicles, opens Job Cards and Vehicle Services, tells customers about approved estimates, asks for jobs to be closed, receives visitors. | Dashboard, Workshop, Customers, Security (visitors desk), Scheduling, Notifications. My numbers: *Ready for collection*, *Opened by me this month*. Action items: notify customer, check vehicle out. | Nothing (requests closes and cancellations). | Store costs, approvals, analytics, administration. |
| **Technician** | Accepts or turns down jobs assigned to them, inspects, writes the estimate, raises parts requests, drives road tests. | Dashboard, Workshop, Inventory (catalogue and stock only), My exit passes, My visitors, Notifications. My numbers: *My jobs in progress*, *Completed this month*, *Average time per job*, *My parts requests open*. A *My jobs* list. Action items: new assignments, approved road test they drive, their approved exit pass. | Nothing. | Gate registers (visitors, incidents, register, vehicles leaving), goods receipts, pricing and delivery costs, Approvals, analytics. |
| **Workshop Supervisor** | Accepts supervising a job, assigns the technician, checks and approves the estimate, marks work ready for collection. | Dashboard, Approvals, Workshop, Customers (read), Inventory (catalogue), My exit passes, My visitors, Notifications. My numbers: *Jobs I supervise*, plus the technician tiles (supervisors can also do the work). *My jobs* list. Action items: review a job, assign a technician, approve the estimate, mark ready. | Jobs assigned to them for supervision, and the estimates on those jobs. | Store costs, the gate, other supervisors' jobs in the activity feed. |
| **Workshop Manager** | The branch manager: final approval of estimates, closing and cancelling jobs, parts requests (first approval), outside purchases, warranty claims, exit passes, road tests, contractor passes. | Dashboard, Approvals, Workshop, Customers, Inventory, Warranty, My exit passes, My visitors (plus Road tests and Contractors tabs), Scheduling, Business Analytics, Notifications. My numbers: *Jobs in the workshop*, *Closed this month*. Approvals banner with the count. | Everything above for their branch. | The gate's registers (visitors, incidents, vehicles inside, people out). Opening jobs or recording payments. |
| **Finance Officer** | Records payments and refunds, reviews outside purchases, pays out cash once approved. | Dashboard, Approvals, Workshop (read), Inventory, My exit passes, My visitors, Business Analytics, Notifications. My numbers: *Payments I recorded this month*, *Outside purchases with Finance*. Activity: every payment, refund and outside purchase in the branch. | Outside purchases (review, then pay out). | The gate, approving purchases (the Manager does), administration. |
| **Store Manager** | Runs the store: parts, prices, stock levels, goods receipts, matching estimate parts, releasing parts. Authorises exit passes for the store team. | Dashboard, Approvals, Workshop (read), Inventory (all of it), My exit passes, My visitors, Deliveries, Notifications. My numbers: *Parts requests for the Store*, *Parts at or below reorder point*. | Parts requests (approve, reserve, release); exit passes for their department. | The gate registers, money, administration. |
| **Store Officer** | Records goods receipts, matches parts, approves, reserves and releases parts requests. | Same as the Store Manager, without exit-pass authorisation. | Parts requests (approve, reserve, release). | The gate registers, money, administration. |
| **Warranty HOD** | Registers and verifies warranties, approves claims, manages providers and policies. Authorises exit passes for the warranty team. Approves the warranties and open claims brought in at the cut-over (and only those imports). | Dashboard, Approvals, Workshop (read), Inventory (including goods receipts, to trace parts), Warranty, Data Exchange (warranty imports to approve), My exit passes, My visitors, Notifications. My numbers: *Warranties awaiting verification*, *Warranty claims open*. | Warranty verifications and claims, policy and provider removals, warranty and open-claim imports; exit passes for their department. | The gate, money, administration. |
| **Warranty Officer** | Registers warranties and prepares claims. | Like the Warranty HOD, without Approvals. | Nothing. | The gate, money, administration. |
| **Department Head** | Authorises exit passes for the people in their department. | Dashboard, Approvals, My exit passes, My visitors (plus Contractors: the passes they asked for or are responsible for), Scheduling, Notifications. | Exit passes (the Department Head step). | Workshop, Store, Warranty, the gate registers. |
| **Chief Security Officer** | Runs the Security desk and handles incidents. | Dashboard, Approvals, Security (the whole desk), Notifications. My numbers: *Visitors on site*, *Staff out on passes*, *Vehicles on road test*. Activity: all security records in the branch. | Incidents (assigns, closes, reopens). Exit passes only when they are someone's reporting manager. | Workshop, Store, money. |
| **Security Officer** | Works the gate: visitors, vehicles, deliveries, contractors, exit-pass times, incidents. | Dashboard, Security (the whole desk), Notifications. Same My numbers as the Chief. | Nothing. | Workshop records, Store costs, money. |
| **Calendar User** | Keeps their own calendar and books appointments and rooms. | Dashboard, My exit passes, My visitors, Scheduling, Notifications. My numbers: *My exit passes this month*. | Nothing. | Everything else. |
| **Scheduling Admin** | Manages rooms and aides, books on any calendar. | Dashboard, My exit passes, My visitors, Scheduling, Notifications. *Today's appointments* counts every calendar. | Nothing. | Everything else. |
| **Broadcaster** | Sends broadcasts to staff and customers. | Dashboard, My exit passes, My visitors, Notifications (with broadcasts). | Nothing. | Everything else. |
| **Branch Administrator** | Looks after one branch: people and their roles, and oversight of the branch. | Dashboard, Users, Workshop, Customers, Inventory, Warranty, Security, Scheduling, Business Analytics, Notifications — read-only oversight. | Nothing (gives roles). | Organisation set-up for other branches, the audit trail. |
| **Organisation Administrator** | Sets up the organisation for every branch; sees every module read-only, the audit trail and all analytics. | Every module, Administration, Audit Logs. Activity: everything in the organisation. | Nothing (does not approve money or open jobs). | Other organisations. |
| **Master Administrator** (platform team) | The platform owner and support staff. | Everything, in every organisation, plus Approvals (they may decide any step). | Any step. | — |

A person may hold several roles; they get what those roles allow together, the
union (see "Several roles on one person" above; `supermanager@e2e.test` holds Workshop Supervisor and Workshop Manager and
still may not give final approval to an estimate they approved as supervisor).

## Security for people who are not on the desk

"Someone who goes under Security should only see what is theirs." Anyone
without `security.view` (everyone except Security, the Chief Security Officer,
Reception and the administrators' read-only oversight) gets two entries in the
menu and exactly two Security tabs:

- **My exit passes** (`/security/exit-passes`). Request a pass for yourself,
  for yourself and colleagues, or for colleagues only (staff are picked from
  your own organisation; people not on the staff list are typed by name). The
  list shows the passes you asked for or are on, and, for approvers, the ones
  waiting for your decision. The server fences the people on a pass to your
  organisation, whatever id the browser sends.
- **My visitors** (`/security/my-visitors`). Read-only: visitors booked for
  you today or later, visitors on site now (with "At reception" once the
  front desk has received them) and the last 90 days. The list is filtered on
  the server by the signed-in person as host (`listMyVisits` in
  `lib/actions/security.ts`), never by an id in the address, and fenced to the
  person's organisation. The page says: "Expecting someone? Ask the front desk
  or Security to register them."

Booking a visitor is desk work: `preRegisterVisit` and `updateBooking` refuse
anyone without the reception or gate permission, and the host's choice of
person is fenced to the desk's own organisation. The host can open each of
their visits (the visit page shows them *Back to My visitors*, not the desk's
list) and may cancel a booking that has not arrived; check-in, reception,
extending a stay and check-out stay with the desk.

When the gate lets a visitor in, the host gets an email and a dashboard/bell
item *Your visitor has arrived — name*, which becomes *Your visitor is at
reception — name* when the front desk receives them. Both open the visit page,
which the host can read.

Extra tabs only appear when the job needs them: Deliveries for the Store
(`store.grn.record`), Road tests and Contractors for people who approve them
(`security.pass.approve`). A technician who drives a road test follows it on
the Job Card, so the Road tests tab is not shown to them.

`e2e/staff-security.spec.ts` checks this end to end: a technician sees exactly
the two tabs, the front desk books a visitor for them and Security lets
another one in, both appear in their My visitors and nowhere for a colleague,
and the gate's pages answer *Access denied*.

## Approvals

`/approvals` lists every decision waiting for the signed-in person, grouped by
area (Workshop, Store, Money, Warranty, Security), oldest first. It is built from
the same live list as the dashboard and the bell (`getDashboardNotifications`),
so an item disappears the moment it is decided. Each item opens the record,
where the decision is made and checked again on the server. The menu entry
shows for anyone holding an approving permission (`APPROVAL_PERMISSIONS` in
the catalogue) and carries a live count; the page itself is open to everyone
signed in because it only ever lists what is waiting for the viewer (an exit
pass can be routed to anyone who is a reporting manager).

What counts as a decision: estimates to review, approve or finally approve;
jobs to supervise; close and cancellation requests; parts requests (HOD and
Store approval); outside purchases (Finance review, Manager approval);
warranty verifications, claims and policy/provider removals; exit passes,
road tests and contractor passes. Releasing parts, paying out cash, notifying
customers and checking vehicles out are work, not decisions, so they stay on
the dashboard's *Needs your attention*.

## Customers' data requests (A4c1)

A customer may ask what the business holds about them (a copy they can take
elsewhere), or for it to be corrected, erased, or no longer used (Nigeria
Data Protection Act 2023). **Data requests** (`/data-requests`) is for the
people who hold `privacy.requests.manage`, across the organisation: the
**Organisation Administrator** and the **Customer Care Lead**. No one else —
no branch role, not IT — sees the page, the customer page's *Record a data
request*, the copy or the DR- numbers in search.

- **Four eyes.** One records the request; a *different* person confirms who
  is asking (and how, in words — EJO refuses anything that looks like an ID
  number, so none is ever stored). The rule is checked in the write itself.
  Before that, no copy is made and the request cannot be answered.
- **The copy** is a zip (README, a CSV per kind of record, data.json) made
  from the live records at the moment of download — nothing is stored — for
  a request for a copy, once identity is confirmed and until a week after it
  is answered. It leaves out the staff who handled each record, passwords and
  tokens, and internal keys. Each download is audited with its SHA-256, which
  the request keeps. Never during an assisted session.
- **Closing** says what was done, or why it was refused (the customer is
  told). A request for a copy is answered only after its copy was downloaded.
- **The target: 21 days** from the day received; the list shows the days
  left and turns red when past. The NDPA 2023 and GAID 2025 fix no number of
  days for answering a data subject — obligations without a stated time are
  met "timeously" (GAID art. 49(2)). 21 days is the Directive's own nearby
  figure (inaccuracy complaints "resolved within 21 days" in the audit
  schedule; 21 days to reply to the Commission, art. 39(8)) and is inside
  the one month other regimes allow. It is EJO's target, not a legal
  deadline; confirm it with your Data Protection Officer.

## Customer documents in bulk (A4c2)

**Data Exchange → Documents in bulk** (`/data-exchange/documents`) gives the
PDFs customers are sent — the estimate for a Job Card or a Vehicle Service,
and the inspection report — for one workshop and a period (at most 92 days),
as zips of up to 40 with an `index.csv`.

- **Who:** the documents carry names, addresses and amounts, so a person
  needs **both** `dataexchange.export.sensitive` and `dataexchange.export.run`
  **at that workshop**. The workshop is found inside their own organisation.
  Never during an assisted session; never cached.
- **What they are:** drawn at download by the same code that builds the copy
  emailed to the customer (`lib/pdf/document-props`), from the record as it
  stands now. An estimate changed since it was sent shows as it is today.
- **The trail:** each download is an audit entry on the branch
  (`data_exchange.documents_downloaded`) with the kind, the period, the part,
  every document's number, and the zip's SHA-256.

## Scheduled exports (A4c3)

A person who may export lists can repeat **one of their own exports** every
day, on a day of the week, or on a day of the month (1–28): open the export →
**Repeat this export**. Their schedules are listed on the Exports page, where
they pause, resume or end them.

- **What a schedule keeps:** the list, the format and the filters — never
  data. One customer's records cannot be scheduled. At most 10 per person.
- **What happens when it is due:** the morning job records a fresh export
  (its own EXP- number) *for the owner* and emails them that it is ready.
  **Nothing is attached and nothing is stored**: the file is built when the
  owner downloads it, signed in, within their permissions at that moment —
  exactly as when they press Export.
- **Who:** a schedule is its owner's alone; nobody else sees or changes it.
  Each run first checks the owner is still an active account of the
  organisation and may still export that list (`dataexchange.export.run`,
  `.sensitive` for contact details or payments, and the list's own view
  permission). If not, the schedule **pauses itself and says why**.
- **Safe to run twice:** each schedule is claimed (its due day moved on)
  before its export is made, so a second run of the job makes nothing. A job
  that missed days makes one export, not one per missed day. A resumed
  schedule is due after today.
- **The trail:** scheduled, paused (by the owner or by the schedule), resumed
  and ended are audit entries; each export made carries its schedule. Ended
  schedules are kept, never deleted.
- **The job:** part of the morning job (`/api/cron/pricing-alerts`), and on
  its own at `/api/cron/export-schedules` — both need the scheduler's secret.
  No new infrastructure.

## Portal invitations for imported customers (B)

A loaded **customers import** shows who it can invite to the customer portal:
the customers it made who have an email on file, have portal access switched
on, have never signed in and have no portal account yet. Customers with no
email are counted and left out — they are reached by phone.

- **Who sends:** someone with `crm.manage` (front desk, managers,
  administrators) who can open the import. Never during an assisted session.
- **What is sent:** the same welcome as a customer registered at the front
  desk — a one-time link to set their own password (72 hours; after that,
  *Forgot password* works). No password is ever made, sent or seen by staff,
  and no staff name appears in the email.
- **Once each:** every customer is claimed before their email goes
  (compare-and-set on `portalInvitedAt`), 25 at a time with the progress
  shown, so a second press or a second person never writes to them twice. A
  new link after that is sent from the customer's own page.
- **The trail:** `customer.portal_invited` on each customer (with the import's
  number and whether the mail server accepted it), next to the welcome email's
  own entry and the email delivery log.
- **Undo:** an import whose customers have portal accounts is not undone
  under them (as before): the undo names them and stops.

## Which branch has which area

A branch is one kind of place, and some areas exist only on some kinds
(`apps/portal/lib/branch-types.ts`):

| Area | Exists on |
|---|---|
| Workshop (job cards, vehicle services) | a workshop |
| Warranty (the workshop's warranty desk) | a workshop |
| Inventory (the store) | a workshop or a warehouse |
| Assembly plant (kits, the line, QA, PDI, the yard) | an assembly plant |
| Everything else (customers, security, analytics, administration…) | every branch, or the organisation |

Three rules follow, and they hold together:

1. **Leadership oversees every branch.** An Executive or Organisation
   Administrator holds each area across the whole organisation, so they are
   offered Workshop, Inventory, Warranty and the Assembly plant whichever
   branch their profile is attached to — or none. A director is never
   "attached to the workshop only".
2. **Choosing one branch in the branch bar shows that branch's areas.**
   Looking at the plant alone, the menu and the dashboard offer the line and
   not Workshop, Inventory or Warranty; looking at the workshop alone, not the
   Assembly plant. *All branches* brings everything back. On a page of one of
   these areas the bar offers only the branches that have it: the plant is
   not a choice under Inventory, and the workshop is not a choice on the line.
   If the branch in view does not have the area, the page says so.
3. **People whose access is to their own branch are offered what their branch
   has.** A Branch Administrator's role covers every area a branch could
   have; at the plant they are offered the line and not Workshop, Inventory or
   Warranty, and at the workshop not the Assembly plant. The same goes for
   dashboard tiles and shortcuts.
   Opening such an area by a pasted link or an old bookmark shows a short
   notice in place of the page ("Assembly Plant has no Warranty"),
   with the way to the person's own area. It shows none of the area's records.

These rules decide what is *offered*. What anyone may *do* is still decided
by their permissions and the organisation and branch fences, unchanged.

Also in this pass:
- **Headquarters** (every branch side by side) opens only for people who hold
  business analytics across the organisation — the same rule as its menu
  entry. A branch manager typing the address is refused.
- **Imports load only into a branch the importer may use.** A Branch
  Administrator brings records into their own branch, not another.
- **The director's dashboard shows the plant**: vehicles on the line, in PDI
  and in the yard, kits waiting, and the station running furthest over its
  standard time — each figure opening its page.
- The demo's kit store keeper at the plant is a plant role (kit inspection),
  since the plant has no parts store.

## Access changes made in this pass (before → after, and why)

| Change | Before | After | Why |
|---|---|---|---|
| Workshop Manager: `security.view` removed | Full Security desk (gate dashboard, visitors, register, incidents, vehicles inside, people out) | *My exit passes*, plus the Road tests and Contractors tabs they approve | A manager approves passes; running the gate is Security's job. Approving still works: `security.pass.approve` is unchanged, and pass, permit and contractor pages open to the person deciding them. |
| Goods receipts (`/inventory/goods-receipts`, its detail and audit trail) | Anyone with `store.view` (technicians and supervisors included) | Anyone holding one of `store.parts.manage`, `store.grn.record`, `analytics.inventory.view`, `warranty.view` | Goods receipts show what the company paid suppliers. The Store, Finance, management and Warranty (which traces parts back to their receipts) need that; the workshop floor does not. |
| Recording a goods receipt (`/inventory/goods-receipts/new`) | Page opened for `store.view` (the button was hidden) | `store.grn.record` | The page is the form; people who cannot record a receipt are refused at the door. |
| Pricing Command Center (`/inventory/pricing`) and its server actions | `store.view` | The same four permissions as goods receipts | It shows delivery costs and margins. |
| Part detail page | Batches, serials, stock layers with cost, revenue and profit, the selling-price calculator and target margin editor for everyone with `store.view` | Shown only to the people above; others see stock on hand, fitment and warranty | Same reason. Links to goods receipts elsewhere (parts requests, deliveries) become plain reference numbers for people who cannot open them. |
| Editing a part (`/inventory/parts/[id]/edit`) | Page opened for `store.view` (saving was refused) | `store.parts.manage` | Refuse at the door rather than on save. |
| Activity feed: Workshop Supervisor | Every workshop event in the branch | Their own jobs and the records they act on | A supervisor runs the jobs given to them; the branch-wide feed was noise. The Workshop Manager keeps the whole area. |
| Dashboard quick action *Book a service* | Shown to anyone with `workshop.view` | Front desk only (`workshop.job_card.create`) | Booking is front-desk work; others were offered a form they cannot submit. |
| Dashboard *Today's appointments* | Every appointment in the branch, for anyone with a calendar | The person's own calendar; every calendar for the Scheduling Admin | It was counting other people's meetings. |
| Security tabs | Every tab shown to everyone; most led to Access denied | Only the tabs the person can open; one tab means no tab bar | "If I go under Security I should only see what I need." |
| My visitors (new) | A host could only reach a visit from an email link | `/security/my-visitors` and a menu entry for everyone off the desk | Staff see the visitors who came to see them, and nobody else's. |
| Changing a visitor booking (`updateBooking`) | The host or whoever booked it could change it | Security and Reception only | Visitors are booked at the desk; the host asks the desk. The edit page was already desk-only. |
| Road tests tab off the desk | Shown to everyone with `workshop.job_card.view` (technicians, supervisors) | Only to people who approve passes (`security.pass.approve`) | A technician follows a road test on the Job Card. The page itself is unchanged. |
| Contractors list for department heads | The whole organisation's contractor passes (department scope is not a branch filter) | The passes they asked for or are responsible for; the branch Manager and the desk still see all | They do not decide contractor passes; only the Manager does. |
| People on an exit pass, host of a visit | Any active user id was accepted | Only people in the requester's (or desk's) own organisation | Closes a cross-organisation id in a direct server-action call. |

No permission was widened. `role-matrix.spec.ts` reads the catalogue, so its
expectations follow these changes; the two goods-receipt/pricing rows now
list the four cost permissions. `inventory.spec.ts` now expects a technician
to be refused at `/inventory/goods-receipts/new`.

## Dashboards

Every dashboard has, in this order: the person's approvals banner (approvers
only), *My numbers this month* (`getMyNumbers` in `lib/actions/my-work.ts`),
*My jobs* (technicians and supervisors), quick actions, *Needs your attention*
and *What's new*. Each number is a count on indexed columns fenced to the
person's reach; the tiles shown depend on the permissions held, so a person
with two roles sees both sets.

## Enyo (the assistant)

Enyo answers **as the person asking**. Every tool it uses calls the module's
own authorised code (the same readers, `authorize` / `allows` / `reachWhere`
checks and organisation fences as the pages), so what Enyo can see for a role
is exactly what that role can see on the pages — never more. All tools are
offered for every question; a tool the person has no right to refuses on its
own, and Enyo says so kindly ("Not allowed: business figures are for Finance,
the Workshop Manager and administrators"). Enyo is never an authorisation
authority and never saves, sends, approves or pays: drafts open the normal page
pre-filled and the person presses the normal button.

| Role | What Enyo can tell them | What Enyo refuses |
|---|---|---|
| **Front Desk** | What is waiting for them, Job Cards and Vehicle Services in their branch (status, estimate, payments, balance, next step), customer profiles (Customers), vehicle histories, vehicles due a service; their calendar, passes and visitors; how-to steps for their pages. Prepares a pre-filled **Open Job Card** form. | Business figures, technician ranking, the Store (parts, prices, stock), warranty watch. |
| **Technician** | Their jobs and steps, Job Cards and Vehicle Services in their branch, vehicle histories (past complaints, diagnosis, work, findings, parts fitted), part prices and stock, service due, their calendar, passes and visitors. | Business figures, technician ranking, customer profiles (no Customers access), costs and margins, warranty watch. |
| **Workshop Supervisor** | As the technician, plus customer profiles (read). | Business figures, technician ranking, costs and margins. |
| **Workshop Manager** | Everything waiting for their decision, the branch's jobs, customers, business figures and technician ranking for the branch, warranty watch, stock alerts, costs and margins (inventory analytics). | Nothing in their branch; never another branch or organisation. |
| **Finance Officer** | Business figures (takings, revenue, profit) and technician ranking with labour billed, for their branch; jobs, payments and balances; part prices, costs and margins. | Customer profiles, warranty watch. |
| **Store Manager / Officer** | Stock alerts and pricing alerts, part prices, costs and margins, jobs (read), parts requests waiting on the Store. | Business figures, technician ranking, customer profiles, warranty watch. |
| **Warranty HOD / Officer** | Warranty watch (warranties ending, claims and deadlines), jobs (read), part prices and costs. | Business figures, technician ranking, customer profiles. |
| **Security, Department Head, Calendar User, Scheduling Admin, Broadcaster, Branch Assistant** | What is waiting for them, their calendar, their own exit passes and visitors (the Security desk: what the desk sees through search), and how-to steps for the pages they can open. | Workshop, Store, money, customers and warranty tools. |
| **Organisation Administrator** | Read-only oversight of everything the role sees (all branches), business figures, technician ranking, warranty watch, and the Enyo settings (`enyo.manage`). | Nothing outside their organisation. |

Also true for everyone:

- **Guide answers are filtered** by the same rule as the menu: a "how do I…"
  answer only links to pages the person can open; for anything else Enyo says
  it exists and who usually does it.
- **During an assisted session** Enyo works for the colleague being helped
  (read-only tools and drafts only). Earlier conversations of the colleague
  are not listed, and memory, deleting and settings refuse.
- **Conversations and remembered facts are personal**: only the person who
  had them can list, open, rename, rate or delete them. Questions are limited
  per person per minute (`ENYO_REQUESTS_PER_MINUTE`, default 20, counted in
  the database) and to 4,000 characters.

## Known gaps (left as they are)

- Reception holds `security.view`, so the front desk sees the whole Security
  desk, not only visitors. Narrowing it needs a separate reception permission
  for the visitor pages.
- The Chief Security Officer holds `security.pass.approve`, but the exit-pass
  head step goes to the requester's reporting manager or a department head
  (`HEAD_SLUGS` in `lib/actions/security.ts`), so in practice the Chief decides
  passes only as someone's reporting manager.
