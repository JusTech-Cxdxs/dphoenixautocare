# D'phoenix Autocare: own domain and inbox-ready email

The company's domain is `dphoenixautocare.com`. Its DNS is managed in
**Vercel** (name servers `ns1.vercel-dns.com` and `ns2.vercel-dns.com`), so
every record below is added in Vercel, not at the registrar.

| Address | What it is |
| --- | --- |
| `https://www.dphoenixautocare.com` (and the root) | The company's main website. **Unchanged.** |
| `https://portal.dphoenixautocare.com` | The staff app (Vercel project **dphoenix-staff**). Not linked from the main website. |
| `https://my.dphoenixautocare.com` | The Client Portal: track my car, approvals, invoices (Vercel project **dphoenix-customers**) |
| `david@dphoenixautocare.com` | Company mailbox on **Zoho Mail** (free plan). Receives replies and DMARC reports. |
| `no-reply@dphoenixautocare.com` | The system's automatic emails, sent by **Resend** (never through Zoho). Not a mailbox. |

How mail works after the move:

- People write to `david@dphoenixautocare.com`: the MX records send it to Zoho.
- The system sends job, estimate, invoice, approval and password emails from
  `D'phoenix Autocare <no-reply@dphoenixautocare.com>` through Resend, with
  **Reply-To: david@dphoenixautocare.com**, so a customer who presses Reply
  reaches David.
- Resend sends from the subdomain `send.dphoenixautocare.com` behind the
  scenes (its bounce address). That is why Resend has its own SPF and MX on
  `send`, and the root SPF only needs Zoho.

---

## 1. DNS records (in Vercel)

Where: **vercel.com → Domains** (top menu of the team, not inside a project)
→ **dphoenixautocare.com** → **DNS Records** → **Add**. For each row fill in
**Name**, **Type**, **Value** (and **Priority** for MX), leave **TTL** at its
default, then **Add**. "Name" empty means the root domain itself.

Already in place, **do not touch**: the records Vercel manages for the main
website (root and `www`), for `portal` and for `my` (both apps already answer
on their addresses), and the `google-site-verification=…` TXT on the root
(it is not an SPF record, so it lives happily next to row 5).

Values marked **COPY** are unique to this account: copy them exactly from the
dashboard named, they cannot be guessed. Everything else is exact.

| # | Name | Type | Value | Priority | Purpose |
| --- | --- | --- | --- | --- | --- |
| 1 | *(empty)* | TXT | **COPY from Zoho** (Zoho Mail Admin → Domains → dphoenixautocare.com → Verify → TXT): `zoho-verification=zb……….zmverify.zoho.com` | | Proves the domain to Zoho |
| 2 | *(empty)* | MX | `mx.zoho.com` | 10 | Mail for @dphoenixautocare.com goes to Zoho |
| 3 | *(empty)* | MX | `mx2.zoho.com` | 20 | Zoho backup |
| 4 | *(empty)* | MX | `mx3.zoho.com` | 50 | Zoho backup |
| 5 | *(empty)* | TXT | `v=spf1 include:zohomail.com ~all` | | **The one SPF record for the root domain.** Allows Zoho. Resend does not need the root (it uses `send`, rows 8–9). |
| 6 | **COPY from Zoho**, e.g. `zmail._domainkey` | TXT | **COPY from Zoho** (Mail Admin → Domains → dphoenixautocare.com → Email Configuration → DKIM → Add selector `zmail` → copy the TXT value `v=DKIM1; k=rsa; p=…`) | | Zoho's signature on David's own mail |
| 7 | `resend._domainkey` | TXT | **COPY from Resend** (Resend → Domains → dphoenixautocare.com → DKIM, a long `p=MIGfMA0G…` value) | | Resend's signature on system emails |
| 8 | `send` | MX | **COPY from Resend**: `feedback-smtp.us-east-1.amazonses.com` for the default region (`eu-west-1` instead of `us-east-1` if the domain was added in Europe) | 10 | Bounces and complaints for system emails |
| 9 | `send` | TXT | `v=spf1 include:amazonses.com ~all` (check it matches Resend's page) | | SPF for system emails (their bounce address is on `send.dphoenixautocare.com`) |
| 10 | `_dmarc` | TXT | `v=DMARC1; p=none; rua=mailto:david@dphoenixautocare.com; fo=1` | | DMARC, report-only to start. Reports go to david@dphoenixautocare.com. |

Rules:

- **Only one SPF record on the root** (row 5). If a `v=spf1 …` TXT record
  already exists with an empty Name, edit it into row 5 rather than adding a
  second one (two SPF records break SPF for both).
- If the main website ever needs to send mail from the root too, add its
  include into the same record, e.g. `v=spf1 include:zohomail.com include:example-host.com ~all`.
- If Zoho's page shows a different SPF include (for example `include:zoho.eu`
  for a Europe-hosted account), use Zoho's value in row 5.
- Do not change or remove the root, `www`, `portal` or `my` records.

DMARC, later: when the weekly reports to david@dphoenixautocare.com show both
Zoho and Resend passing for two to four weeks, change row 10 to
`p=quarantine`, then later `p=reject`.

---

## 2. Vercel: the two app addresses (already connected)

`portal.dphoenixautocare.com` is connected to **dphoenix-staff** and
`my.dphoenixautocare.com` to **dphoenix-customers**, and both answer. Because
the DNS is on Vercel, no CNAME records were needed. To check: each project →
**Settings → Domains** shows the address as **Valid Configuration**.

Keep the `dphoenix-staff.vercel.app` and `dphoenix-customers.vercel.app`
addresses: they keep working as long as they are listed in
`BETTER_AUTH_TRUSTED_ORIGINS` (section 4).

---

## 3. Resend and Zoho: what to do in each dashboard

**Resend** (free plan: 3,000 emails a month, 100 a day)

1. resend.com → **Domains → Add domain** → `dphoenixautocare.com` (region: the default is fine).
2. Add its DKIM (row 7), MX and SPF for `send` (rows 8–9) in Vercel DNS.
3. After the DNS is in, press **Verify**. Wait for **Verified**.
4. **API Keys → Create API key** → name `dphoenix production`, permission
   **Sending access**, domain `dphoenixautocare.com`. Copy it once into Vercel (section 4) and
   nowhere else.

**Zoho Mail** (free plan)

1. Add the domain, add the verification TXT (row 1) in Vercel DNS, verify.
2. Create the user `david@dphoenixautocare.com`.
3. Email Configuration: MX (rows 2–4), SPF (row 5), DKIM (row 6: add a selector,
   copy the value, then press **Verify** after the DNS is in).

---

## 4. Environment variables on Vercel

Set these under each project → **Settings → Environment Variables → Production**,
then **redeploy** both projects (the `NEXT_PUBLIC_*` values are built into the
pages, so a redeploy is needed for them to change).

### Staff app (dphoenix-staff)

| Name | New value | Note |
| --- | --- | --- |
| `BETTER_AUTH_URL` | `https://portal.dphoenixautocare.com` | staff sign-in address |
| `NEXT_PUBLIC_PORTAL_URL` | `https://portal.dphoenixautocare.com` | links to the staff app in emails, PDFs, WhatsApp |
| `NEXT_PUBLIC_WEBSITE_URL` | `https://my.dphoenixautocare.com` | links to the customer app: approvals, invoices, password links |
| `BETTER_AUTH_TRUSTED_ORIGINS` | `https://dphoenix-staff.vercel.app` | keeps the old address signing in during the move |
| `EMAIL_FROM` | `D'phoenix Autocare <no-reply@dphoenixautocare.com>` | sender of every system email |
| `EMAIL_REPLY_TO` | `david@dphoenixautocare.com` | where replies go |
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
| `NEXT_PUBLIC_WEBSITE_URL` | `https://my.dphoenixautocare.com` | this app's own address (sign-in, password links) |
| `NEXT_PUBLIC_PORTAL_URL` | `https://portal.dphoenixautocare.com` | links to staff pages inside staff notification emails (never shown to customers as a button) |
| `BETTER_AUTH_URL` (only if it is set here) | `https://my.dphoenixautocare.com` | |
| `BETTER_AUTH_TRUSTED_ORIGINS` | `https://dphoenix-customers.vercel.app` | keeps the old address signing in during the move |
| `EMAIL_FROM` | `D'phoenix Autocare <no-reply@dphoenixautocare.com>` | |
| `EMAIL_REPLY_TO` | `david@dphoenixautocare.com` | |
| `RESEND_API_KEY` | the same Resend key | secret |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | as in the staff app | fallback |
| `SMTP_FROM` | delete it, or the same as `EMAIL_FROM` | |
| `NEXT_PUBLIC_CONTACT_EMAIL` | `david@dphoenixautocare.com` | the contact email shown on the customer app |
| `WEBSITE_ORGANISATION_SLUG` | `dphoenix-autocare` | |

How sending works: with `RESEND_API_KEY` set, mail goes through Resend's API.
If Resend cannot be reached (or refuses because the domain is not verified
yet) and `SMTP_HOST` is set, the same email goes by SMTP instead. With no
`RESEND_API_KEY`, SMTP alone is used, exactly as before. The SMTP values above
point at Resend's SMTP server, so even the fallback never goes through Zoho;
you can keep your current SMTP values instead if you prefer, as long as that
server is allowed to send for `dphoenixautocare.com`.

After the redeploy: **Settings → System health → Email delivery** (Super Admin)
shows sent and failed counts for the last 7 days.

Also, once `portal.dphoenixautocare.com` works: run the two scheduler scripts in Supabase
again with the new staff address (`scripts/v25-supabase-scheduler.sql` and
`scripts/v36-support-scheduler.sql`, see `docs/DPHOENIX_SETUP.md` step 4).

---

## 5. The button for the main website

The main website gets **one** button only: **Client Portal**, to
`https://my.dphoenixautocare.com`. There is **no** public staff-login button:
staff open `https://portal.dphoenixautocare.com` directly (bookmark it, or
install it from the staff sign-in page).

Ready to paste into any page of the main website. Plain, neutral colours, no
scripts, no external files; works on phones.

```html
<!-- D'phoenix Autocare: Client Portal button -->
<a class="dpx-client-portal" href="https://my.dphoenixautocare.com" rel="noopener">Client Portal</a>
<style>
  .dpx-client-portal {
    display: inline-block; margin: 16px 0; padding: 12px 22px; border-radius: 6px;
    font: 600 15px/1.2 system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif;
    text-decoration: none; text-align: center;
    background: #1f2937; color: #ffffff; border: 2px solid #1f2937;
  }
  .dpx-client-portal:hover, .dpx-client-portal:focus-visible { opacity: 0.85; }
  .dpx-client-portal:focus-visible { outline: 3px solid #93c5fd; outline-offset: 2px; }
  @media (max-width: 480px) { .dpx-client-portal { display: block; } }
</style>
```

To match the site's own colours, change `#1f2937` (two places) to the site's
main colour.

---

## 6. The company's real details: where to enter them

Sign in at `https://portal.dphoenixautocare.com` as the Managing Director or Administrator.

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
