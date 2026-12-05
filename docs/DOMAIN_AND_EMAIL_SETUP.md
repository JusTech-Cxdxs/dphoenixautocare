# D'phoenix Autocare: own domain and inbox-ready email

`DOMAIN` below stands for the company's domain (registered at Dynadot), for
example `dphoenixautocare.com`. Replace it everywhere before sending this page on.

| Address | What it is |
| --- | --- |
| `https://DOMAIN` (and `www`) | The company's main website. **Unchanged.** |
| `https://portal.DOMAIN` | The staff app (Vercel project **dphoenix-staff**) |
| `https://my.DOMAIN` | The customer app: track my car, approvals, invoices (Vercel project **dphoenix-customers**) |
| `david@DOMAIN` | Company mailbox on **Zoho Mail** (free plan). Receives replies and DMARC reports. |
| `no-reply@DOMAIN` | The system's automatic emails, sent by **Resend** (never through Zoho). Not a mailbox. |

How mail works after the move:

- People write to `david@DOMAIN`: the MX records send it to Zoho.
- The system sends job, estimate, invoice, approval and password emails from
  `D'phoenix Autocare <no-reply@DOMAIN>` through Resend, with **Reply-To:
  david@DOMAIN**, so a customer who presses Reply reaches David.
- Resend sends from the subdomain `send.DOMAIN` behind the scenes (its bounce
  address). That is why Resend has its own SPF and MX on `send`, and the root
  SPF only needs Zoho.

---

## 1. DNS records for the web developer (Dynadot)

Dynadot: **My Domains → DOMAIN → DNS Settings**. "Host" `@` means the root
(leave the subdomain box empty in Dynadot); any other host goes in the
**Subdomain** box. TTL: leave the default (or 1 hour).

Values marked **COPY** are unique to this account: copy them exactly from the
dashboard named, they cannot be guessed. Everything else is exact.

| # | Type | Host | Value | Priority | Purpose |
| --- | --- | --- | --- | --- | --- |
| 1 | CNAME | `portal` | **COPY from Vercel** (dphoenix-staff → Settings → Domains → portal.DOMAIN). Usually `cname.vercel-dns.com`; newer projects show their own value such as `1a2b3c4d5e6f7g8h.vercel-dns-017.com`. | | Staff app at portal.DOMAIN |
| 2 | CNAME | `my` | **COPY from Vercel** (dphoenix-customers → Settings → Domains → my.DOMAIN). Same form as row 1. | | Customer app at my.DOMAIN |
| 3 | TXT | `_vercel` | **COPY from Vercel**, only if Vercel shows "Verification needed" (`vc-domain-verify=…`). Skip otherwise. | | Proves the domain to Vercel |
| 4 | TXT | `@` | **COPY from Zoho** (Zoho Mail Admin → Domains → DOMAIN → Verify → TXT): `zoho-verification=zb……….zmverify.zoho.com` | | Proves the domain to Zoho |
| 5 | MX | `@` | `mx.zoho.com` | 10 | Mail for @DOMAIN goes to Zoho |
| 6 | MX | `@` | `mx2.zoho.com` | 20 | Zoho backup |
| 7 | MX | `@` | `mx3.zoho.com` | 50 | Zoho backup |
| 8 | TXT | `@` | `v=spf1 include:zohomail.com ~all` | | **The one SPF record for the root domain.** Allows Zoho. Resend does not need the root (it uses `send`, rows 11–12). |
| 9 | TXT | **COPY from Zoho**, e.g. `zmail._domainkey` | **COPY from Zoho** (Mail Admin → Domains → DOMAIN → Email Configuration → DKIM → Add selector `zmail` → copy the TXT value `v=DKIM1; k=rsa; p=…`) | | Zoho's signature on David's own mail |
| 10 | TXT | `resend._domainkey` | **COPY from Resend** (Resend → Domains → DOMAIN → DKIM, a long `p=MIGfMA0G…` value) | | Resend's signature on system emails |
| 11 | MX | `send` | **COPY from Resend**: `feedback-smtp.us-east-1.amazonses.com` for the default region (`eu-west-1` instead of `us-east-1` if the domain was added in Europe) | 10 | Bounces and complaints for system emails |
| 12 | TXT | `send` | `v=spf1 include:amazonses.com ~all` (check it matches Resend's page) | | SPF for system emails (their bounce address is on `send.DOMAIN`) |
| 13 | TXT | `_dmarc` | `v=DMARC1; p=none; rua=mailto:david@DOMAIN; fo=1` | | DMARC, report-only to start. Reports go to david@DOMAIN. |

Rules for the web developer:

- **Only one SPF record on the root** (row 8). If an old `v=spf1 …` TXT record
  already exists on `@`, edit it into row 8 rather than adding a second one
  (two SPF records break SPF for both).
- If the main website's host needs to send mail from the root too, add its
  include into the same record, e.g. `v=spf1 include:zohomail.com include:example-host.com ~all`.
- Remove any old MX records on `@` that are not Zoho's (rows 5–7).
- Do not touch the records that serve the main website (`@` A/ALIAS and `www`).
- If Zoho's page shows a different SPF include (for example `include:zoho.eu`
  for a Europe-hosted account), use Zoho's value in row 8.

DMARC, later: when the weekly reports to david@DOMAIN show both Zoho and
Resend passing for two to four weeks, change row 13 to `p=quarantine`, then
later `p=reject`.

---

## 2. Vercel: add the two domains (manual: the API token on this project is not valid)

1. vercel.com → project **dphoenix-staff** → **Settings → Domains → Add** →
   `portal.DOMAIN` → choose **Connect to an environment: Production** → Add.
   Vercel shows "Invalid configuration" and the record it wants: a **CNAME**
   for `portal` with a value. Copy that value into row 1. If it also shows a
   **TXT** for `_vercel`, copy it into row 3.
2. Project **dphoenix-customers** → **Settings → Domains → Add** → `my.DOMAIN`
   → Production → Add. Copy its CNAME value into row 2 (and any `_vercel` TXT into row 3;
   two `_vercel` TXT records can live side by side).
3. Once the web developer has added the records, each domain turns
   **Valid Configuration** (minutes, up to a few hours) and Vercel issues the
   certificate by itself.
4. Do **not** remove the `dphoenix-staff.vercel.app` and
   `dphoenix-customers.vercel.app` addresses: they keep working, and the
   scheduled jobs and old links still use them until you update them.

---

## 3. Resend and Zoho: what to do in each dashboard

**Resend** (free plan: 3,000 emails a month, 100 a day)

1. resend.com → **Domains → Add domain** → `DOMAIN` (region: the default is fine).
2. Copy its DKIM (row 10), MX and SPF for `send` (rows 11–12) into the table.
3. After the DNS is in, press **Verify**. Wait for **Verified**.
4. **API Keys → Create API key** → name `dphoenix production`, permission
   **Sending access**, domain `DOMAIN`. Copy it once into Vercel (section 4) and
   nowhere else.

**Zoho Mail** (free plan)

1. Add the domain, copy the verification TXT (row 4), verify.
2. Create the user `david@DOMAIN`.
3. Email Configuration: MX (rows 5–7), SPF (row 8), DKIM (row 9: add a selector,
   copy the value, then press **Verify** after the DNS is in).

---

## 4. Environment variables on Vercel

Set these under each project → **Settings → Environment Variables → Production**,
then **redeploy** both projects (the `NEXT_PUBLIC_*` values are built into the
pages, so a redeploy is needed for them to change).

### Staff app (dphoenix-staff)

| Name | New value | Note |
| --- | --- | --- |
| `BETTER_AUTH_URL` | `https://portal.DOMAIN` | staff sign-in address |
| `NEXT_PUBLIC_PORTAL_URL` | `https://portal.DOMAIN` | links to the staff app in emails, PDFs, WhatsApp |
| `NEXT_PUBLIC_WEBSITE_URL` | `https://my.DOMAIN` | links to the customer app: approvals, invoices, password links |
| `BETTER_AUTH_TRUSTED_ORIGINS` | `https://dphoenix-staff.vercel.app` | keeps the old address signing in during the move |
| `EMAIL_FROM` | `D'phoenix Autocare <no-reply@DOMAIN>` | sender of every system email |
| `EMAIL_REPLY_TO` | `david@DOMAIN` | where replies go |
| `RESEND_API_KEY` | the key from Resend (section 3) | secret: paste only into Vercel |
| `SMTP_HOST` | `smtp.resend.com` | fallback route (see below) |
| `SMTP_PORT` | `465` | |
| `SMTP_USER` | `resend` | |
| `SMTP_PASSWORD` | the same Resend API key | secret |
| `SMTP_FROM` | delete it, or set it to the same value as `EMAIL_FROM` | `EMAIL_FROM` wins when both are set |
| `MAIL_OBSERVER_BCC` | `off` | stops the hand-over blind copies to the platform owner at go-live |
| `WEBSITE_ORGANISATION_SLUG` | `dphoenix-autocare` | the organisation whose address and phones go in email footers |

### Customer app (dphoenix-customers)

| Name | New value | Note |
| --- | --- | --- |
| `NEXT_PUBLIC_WEBSITE_URL` | `https://my.DOMAIN` | this app's own address (sign-in, password links) |
| `NEXT_PUBLIC_PORTAL_URL` | `https://portal.DOMAIN` | the "Staff login" link |
| `BETTER_AUTH_URL` (only if it is set here) | `https://my.DOMAIN` | |
| `BETTER_AUTH_TRUSTED_ORIGINS` | `https://dphoenix-customers.vercel.app` | keeps the old address signing in during the move |
| `EMAIL_FROM` | `D'phoenix Autocare <no-reply@DOMAIN>` | |
| `EMAIL_REPLY_TO` | `david@DOMAIN` | |
| `RESEND_API_KEY` | the same Resend key | secret |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | as in the staff app | fallback |
| `SMTP_FROM` | delete it, or the same as `EMAIL_FROM` | |
| `NEXT_PUBLIC_CONTACT_EMAIL` | `david@DOMAIN` | the contact email shown on the customer app |
| `WEBSITE_ORGANISATION_SLUG` | `dphoenix-autocare` | |

How sending works: with `RESEND_API_KEY` set, mail goes through Resend's API.
If Resend cannot be reached (or refuses because the domain is not verified
yet) and `SMTP_HOST` is set, the same email goes by SMTP instead. With no
`RESEND_API_KEY`, SMTP alone is used, exactly as before. The SMTP values above
point at Resend's SMTP server, so even the fallback never goes through Zoho;
you can keep your current SMTP values instead if you prefer, as long as that
server is allowed to send for `DOMAIN`.

After the redeploy: **Settings → System health → Email delivery** (Super Admin)
shows sent and failed counts for the last 7 days.

Also, once `portal.DOMAIN` works: run the two scheduler scripts in Supabase
again with the new staff address (`scripts/v25-supabase-scheduler.sql` and
`scripts/v36-support-scheduler.sql`, see `docs/DPHOENIX_SETUP.md` step 4).

---

## 5. Buttons for the main website

Ready to paste into any page of the main website. Plain, neutral colours,
no scripts, no external files; works on phones.

```html
<!-- D'phoenix Autocare: staff and customer app buttons -->
<div class="dpx-apps">
  <a class="dpx-btn dpx-btn--solid" href="https://my.DOMAIN" rel="noopener">Track my car</a>
  <a class="dpx-btn dpx-btn--outline" href="https://portal.DOMAIN" rel="noopener">Staff login</a>
</div>
<style>
  .dpx-apps { display: flex; flex-wrap: wrap; gap: 12px; margin: 16px 0; }
  .dpx-btn {
    display: inline-block; padding: 12px 22px; border-radius: 6px;
    font: 600 15px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
    text-decoration: none; text-align: center; border: 2px solid #1f2937;
  }
  .dpx-btn--solid { background: #1f2937; color: #ffffff; }
  .dpx-btn--outline { background: transparent; color: #1f2937; }
  .dpx-btn:hover, .dpx-btn:focus-visible { opacity: 0.85; }
  .dpx-btn:focus-visible { outline: 3px solid #93c5fd; outline-offset: 2px; }
  @media (max-width: 480px) { .dpx-btn { flex: 1 1 100%; } }
</style>
```

To match the site's own colours, change `#1f2937` (three places) to the
site's main colour.

---

## 6. The company's real details: where to enter them

Sign in at `https://portal.DOMAIN` as the Managing Director or Administrator.

| Detail | Where |
| --- | --- |
| Company name, legal name, website, email, phone numbers (hotlines), head office address, P.O. box, RC number | **Settings → Organisation profile** (`/organisation`) → **Edit Details** |
| TIN on invoices (and VAT on/off and rate) | **Settings → Organisation profile** → **Billing & tax** → **Edit Billing & Tax** → *Tax ID (TIN) on invoices* |
| Bank name, account name, account number (printed on estimates, invoices and payment requests) | **Settings → Organisation profile** → **Where customers pay** → **Add bank details** (or **Edit**) next to the workshop |
| The workshop's own address, phones and email | the same workshop page (**Where customers pay** → the workshop → Edit) |
| Logo | Not a Settings field: the logo is the file `public/images/logo/logo.png` (and `email-logo.png` for emails) in both apps. Send the logo file (square PNG, at least 500 × 500) and it is swapped in with a small change. |

The address, phones and email from **Organisation profile** are printed in
the footer of every system email (spam filters expect a real postal address
and phone number), on PDFs and on printouts. Changes show in emails within
five minutes.

---

## 7. What was checked in the emails

Every template is tested (`apps/portal/tests/deliverability.test.ts` and
`tests/emails.test.ts`) for: a plain-text version next to the HTML; no test
words ("demo", "dummy"); no subjects in capitals; no spam phrases or "!";
no alarm words in subjects; at least 30 words of real text; at most 6
different links; at most one image (the logo, with alt text); a line saying
why the reader got the email; the company's contact details in the footer;
and announcement emails carry a `List-Unsubscribe` header (the preferences
page, plus `mailto:` the reply-to address).
