# WhatsApp templates (D'Phoenix Autocare)

<!-- Made from packages/utils/src/whatsapp-templates.ts by `npm run whatsapp:templates-doc`. Do not edit by hand: change the catalogue and run it again. -->

Every automatic WhatsApp message the portal and the client portal send. WhatsApp only lets a business start a conversation with a **template Meta has approved**, so each one below must be created in **WhatsApp Manager → Message templates → Create template**, exactly as written: the name, the category, the language, the header, the body (copy it as it is, line breaks included), the footer and a sample for each `{{n}}`. Until a template is approved, its messages are refused by Meta and recorded as failed in **Settings → WhatsApp**; the email still goes.

- **Language:** English (`en`), unless `WHATSAPP_TEMPLATE_LANGUAGE` says otherwise — create every template in that same language.
- **Header “Document”:** choose *Media → Document* and upload any sample PDF. When the message is sent, the real PDF (the estimate, invoice or receipt) goes in its place, named after its number (for example `INV-2026-000012.pdf`).
- **Samples:** Meta asks for an example of each `{{n}}`; use the ones given. They are made up.
- **Category:** UTILITY for messages about the customer’s own vehicle, job, money or request; MARKETING for announcements (Meta’s rule). Meta may change a category when it reviews a template; that is fine.
- **Replies:** the portal does not read WhatsApp replies; the footer asks people to call. If the business number is also on the WhatsApp Business app (coexistence), replies arrive there.

## The 31 templates

| Name in Meta | Category | Header | For | When it is sent |
| --- | --- | --- | --- | --- |
| `dpa_job_checked_in` | UTILITY | None | Customers | The vehicle is checked in: a new Job Card (also a service that continues as a Job Card). |
| `dpa_check_in_record` | UTILITY | None | Customers | The customer signs the check-in Job Order: their copy (fuel, warning lights, items noted, photos) is in the portal. |
| `dpa_job_work_started` | UTILITY | None | Customers | Work starts on the vehicle (the Job Card moves to In progress). |
| `dpa_job_work_update` | UTILITY | None | Customers | Work resumes after waiting for parts, or the vehicle goes back for more work after its final checks. Not sent in this edition: only when "Tell customers about internal steps" is switched on (Organisation, How the workshop runs). |
| `dpa_job_quality_check` | UTILITY | None | Customers | The work is done and the vehicle is in final quality checks. Not sent in this edition: only when "Tell customers about internal steps" is switched on (Organisation, How the workshop runs). |
| `dpa_job_completed` | UTILITY | None | Customers | A Vehicle Service is completed. A Job Card sends its invoice instead; it sends this only when "Tell customers about internal steps" is switched on (Organisation, How the workshop runs), which is off in this edition. |
| `dpa_ready_for_collection` | UTILITY | None | Customers | The vehicle is ready for collection; also the collection reminder from Vehicles in custody. |
| `dpa_cancelled_vehicle_waiting` | UTILITY | None | Customers | A cancelled Job Card (or Vehicle Service) whose vehicle is still at the branch: the collection notice. |
| `dpa_vehicle_collected` | UTILITY | None | Customers | The vehicle is checked out (collected). |
| `dpa_feedback_request` | UTILITY | None | Customers | A day after the vehicle is released: how did we do (1 to 5 stars, with an optional comment). |
| `dpa_job_cancelled` | UTILITY | None | Customers | A Job Card (or Vehicle Service) is cancelled. |
| `dpa_job_closed` | UTILITY | None | Customers | A Job Card (or Vehicle Service) is closed: the work and payment are settled. |
| `dpa_estimate_ready` | UTILITY | Document (PDF) | Customers | The Manager-approved estimate is sent to the customer (with the estimate PDF), from the Job Card or a Vehicle Service; also "Send now on WhatsApp" for the estimate. |
| `dpa_estimate_approval_link` | UTILITY | None | Customers | Staff send the customer a secure link to approve or decline the estimate. |
| `dpa_estimate_revision` | UTILITY | None | Customers | Extra work is found after the customer approved the estimate, and the MD has approved it (a revision). |
| `dpa_estimate_reminder` | UTILITY | None | Customers | The estimate is still waiting for the customer’s answer (the approval reminder, by hand or by the daily check). |
| `dpa_invoice` | UTILITY | Document (PDF) | Customers | An invoice is issued and emailed (on completion, or "Email invoice"); also "Send now on WhatsApp" for the invoice. |
| `dpa_payment_reminder` | UTILITY | None | Customers | An invoice with a balance is due soon, due today or overdue (the daily run, or "Send reminder" on Owed and overdue). |
| `dpa_payment_receipt` | UTILITY | Document (PDF) | Customers | A payment is recorded on a Job Card (with the receipt PDF); also "Send now on WhatsApp" for a receipt. |
| `dpa_payment_received` | UTILITY | None | Customers | A payment is recorded on a (separate) Vehicle Service, whose email carries no PDF. |
| `dpa_refund` | UTILITY | None | Customers | A refund is recorded (the refund receipt email; there is no refund PDF). |
| `dpa_service_reminder` | UTILITY | None | Customers | A vehicle is due or past due for its service (Service Tracker reminders, by hand or automatic). |
| `dpa_welcome` | UTILITY | None | Customers | A new customer is registered and their client portal account is opened (the welcome email). The set-password link itself stays in the email. |
| `dpa_support_received` | UTILITY | None | Customers | A customer’s support request is received (by email, the client portal or Enyo’s hand-over). |
| `dpa_support_reply` | UTILITY | None | Customers | Our team (or Enyo, when allowed) replies on a customer’s support request. |
| `dpa_customer_announcement` | MARKETING | None | Customers | A broadcast to customers (Notifications → Broadcasts), to customers who chose announcements. |
| `dpa_staff_approval` | UTILITY | None | Staff | Something waits for the colleague’s approval or check: an estimate to validate or approve, a cancellation or close request. |
| `dpa_staff_assigned` | UTILITY | None | Staff | A Job Card, Vehicle Service or support request is assigned to the colleague. |
| `dpa_staff_visitor` | UTILITY | None | Staff | A visitor for the colleague has arrived (Security or Reception). |
| `dpa_staff_announcement` | UTILITY | None | Staff | A broadcast to staff (Notifications → Broadcasts). |
| `dpa_staff_update` | UTILITY | None | Staff | A work notice for the colleague: a vehicle ready for quality check or sent back, the customer answered the estimate, a deposit met, a vehicle released at the gate, an appointment, a support request waiting, a decision on their request. |

### `dpa_job_checked_in`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** The vehicle is checked in: a new Job Card (also a service that continues as a Job Card).

**Body**

```text
Hello {{1}}, thank you for bringing your {{2}} to {{3}}. We have checked it in under {{4}}, and the inspection will start shortly. We will send you the estimate when it is ready.

Follow each step in your client portal: {{5}}

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{4}}` | record | Job Card JC-2026-000123 |
| `{{5}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_check_in_record`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** The customer signs the check-in Job Order: their copy (fuel, warning lights, items noted, photos) is in the portal.

**Body**

```text
Hello {{1}}, the check-in for your {{2}} under {{3}} is signed. The fuel level, warning lights, the items we noted and the photos are in your client portal: {{4}}

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_job_work_started`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** Work starts on the vehicle (the Job Card moves to In progress).

**Body**

```text
Hello {{1}}, work on your {{2}} under {{3}} has started. There is nothing you need to do for now. We will tell you when it is ready for collection.

Follow each step in your client portal: {{4}}

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_job_work_update`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** Work resumes after waiting for parts, or the vehicle goes back for more work after its final checks. Not sent in this edition: only when "Tell customers about internal steps" is switched on (Organisation, How the workshop runs).

**Body**

```text
Hello {{1}}, here is an update on your {{2}} under {{3}}.

What is happening: {{4}}

There is nothing you need to do. Follow each step in your client portal: {{5}}

Thank you for your patience.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | update | the parts we were waiting for have arrived, and work has started again. |
| `{{5}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_job_quality_check`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** The work is done and the vehicle is in final quality checks. Not sent in this edition: only when "Tell customers about internal steps" is switched on (Organisation, How the workshop runs).

**Body**

```text
Hello {{1}}, the work on your {{2}} under {{3}} is finished. Our quality team is now carrying out final checks, including a road test.

Follow each step in your client portal: {{4}}

We will let you know when it is ready.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_job_completed`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A Vehicle Service is completed. A Job Card sends its invoice instead; it sends this only when "Tell customers about internal steps" is switched on (Organisation, How the workshop runs), which is off in this edition.

**Body**

```text
Hello {{1}}, the work on your {{2}} under {{3}} is complete. We will send you the collection details shortly.

See it in your client portal: {{4}}

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_ready_for_collection`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** The vehicle is ready for collection; also the collection reminder from Vehicles in custody.

**Body**

```text
Hello {{1}}, your {{2}} is ready for collection at {{3}}. Your reference is {{4}}. Please collect it by {{5}}; storage charges may apply after that date.

Please make sure any balance is paid before collection, and bring a form of identification. If someone else is collecting for you, let the branch know beforehand.

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | branch | Victoria Island |
| `{{4}}` | record | Job Card JC-2026-000123 |
| `{{5}}` | collectBy | Friday, 4 December 2026 |

### `dpa_cancelled_vehicle_waiting`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A cancelled Job Card (or Vehicle Service) whose vehicle is still at the branch: the collection notice.

**Body**

```text
Hello {{1}}, your {{2}} is still with us at {{3}}, after {{4}} was cancelled. Please arrange to collect it as soon as you can.

If you need a different arrangement, please call the branch and we will work it out with you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | branch | Victoria Island |
| `{{4}}` | record | Job Card JC-2026-000123 |

### `dpa_vehicle_collected`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** The vehicle is checked out (collected).

**Body**

```text
Hello {{1}}, this confirms that your {{2}} has been collected under {{3}}, by {{4}}.

Next service: {{5}}

If you did not collect it yourself or authorise this person, call us straight away.

Thank you for choosing {{6}}. We look forward to seeing you again.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | collectedBy | Tolani Bamgbose |
| `{{5}}` | nextService | due at 95,000 km or by 20 May 2027, whichever comes first. |
| `{{6}}` | Your organisation’s name | D'Phoenix Autocare |

### `dpa_feedback_request`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A day after the vehicle is released: how did we do (1 to 5 stars, with an optional comment).

**Body**

```text
Hello {{1}}, thank you for bringing your {{2}} to {{3}}. How did we do on {{4}}? Please rate your visit from 1 to 5 stars; it takes less than a minute: {{5}}

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{4}}` | record | Job Card JC-2026-000123 |
| `{{5}}` | link | https://www.example.com/feedback/abc123 |

### `dpa_job_cancelled`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A Job Card (or Vehicle Service) is cancelled.

**Body**

```text
Hello {{1}}, as requested, we have cancelled {{2}} for your {{3}}. No further work will be carried out under it.

If your vehicle is still with us, please arrange to collect it. If you paid anything towards this job, we will contact you about it.

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | record | Job Card JC-2026-000123 |
| `{{3}}` | vehicle | Toyota Camry (EKY 482 KJ) |

### `dpa_job_closed`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A Job Card (or Vehicle Service) is closed: the work and payment are settled.

**Body**

```text
Hello {{1}}, the job on your {{2}} under {{3}} is now closed. The work and payment are settled, and the full record stays in your client portal: {{4}}

Thank you for choosing {{5}}. We hope to see you again.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | link | https://www.example.com/customer-portal/dashboard |
| `{{5}}` | Your organisation’s name | D'Phoenix Autocare |

### `dpa_estimate_ready`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** Media → Document (upload any sample PDF)
- **Sent:** The Manager-approved estimate is sent to the customer (with the estimate PDF), from the Job Card or a Vehicle Service; also "Send now on WhatsApp" for the estimate.

**Body**

```text
Hello {{1}}, the estimate for your {{2}} under {{3}} is ready, with a total of {{4}}.

To start the work: {{5}}

The estimate is attached. Approve or decline it here: {{6}}

You can also answer in your client portal or call the branch. Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | total | ₦116,000.00 |
| `{{5}}` | deposit | a deposit of ₦81,200.00 is needed once you approve. |
| `{{6}}` | link | https://www.example.com/approve/AbCdEf123 |

### `dpa_estimate_approval_link`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** Staff send the customer a secure link to approve or decline the estimate.

**Body**

```text
Hello {{1}}, here is a secure link to approve the estimate for your {{2}} under {{3}}, or to tell us you do not want the work: {{4}}

Estimate total: {{5}}. The link works once and stops working on {{6}}. Any earlier link no longer works.

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | link | https://www.example.com/approve/AbCdEf123 |
| `{{5}}` | total | ₦116,000.00 |
| `{{6}}` | expiresOn | 28 November 2026 |

### `dpa_estimate_revision`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** Extra work is found after the customer approved the estimate, and the MD has approved it (a revision).

**Body**

```text
Hello {{1}}, while working on your {{2}} under {{3}} we found something else that needs attention: {{4}}

The extra work comes to {{5}}. You only approve the new items; the work you approved before is not affected. Approve or decline it here: {{6}}

The link works once and stops working on {{7}}.

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | reason | front brake discs worn below the limit. |
| `{{5}}` | added | ₦45,000.00 |
| `{{6}}` | link | https://www.example.com/approve/AbCdEf123 |
| `{{7}}` | expiresOn | 28 November 2026 |

### `dpa_estimate_reminder`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** The estimate is still waiting for the customer’s answer (the approval reminder, by hand or by the daily check).

**Body**

```text
Hello {{1}}, the estimate for your {{2}} under {{3}} is still waiting for your go-ahead. {{4}} Please answer by {{5}}.

Approve or decline it here: {{6}}

If something is holding you up, call the branch and we will work it out with you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | start | Work starts as soon as you approve it. |
| `{{5}}` | answerBy | Friday, 27 November 2026 |
| `{{6}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123 |

### `dpa_invoice`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** Media → Document (upload any sample PDF)
- **Sent:** An invoice is issued and emailed (on completion, or "Email invoice"); also "Send now on WhatsApp" for the invoice.

**Body**

```text
Hello {{1}}, your invoice {{2}} for {{3}} comes to {{4}}.

Balance: {{5}}

The invoice is attached. See it in your client portal: {{6}}

Thank you for choosing {{7}}. We appreciate your business.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | invoiceNumber | INV-2026-000012 |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | total | ₦403,125.00 |
| `{{5}}` | balance | ₦403,125.00 to pay by 20 December 2026. |
| `{{6}}` | link | https://www.example.com/customer-portal/dashboard/services/jc/abc123/invoice |
| `{{7}}` | Your organisation’s name | D'Phoenix Autocare |

### `dpa_payment_reminder`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** An invoice with a balance is due soon, due today or overdue (the daily run, or "Send reminder" on Owed and overdue).

**Body**

```text
Hello {{1}}, this is a reminder about invoice {{2}} for {{3}}.

When it is due: {{4}}

Balance to pay: {{5}}

Pay by bank transfer to {{6}}, quoting the invoice number. If you have already paid, please send us the transfer details so we can record it. Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | invoiceNumber | INV-2026-000012 |
| `{{3}}` | record | Job Card JC-2026-000123 |
| `{{4}}` | when | Payment was due on 20 December 2026: it is now 3 days overdue. |
| `{{5}}` | balance | ₦403,125.00 |
| `{{6}}` | bank | Example Bank, account 0123456789 |

### `dpa_payment_receipt`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** Media → Document (upload any sample PDF)
- **Sent:** A payment is recorded on a Job Card (with the receipt PDF); also "Send now on WhatsApp" for a receipt.

**Body**

```text
Hello {{1}}, we have received {{2}} on {{3}} for {{4}}. Your receipt number is {{5}}.

Balance: {{6}}

Your receipt is attached; please keep it for your records. Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | amount | ₦50,000.00 |
| `{{3}}` | paidOn | 20 November 2026 |
| `{{4}}` | record | Job Card JC-2026-000123 |
| `{{5}}` | receiptNumber | RCT-2026-000077 |
| `{{6}}` | balance | ₦66,000.00 still to pay. |

### `dpa_payment_received`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A payment is recorded on a (separate) Vehicle Service, whose email carries no PDF.

**Body**

```text
Hello {{1}}, thank you: we have received your payment of {{2}} on {{3}} for {{4}}.

Balance: {{5}}

Please keep this message for your records. Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | amount | ₦50,000.00 |
| `{{3}}` | paidOn | 20 November 2026 |
| `{{4}}` | record | Vehicle Service VS-2026-000045 |
| `{{5}}` | balance | nothing more is owed. Thank you. |

### `dpa_refund`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A refund is recorded (the refund receipt email; there is no refund PDF).

**Body**

```text
Hello {{1}}, we have refunded {{2}} to you on {{3}} by {{4}}, for {{5}}. Your refund receipt number is {{6}}.

Still to be refunded: {{7}}

Please keep this message as your receipt. Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | amount | ₦25,000.00 |
| `{{3}}` | refundedOn | 21 November 2026 |
| `{{4}}` | method | bank transfer |
| `{{5}}` | record | Job Card JC-2026-000123 |
| `{{6}}` | referenceNumber | RFD-2026-000004 |
| `{{7}}` | remaining | nothing, your refund is complete. |

### `dpa_service_reminder`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A vehicle is due or past due for its service (Service Tracker reminders, by hand or automatic).

**Body**

```text
Hello {{1}}, your {{2}} is {{3}}.

Call us, or see it in your client portal, to book a convenient day: {{4}}

Thank you for choosing {{5}}. We look forward to seeing you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | vehicle | Toyota Camry (EKY 482 KJ) |
| `{{3}}` | due | due for its service at 85,250 km or 4 December 2026, whichever comes first |
| `{{4}}` | link | https://www.example.com/customer-portal/dashboard |
| `{{5}}` | Your organisation’s name | D'Phoenix Autocare |

### `dpa_welcome`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A new customer is registered and their client portal account is opened (the welcome email). The set-password link itself stays in the email.

**Body**

```text
Hello {{1}}, welcome to {{2}}. Your client portal account is ready, so you can follow your vehicles, Job Cards, estimates and payments online.

We have emailed {{3}} a link to set your password. Then sign in at {{4}}

Thank you for choosing us.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | email | tolani@example.com |
| `{{4}}` | link | https://www.example.com/customer-portal/sign-in |

### `dpa_support_received`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A customer’s support request is received (by email, the client portal or Enyo’s hand-over).

**Body**

```text
Hello {{1}}, thank you for contacting {{2}}. We have your request {{3}} about {{4}}, and our team will reply by email and in your client portal: {{5}}

If your vehicle is unsafe to drive or you are stranded, please call us now.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | ticketNumber | SUP-2026-000031 |
| `{{4}}` | subject | noise from the front wheel |
| `{{5}}` | link | https://www.example.com/customer-portal/dashboard/support |

### `dpa_support_reply`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** Our team (or Enyo, when allowed) replies on a customer’s support request.

**Body**

```text
Hello {{1}}, we have replied to your request {{2}} about {{3}}.

Our reply: {{4}}

The full reply is in your email. You can answer in your client portal: {{5}}

Thank you.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | ticketNumber | SUP-2026-000031 |
| `{{3}}` | subject | noise from the front wheel |
| `{{4}}` | reply | We have booked your vehicle in for Monday at 10am. Please bring the spare key. |
| `{{5}}` | link | https://www.example.com/customer-portal/dashboard/support |

### `dpa_customer_announcement`

- **Category:** MARKETING
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A broadcast to customers (Notifications → Broadcasts), to customers who chose announcements.

**Body**

```text
Hello {{1}}, here is a message from {{2}}, titled “{{3}}”.

In short: {{4}}

Read it in your client portal: {{5}}

You can switch WhatsApp messages off in your client portal profile.
```

**Footer:** Automatic message. Please call the workshop to reach us.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | title | Closed on Monday for the public holiday |
| `{{4}}` | message | All branches are closed on Monday. Vehicles due for collection that day can be collected on Tuesday. |
| `{{5}}` | link | https://www.example.com/customer-portal/dashboard |

### `dpa_staff_approval`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** Something waits for the colleague’s approval or check: an estimate to validate or approve, a cancellation or close request.

**Body**

```text
Hello {{1}}, something is waiting for your approval at {{2}}. What: {{3}}

Details: {{4}}

Open it in the staff portal: {{5}}

Thank you.
```

**Footer:** Automatic notice from the staff portal.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | what | the estimate on Job Card JC-2026-000123 |
| `{{4}}` | details | Customer: Tolani Bamgbose. Vehicle: Toyota Camry. |
| `{{5}}` | link | https://staff.example.com/workshop/job-cards/abc123 |

### `dpa_staff_assigned`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A Job Card, Vehicle Service or support request is assigned to the colleague.

**Body**

```text
Hello {{1}}, you have a new assignment at {{2}}. What: {{3}}

Details: {{4}}

Open it in the staff portal: {{5}}

Thank you.
```

**Footer:** Automatic notice from the staff portal.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | what | Job Card JC-2026-000123 |
| `{{4}}` | details | Customer: Tolani Bamgbose. Vehicle: Toyota Camry. |
| `{{5}}` | link | https://staff.example.com/workshop/job-cards/abc123 |

### `dpa_staff_visitor`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A visitor for the colleague has arrived (Security or Reception).

**Body**

```text
Hello {{1}}, your visitor has arrived at {{2}}.

Details: {{3}}

Open it in the staff portal: {{4}}

Thank you.
```

**Footer:** Automatic notice from the staff portal.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | details | Chinedu Okafor (VIS-2026-000014) is at Reception. |
| `{{4}}` | link | https://staff.example.com/security/visitors/abc123 |

### `dpa_staff_announcement`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A broadcast to staff (Notifications → Broadcasts).

**Body**

```text
Hello {{1}}, there is a new notice from {{2}}, titled “{{3}}”.

In short: {{4}}

Read it in the staff portal: {{5}}

Thank you.
```

**Footer:** Automatic notice from the staff portal.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | title | Stock count on Saturday |
| `{{4}}` | message | Everyone in the Store is needed from 8am. Overtime applies. |
| `{{5}}` | link | https://staff.example.com/notifications?tab=broadcasts |

### `dpa_staff_update`

- **Category:** UTILITY
- **Language:** English (`en`)
- **Header:** None
- **Sent:** A work notice for the colleague: a vehicle ready for quality check or sent back, the customer answered the estimate, a deposit met, a vehicle released at the gate, an appointment, a support request waiting, a decision on their request.

**Body**

```text
Hello {{1}}, there is an update for you at {{2}}. What: {{3}}

Details: {{4}}

Open it in the staff portal: {{5}}

Thank you.
```

**Footer:** Automatic notice from the staff portal.

| Variable | What it is | Sample |
| --- | --- | --- |
| `{{1}}` | Greeting name (a person’s first name, or the organisation’s name) | Tolani |
| `{{2}}` | Your organisation’s name | D'Phoenix Autocare |
| `{{3}}` | what | Ready for quality check: Job Card JC-2026-000123 |
| `{{4}}` | details | Customer: Tolani Bamgbose. Vehicle: Toyota Camry. |
| `{{5}}` | link | https://staff.example.com/workshop/job-cards/abc123 |

## Emails that stay email-only

| Email | Why |
| --- | --- |
| `portal:fleet` | The fleet service reminder and the fleet report go to a company’s fleet contact, who is not a portal customer with a WhatsApp choice on file. The colleague sends the same words from their own phone ("Open WhatsApp" on the fleet’s page), and the report is two attached files. |
| `portal:customer-warranty-certificate` | Warranty is switched off in this edition, so this email is never sent. Give it a template before switching Warranty back on. |
| `portal:customer-warranty-expiry` | Warranty is switched off in this edition, so this email is never sent. Give it a template before switching Warranty back on. |
| `website:customer-password-reset` | Password and sign-in links stay email-only: a set-password or reset link is a key to the account, and a phone number can be shared, recycled or read by someone else, while the account belongs to the email address. (WhatsApp authentication templates are a separate Meta category for one-time codes, which the portal does not use.) |
| `portal:job-card-cancelled-staff` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:job-card-closed-staff` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:vehicle-checked-out-staff` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:vehicle-service-cancelled-staff` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:vehicle-service-checked-out-staff` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:vehicle-service-closed-staff` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:payment-recorded-update` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:payment-completed-in-full` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:service-payment-recorded-update` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:service-payment-completed-in-full` | A record of something already done; nothing waits on the colleague, so the email and the portal’s notifications carry it and a phone is not buzzed for it. |
| `portal:password-reset` | Password and sign-in links stay email-only: a set-password or reset link is a key to the account, and a phone number can be shared, recycled or read by someone else, while the account belongs to the email address. (WhatsApp authentication templates are a separate Meta category for one-time codes, which the portal does not use.) |
| `portal:staff-access` | Password and sign-in links stay email-only: a set-password or reset link is a key to the account, and a phone number can be shared, recycled or read by someone else, while the account belongs to the email address. (WhatsApp authentication templates are a separate Meta category for one-time codes, which the portal does not use.) |
| `portal:personal-mail` | A colleague’s own email, written and sent from the portal’s mailbox: it is an email by the sender’s choice. |
| `portal:personal-mail-styles` | Not a message: the look of the portal’s mailbox emails. |
| `portal:layout` | Not a message: the shared email layout. |
| `website:layout` | Not a message: the shared email layout. |
| `portal:pricing-alerts-digest` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:pricing-alert-raised` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:part-selling-price-set` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:part-target-margin-set` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:goods-receipt-edited` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:staff-goods-receipt-recorded` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:store-matching-status` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:service-store-matching-status` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:part-request-status` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:service-estimate-part-request-status` | The Store and parts sourcing are switched off in this edition, so this email is never sent. Give it a template before switching Inventory back on. |
| `portal:external-procurement-status` | The older outside-purchase steps (Finance review, Manager approval, Finance pays out) are closed: Purchase Requests are decided on the job card and the colleagues told by the workflow notice (portal:workflow-notice), so this email is never sent. |

## Notes on some emails

- `portal:customer-welcome` (`dpa_welcome`): The welcome goes on WhatsApp without the set-password link, which stays in the email (see password-reset). Sending the link again ("Send set-password link") is email-only for the same reason; staff can still share it by hand with "Send on WhatsApp".
- `portal:support-centre` (`dpa_support_received`, `dpa_support_reply`): The acknowledgement and the replies go on WhatsApp. The follow-up nudge ("we are waiting for your reply") and the satisfaction question stay email-only: they ask for an answer by email.
- `portal:customer-broadcast` (`dpa_customer_announcement`): A MARKETING template (Meta’s rule for announcements): only to customers who chose announcements and agreed to WhatsApp.
- `website:support` (`dpa_support_received`, `dpa_staff_update`): The customer’s acknowledgement, and the colleague handling the request when the customer replies. A new request goes to the organisation’s shared inbox, which has no phone.
- `portal:workflow-notice` (`dpa_staff_update`): The workflow notices that ask a colleague to act (ready for quality check, rework, the customer approved, and the other steps handed on) go on WhatsApp; an outcome they only need to know stays email-only. Its account notices stay email-only: they are about the account, which belongs to the email address.
- `portal:warranty-staff-notice` (`dpa_staff_update`, `dpa_staff_visitor`, `dpa_staff_announcement`): The staff notice used by Security (a visitor arrived, a vehicle released at the gate, passes and permits), Scheduling (appointments and their reminders), reminders, staff broadcasts and branch notices (a bank account changed). The day’s appointment digest and the end of an assisted session stay email-only (one summary read at the desk; a notice about the colleague’s own account).
