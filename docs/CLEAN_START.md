# The clean start: empty the database, start fresh, no demo

This is the reference for the one-time clean start of the live system. The
short phone checklist is built from it. When it is done:

- The database holds only D'Phoenix Autocare, its workshop, departments and
  roles, and the platform account. Every old record is gone: the demo, every
  test customer, job card and document.
- The demo never comes back. Nothing makes, loads, refreshes or "pulses" it.
- The first job card is `JC-<year>-000001`, the first invoice
  `INV-<year>-000001`, the first receipt `RCT-<year>-000001`. The first member
  of staff (the Owner / MD) is `DPA-DPA-0001`.

Until the clean start, the demo on live stays as it is and keeps working.

**The step-by-step checklist for the day** (short, for a phone):
[`docs/CLEAN_START_CHECKLIST.md`](CLEAN_START_CHECKLIST.md).

## 1. What a deploy rebuilds on an empty database

The staff project's build (`npm run vercel:portal`) runs these steps on every
**production** deploy, in this order:

1. `scripts/db-push-if-vercel.js`:
   - the predeploy SQL;
   - `prisma db push` (tables, columns, indexes);
   - the postdeploy SQL (`scripts/postdeploy/`: the audit trail's append-only
     guard, the role and department fixes).
2. **`scripts/first-install.js`**. It counts the organisations.
   - **No organisation at all.** It runs `packages/database/prisma/seed.ts`,
     then `scripts/v24-roles.sql`, then the postdeploy SQL again. That makes:
     - D'Phoenix Autocare (slug `dphoenix-autocare`) with its name, legal
       name, website, email, address and hotlines, and the service interval
       of 5,000 km or 6 months;
     - the business unit "Workshop & Fleet Services";
     - the Victoria Island Workshop branch (code `DPA`) with Nigeria, Lagos
       State and Victoria Island;
     - the departments Front Office, Workshop, Workshop Commercial and
       Workshop Passenger;
     - every role: Owner / MD, Front Desk (Admin), Technician, Workshop
       Supervisor, Manager, Branch Assistant, the support, leadership and IT
       roles, and Master Administrator;
     - the platform account from `MASTER_ADMIN_EMAIL` and
       `MASTER_ADMIN_PASSWORD`. It has no branch and no staff ID, so it never
       takes `DPA-DPA-0001`.
   - **Any organisation already there.** It does nothing and says so:
     `[first-install] Skipped: the database already has 1 organisation;
     nothing is created or changed.`
   - **No organisation and `MASTER_ADMIN_EMAIL` or `MASTER_ADMIN_PASSWORD`
     missing.** The deploy **stops** with `[first-install] FAILED — …`. An
     empty system with no way to sign in is never deployed in silence.
3. The demo step. It runs only when `DEMO_STAFF_PASSWORD` is set **and**
   `DEMO_LOAD` is not `off`. Otherwise it prints `[demo] Skipped: DEMO_LOAD=off …`
   or `[demo] No demo: DEMO_STAFF_PASSWORD is not set …`.
4. `scripts/seed-if-vercel.js`. This step was already there. It runs the seed
   again when `MASTER_ADMIN_*` are set; it only adds what is missing.
5. The app's build.

The Client Portal project (`npm run vercel:website`) never changes the
database. It only needs the staff project to have rebuilt it first.

## 2. The demo switch

The demo exists only while **both** of these are true:

- `DEMO_STAFF_PASSWORD` is set;
- `DEMO_LOAD` is not `off`.

The same rule (`demoLoadAllowed` in `apps/portal/lib/demo/pulse-core.ts`)
guards every way a demo is made or touched:

| Where | What happens when the demo is switched off |
|---|---|
| Deploy (`scripts/db-push-if-vercel.js`) | `[demo] Skipped` / `[demo] No demo`; `demo-people.ts` and `demo-ensure.ts` are not run |
| `apps/portal/scripts/demo-people.ts` | Prints "Demo people: skipped" and stops |
| `apps/portal/scripts/demo-ensure.ts` | Prints "Demo records: skipped" and stops |
| `apps/portal/scripts/demo-reset.ts` | Refuses to load. `--remove` still removes; it never creates or marks a demo organisation |
| `apps/portal/scripts/demo-pulse.ts`, the daily cron `/api/cron/pricing-alerts` | The pulse does nothing |
| The dashboard's catch-up pulse (`ensureDemoPulse`) | Does nothing |
| IT console → Demo: **Make the demo organisation**, **Make it the demo**, **Load / refresh the demo now** | Refused, with the reason on screen |
| Plant demo: **Load the plant demo** | Refused |
| IT console → Demo: **Remove the demo records** | Still works |

## 3. The Vercel settings (names only)

Vercel → the project → **Settings → Environment Variables**, Production.
A change takes effect on the **next** deploy only.

### dphoenix-staff (apps/portal)

**Delete** (each, if present):

- `DEMO_STAFF_PASSWORD`
- `DEMO_CUSTOMER_PASSWORD`
- `RESET_DEMO_PASSWORDS`
- `DEMO_ORG_SLUG`
- `DEMO_DAILY_ACTIVITY`
- `DEMO_STRICT`
- `DEMO_RESET_CONFIRM`
- `RESET_MASTER_ADMIN_PASSWORD`

**Add:**

- `DEMO_LOAD` = `off`. A second lock: even if `DEMO_STAFF_PASSWORD` comes
  back by mistake, no demo is made.

**Must be present** before the redeploy:

| Name | Why |
|---|---|
| `MASTER_ADMIN_EMAIL` | The platform account the first install makes. Without it the deploy stops. |
| `MASTER_ADMIN_PASSWORD` | Its password, at least 12 characters. This is the password you will sign in with, even if you changed it in the app after the first seed. Without it the deploy stops. |
| `MASTER_ADMIN_NAME` | Optional. The account's display name. |
| `DATABASE_URL`, `DIRECT_URL` | The database. Do not change them. |
| `BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` | Sign-in. Do not change them. |
| `CRON_SECRET` | The scheduled jobs. Do not change it: the pg_cron jobs use the same value from Vault. |
| `WEBSITE_ORGANISATION_SLUG` | `dphoenix-autocare` |
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` (and `SUPABASE_STORAGE_BUCKET` if you set it) | Photos. Do not change them. |
| `MAILBOX_ENCRYPTION_KEY` | Keep it. Mailboxes added again later are encrypted with it. |

Leave the mail, WhatsApp, Enyo and `NEXT_PUBLIC_*` settings as they are.

### dphoenix-customers (apps/website)

- **Delete** any `DEMO_*` variable.
- **Must be present:** `WEBSITE_ORGANISATION_SLUG` = `dphoenix-autocare`. If
  `NEXT_PUBLIC_ACTIVE_ORGANISATION_SLUG` is set, it must also be
  `dphoenix-autocare`, never `dphoenix-demo`.
- Leave `DATABASE_URL`, `DIRECT_URL`, `BETTER_AUTH_*` and `NEXT_PUBLIC_*` as
  they are.

### The scheduled jobs

- **`apps/portal/vercel.json`** (Vercel Cron): `/api/cron/pricing-alerts`
  daily and `/api/cron/appointment-reminders?digest=1` on weekdays. **No
  change.** The daily job also runs the demo pulse, which does nothing once
  the demo is switched off.
- **Supabase pg_cron**: the jobs `ejo-appointment-reminders`, `ejo-support`
  and `ejo-support-enyo`, and the Vault secret `ejo_cron_secret`. **No
  change.** The reset script never touches the `cron` schema or Vault, so they
  keep running. They find nothing to do until there is new work.

After the clean start, you may delete `MASTER_ADMIN_PASSWORD` again (as
`.env.example` advises). The next deploy then skips the seed. The first
install is not needed again because the organisation exists.

## 4. The reset script

`scripts/reset/empty-application-tables.sql`. Paste the whole file into
Supabase → **SQL Editor** and press **Run**.

- It empties every application table:
  - every Prisma model, by its table name;
  - the sign-in tables;
  - the tables added by the repository's own SQL.
- It does all of this in **one transaction**, with
  `TRUNCATE … RESTART IDENTITY CASCADE`.
- The audit trail stays protected. The append-only guard lets only this one
  transaction through, and no trigger is switched off.
- It never touches the `cron`, `vault`, `storage`, `auth`, `realtime` or
  `extensions` schemas, any extension, or the structure of any table.
- If a table outside its list refers to one in the list, it stops with
  "Stopped, nothing was emptied", and nothing changes.
- The last result lists every table in `public` with its rows. All should be
  0.
- You can run it again safely.
- The unit test `apps/portal/tests/clean-start.test.ts` fails if a table in
  the schema is missing from the list.

The Supabase SQL Editor may warn that the query is destructive. That is
expected: confirm and run it.

## 5. Emptying the photo bucket

Photos live in the Supabase Storage bucket `job-photos` (or the name in
`SUPABASE_STORAGE_BUCKET`), in folders named after the organisation's id.
**Deleting rows from `storage.objects` with SQL does not delete the files:**
the files stay in storage, still count against the quota, and can no longer be
removed from the dashboard. Always empty the bucket through the Storage
screen:

1. Supabase → **Storage** → the bucket `job-photos`.
2. Use the bucket's **⋯** menu → **Empty bucket** and confirm. If that option
   is not shown, open the bucket, tick every folder, then **Delete**.
3. The bucket stays: it must stay **private**. Do not delete the bucket
   itself; the app writes into it again from the first new photo.

Supabase database backups do **not** contain the photo files. To keep old
photos, download them before emptying the bucket.

The order of the bucket and the reset script does not matter. Old files have
no records after the reset, and the new organisation has a new id, so a new
folder.

## 6. What you must enter again by hand

The reset empties everything people typed into the system. The first install
brings back only what the seed knows. After it, enter again:

**Organisation** (do this before the first real job, or invoice 000001 has no VAT or bank details):

- legal name and RC number, P.O. box;
- VAT: on or off, rate and VAT number;
- discount approval percent;
- deposit rule;
- the "estimate needs the MD" setting;
- what Front Desk sees and does (money, acting as supervisor);
- who does quality checks;
- extra roles;
- service intervals, if not 5,000 km / 6 months.

Check the address, email, website and hotlines the seed filled in.

**Branches → Victoria Island Workshop:**

- bank name, account name and account number (printed on invoices);
- address, email and hotlines, if different.

**Branding:**

- colours, if they were changed. The logo is part of the app, not the
  database, so it comes back by itself.

**Roles.** A new installation runs on two roles: Owner / MD and Front Desk
(Admin). Today's live database has other roles switched on because people
hold them. After the clean start, the MD switches on again each other role
the workshop uses: **Roles → Other roles → Switch on**. Do Technician first;
until then the Front Desk's staff list says "No role to choose yet".

**People.** Every member of staff, from scratch:

1. Owner / MD;
2. Front Desk;
3. technicians and other staff.

Each new person gets a fresh staff ID. Every customer and Client Portal
account is gone: customers register again or are added again.

**Other settings:**

- **Support centre:** settings, queues and members, mailboxes (each
  mailbox's password again).
- **Mail accounts** connected in the portal (passwords again).
- **Enyo settings** for the organisation: on/off, assistants, display name.
  Enyo's learned answers and memories start empty.
- **Warranty providers and policies, parts catalogue, suppliers,
  appointments, meeting rooms, export schedules, public profiles and news
  posts**, if they were real.

**Sign-in:**

- The platform account's password is whatever `MASTER_ADMIN_PASSWORD` says
  at the redeploy. A password changed in the app earlier is gone with the old
  account. Once the account exists, changing `MASTER_ADMIN_PASSWORD` and
  redeploying does not change it: use **Forgot password?** on the sign-in page
  (the email goes to `MASTER_ADMIN_EMAIL`, so it must be a mailbox you can open).
- Every person sets their own password again from their one-time link.
- The portal has no 2-step sign-in of its own, so there is nothing to set up
  again for it.
- 2-step settings at Google, Vercel, Supabase or GitHub are outside the
  database and are not affected.

**Not affected (outside the database):**

- the Vercel settings;
- the Supabase pg_cron jobs and Vault secret;
- the WhatsApp, SMTP and Enyo model settings held in Vercel;
- the domain and email DNS.

## 7. Things to know

- **The website shows errors between the reset and the end of the redeploy.**
  The tables are empty until the first install finishes, about 5 to 10
  minutes. Run the reset and the redeploy back to back. Avoid 08:00 Lagos
  time, when the daily job runs.
- **Some lookups are cached for up to 5 minutes:**
  - the list of an organisation's branches;
  - "the only organisation";
  - the branch managers.

  Right after the redeploy they may briefly reflect the old database. The
  first-install organisation has a new id, so nothing of the old one is ever
  shown. If something looks out of date in the first minutes, wait 5 minutes
  and reload.
- **The first numbers use the Lagos calendar year.** A clean start in January
  2027 gives `JC-2027-000001`.
- **Everyone is signed out.** The sessions are emptied.
- **The deploy must contain this change** (`scripts/first-install.js`). Use
  Vercel → Deployments → the latest **Production** deployment of `main` after
  this change was merged → **⋯ → Redeploy**.
