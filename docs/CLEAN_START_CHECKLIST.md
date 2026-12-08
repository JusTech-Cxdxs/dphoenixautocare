# Clean start: the owner's checklist

Do the steps in order, in one sitting (about 45 minutes). Do steps 4 to 6 back
to back: from the reset until the redeploy finishes, nobody can sign in.
Avoid 08:00 Lagos time, when the daily job runs. Full details are in
`docs/CLEAN_START.md`.

**On a phone or a computer?** Every step works on a phone except two, which
need a computer:
- the Free-plan `pg_dump` backup (step 1);
- downloading old photos (step 1).

---

**Before you start: check the change is live**

Vercel → dphoenix-staff → **Deployments** → the latest **Production**
deployment → **Build Logs**.

You should see:
`[first-install] Skipped: the database already has 2 organisations`
(2 today: the real one and the demo).

If it fails: that line is missing, so the change is not live yet. **Stop.**
Ask the developer to merge it and let Vercel deploy it.

---

**1. Back up the database**

- **Supabase Pro:** Supabase → your project → **Database → Backups**. Note
  the time of the latest daily backup. With Point-in-Time Recovery, note the
  time now.
- **Free plan** (no backups included; needs a computer): run
  `pg_dump "<DIRECT_URL>" -Fc -f dphoenix-before-clean-start.dump`
  and keep the file off the server.
- To keep old job photos (needs a computer): Storage → `job-photos` →
  download them now.

You should see: a backup with today's date and time, or the `.dump` file
(not empty).

If it fails: **stop here.** Do not continue without a backup. The reset
cannot be undone.

---

**2. Vercel: the staff project (dphoenix-staff)**

Vercel → dphoenix-staff → **Settings → Environment Variables** (Production).

- **Delete** each of these that is there:
  - `DEMO_STAFF_PASSWORD`
  - `DEMO_CUSTOMER_PASSWORD`
  - `RESET_DEMO_PASSWORDS`
  - `DEMO_ORG_SLUG`
  - `DEMO_DAILY_ACTIVITY`
  - `DEMO_STRICT`
  - `DEMO_RESET_CONFIRM`
  - `RESET_MASTER_ADMIN_PASSWORD`
- **Add:** `DEMO_LOAD` = `off`.
- **Check these are there** (add them if missing):
  - `MASTER_ADMIN_EMAIL`: a mailbox **you can open**. Password reset emails
    go there.
  - `MASTER_ADMIN_PASSWORD`: 12 or more characters. This is the password you
    will sign in with.
  - `WEBSITE_ORGANISATION_SLUG` = `dphoenix-autocare`
  - `CRON_SECRET`
  - `DATABASE_URL`
  - `DIRECT_URL`
- Do **not** press Redeploy yet.

You should see: no `DEMO_…` name except `DEMO_LOAD`, and `MASTER_ADMIN_EMAIL`
and `MASTER_ADMIN_PASSWORD` both listed.

If it fails: if you cannot find a name, it was never set. That is fine.

---

**3. Vercel: the customers project (dphoenix-customers)**

Vercel → dphoenix-customers → **Settings → Environment Variables**.

- **Delete** any `DEMO_…` name.
- **Check** `WEBSITE_ORGANISATION_SLUG` = `dphoenix-autocare`. If
  `NEXT_PUBLIC_ACTIVE_ORGANISATION_SLUG` is there, it must be
  `dphoenix-autocare`, never `dphoenix-demo`.

You should see: `WEBSITE_ORGANISATION_SLUG` = `dphoenix-autocare`.

If it fails: add `WEBSITE_ORGANISATION_SLUG` with the value
`dphoenix-autocare`.

---

**4. Empty the database**

1. Copy the script. On GitHub, open
   `scripts/reset/empty-application-tables.sql` → **Raw** → select all →
   copy.
2. Supabase → **SQL Editor** → **New query** → paste the **whole** script.
3. Press **Run**. If Supabase warns that the query is destructive, confirm.

You should see: the last result lists every table with **0** rows, and there
is no red error.

If it fails:
- **"Stopped, nothing was emptied"**: nothing changed. Send the message to
  the developer.
- **"lock timeout"**: someone is using the app. Run it again.
- **Any other error**: nothing was emptied (it is all or nothing). Check the
  whole script was pasted, then send the message to the developer.

---

**5. Empty the photo bucket**

Supabase → **Storage** → bucket `job-photos` → **⋯** → **Empty bucket** →
confirm. If there is no "Empty bucket": open the bucket, tick every folder →
**Delete**.

Do **not** delete the bucket itself, and do **not** delete photos with SQL.
SQL leaves the files in storage.

You should see: the bucket `job-photos` still listed, private, with no files
or folders.

If it fails: try again folder by folder. The app works even if old files
remain; they only take space.

---

**6. Redeploy the staff project, then the customers project**

1. Vercel → dphoenix-staff → **Deployments** → the latest **Production**
   deployment → **⋯ → Redeploy** → **Redeploy**.
2. Open the deployment → **Build Logs**.
3. When the staff project shows **Ready**, do the same for dphoenix-customers.

You should see in the staff project's build log:
- `[first-install] the database has no organisation: a new, empty installation. Making D'Phoenix Autocare…`
- `[first-install] Done: 1 organisation in the database.`
- `[demo] Skipped: DEMO_LOAD=off`
- then **Ready**.

If it fails:
- **`[first-install] FAILED — … MASTER_ADMIN_EMAIL and MASTER_ADMIN_PASSWORD
  are not set`**: add them (step 2) and redeploy.
- **Any other `[first-install] FAILED`**: read the reason on that line, fix
  it, and redeploy. Redeploying is safe: it only adds what is missing.
- **`[first-install] Skipped: the database already has … organisations`**:
  step 4 did not run. Do step 4, then redeploy.

---

**7. Sign in as the platform account**

Open the staff portal → sign in with `MASTER_ADMIN_EMAIL` and the
`MASTER_ADMIN_PASSWORD` from step 2.

You should see: the dashboard with "D'Phoenix Autocare has no Owner / MD
yet".

If it fails:
- **Wrong password**: use **Forgot password?** on the sign-in page. The email
  goes to `MASTER_ADMIN_EMAIL`. Once the account exists, changing the
  password in Vercel and redeploying does not change it.
- **Error page**: wait 5 minutes and reload. Some lists are cached for 5
  minutes.

---

**8. Appoint the Owner / MD**

**Organisation** → **Owner / MD** → full name, email, phone → **Appoint the
Owner / MD**. Copy the one-time link shown on screen and send it to the MD.
The MD opens it, sets a password and signs in.

You should see: the MD's dashboard says "Good morning/afternoon/evening, …".
Under **Users**, the MD's staff ID is **DPA-DPA-0001**.

If it fails: the link works once and expires in 72 hours. On **Organisation
→ Owner / MD**, press **Get a new set-password link** (shown until the MD
first signs in). The old link stops working.

---

**9. The MD adds the Front Desk**

As the MD: **Users → Add staff** → name, job title, work email → tick
**"Show me a set-password link now"** → first role **Front Desk (Admin)** →
**Add and show the link**. Send the link to the Front Desk.

You should see: the Front Desk signs in and sees the dashboard. Their staff ID
is **DPA-DPA-0002**.

If it fails: check the email is not already used. Make a new link from the
person's page.

---

**10. Switch on the Technician role, then the Front Desk adds the technicians**

A new installation runs on two roles only: Owner / MD and Front Desk.

1. As the **MD**: **Roles** → **Other roles** → **Switch on** next to
   **Technician**. Also switch on any other role you use (Supervisor,
   Cashier and so on).
2. As the Front Desk: **Workshop → Staff** → **Add the staff record**, one per
   technician, with role **Technician**.
   - For someone who does not sign in, leave **Email** empty.
   - With an email, they get a "Welcome to D'Phoenix Autocare" email to set
     their password.

You should see: each technician in the list with role "Technician", and staff
IDs **DPA-DPA-0003**, 0004 and so on.

If it fails:
- **The role list says "No role to choose yet"** or **Technician is not in
  the list**: the MD has not switched Technician on. Do part 1 of this step.
- Otherwise reload the page and try again. Each name only needs adding once.

---

**11. Enter your settings again**

Do this **before the first real job**, or invoice 000001 has no VAT or bank
details.

- **Organisation:**
  - RC number, P.O. box;
  - VAT on or off, rate and VAT number;
  - discount and deposit rules;
  - the "estimate needs the MD" setting;
  - what Front Desk sees;
  - who does QC.

  Check the address, email, website and hotlines.
- **Branches → Victoria Island Workshop:** bank name, account name, account
  number (printed on invoices).
- **Support centre:** settings, queues and mailboxes (with their passwords),
  and any mail accounts.
- **Enyo settings:** on/off, assistants, display name.
- Warranty providers, suppliers, parts and meeting rooms, if you used them.

You should see: the Organisation page shows your VAT details, and the branch
page shows your bank details.

If it fails: nothing is lost. Settings can be changed at any time.

---

**12. The first job card**

As the Front Desk:

1. **Customers → Register customer**: the first real customer.
2. **Workshop → Vehicles → Register vehicle**: the vehicle type, make,
   model, year, plate number and the 17-character chassis number (VIN) are
   needed.
3. **Workshop → Job cards → Open Job Card**.

You should see:
- the job card number **JC-2026-000001** (2027 if you do this in January
  2027);
- the estimate has no number of its own: it shows under the job card number;
- its invoice will be **INV-…-000001** and its first receipt
  **RCT-…-000001**.

If it fails: if the number is not 000001, stop and send a screenshot to the
developer. Do not delete the job card.

---

**13. Tidy up**

Optional: Vercel → dphoenix-staff → delete `MASTER_ADMIN_PASSWORD`. The
account already exists. Keep `DEMO_LOAD` = `off` for good.

You should see in the next deploy's log:
- `[first-install] Skipped: the database already has 1 organisation`;
- `[demo] Skipped`;
- `[seed] Skipping — …` (expected once the password is removed).

If it fails: nothing to do. These lines are information only.

---

**Not to change:**

- the Vercel cron jobs (`vercel.json`);
- the Supabase pg_cron jobs;
- the Vault secret `ejo_cron_secret`;
- `CRON_SECRET`;
- the domain and email settings.

The reset never touches any of them.
