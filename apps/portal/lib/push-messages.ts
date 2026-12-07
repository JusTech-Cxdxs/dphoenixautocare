/**
 * The words of a push notification (pure): what the installed app shows on
 * the phone's lock screen, made from the same values as the WhatsApp
 * message and the email it goes with. Short, plain English, and only the
 * customer's own job card, vehicle and amounts; never an internal step.
 *
 * The page it opens must be on the app's own site: a link to anywhere else
 * opens the app's first page instead.
 */
import type { PushMessage } from '@ejo/utils/web-push';

type Values = Record<string, string | null | undefined>;

/** The title for each customer message (the keys of the WhatsApp catalogue). */
export const CUSTOMER_PUSH_TITLES: Record<string, string> = {
  job_checked_in: 'Your vehicle is checked in',
  check_in_record: 'Your check-in record is ready',
  job_work_started: 'Work has started on your vehicle',
  job_completed: 'The work on your vehicle is complete',
  ready_for_collection: 'Your vehicle is ready for collection',
  cancelled_vehicle_waiting: 'Your vehicle is waiting for collection',
  vehicle_collected: 'Your vehicle has been collected',
  feedback_request: 'How did we do?',
  job_cancelled: 'Your job card is cancelled',
  job_closed: 'Your job card is closed',
  estimate_ready: 'Your estimate is ready',
  estimate_approval_link: 'Your estimate is waiting for your approval',
  estimate_revision: 'Extra work found on your vehicle',
  estimate_reminder: 'Your estimate is waiting for your answer',
  invoice: 'Your invoice is ready',
  payment_reminder: 'Payment reminder',
  payment_receipt: 'Payment received, thank you',
  payment_received: 'Payment received, thank you',
  refund: 'Your refund',
  service_reminder: 'Your vehicle is due for a service',
  welcome: 'Welcome to your Client Portal',
  support_received: 'We have your request',
  support_reply: 'A reply to your request',
};

/** A link on the app's own site, as a path; anything else gives the fallback. */
export function pathOnSite(link: string | null | undefined, siteBase: string, fallback: string): string {
  if (!link) return fallback;
  try {
    const base = new URL(siteBase || 'http://invalid.invalid');
    const url = new URL(link, base);
    if (url.origin !== base.origin) return fallback;
    return `${url.pathname}${url.search}`;
  } catch {
    return fallback;
  }
}

const join = (...parts: (string | null | undefined)[]) => parts.map((p) => (p ?? '').trim()).filter((p) => p && p !== '-').join(' · ');

/** A customer's notification for one of their messages (null: none for that message). */
export function customerPush(key: string, v: Values, websiteBase: string): PushMessage | null {
  const title = key === 'customer_announcement' ? (v.title ?? '').trim() : CUSTOMER_PUSH_TITLES[key];
  if (!title) return null;
  const record = v.record ?? null;
  const body = key === 'invoice' ? join(v.invoiceNumber ? `Invoice ${v.invoiceNumber}` : null, record, v.total ? `Total ${v.total}` : null)
    : key === 'payment_receipt' || key === 'payment_received' ? join(v.amount ? `${v.amount} received` : null, record)
      : key === 'payment_reminder' ? join(v.invoiceNumber ? `Invoice ${v.invoiceNumber}` : null, v.balance ? `Balance ${v.balance}` : null)
        : key === 'refund' ? join(v.amount ? `${v.amount} refunded` : null, record)
          : key === 'estimate_ready' ? join(v.vehicle, record, v.total ? `Total ${v.total}` : null)
            : key === 'estimate_revision' ? join(v.vehicle, record, v.added ? `Extra work ${v.added}` : null)
              : key === 'support_received' || key === 'support_reply' ? join(v.ticketNumber, v.subject)
                : key === 'customer_announcement' ? (v.message ?? '')
                  : key === 'service_reminder' ? join(v.vehicle)
                    : join(v.vehicle, record);
  return { title, body: body || 'Open the app to see it.', url: pathOnSite(v.link, websiteBase, '/customer-portal/dashboard'), tag: key };
}

/** A colleague's notification for a staff notice: what happened, the details, and the page. */
export function staffPush(key: string, v: Values, portalBase: string): PushMessage {
  const title = (v.what ?? v.title ?? (key === 'staff_visitor' ? 'A visitor is here for you' : '')).trim() || 'New notification';
  const body = (v.details ?? v.message ?? '').trim();
  return { title: title.charAt(0).toUpperCase() + title.slice(1), body: body || 'Open the app to see it.', url: pathOnSite(v.link, portalBase, '/dashboard'), tag: key };
}
