import { loadNotices } from './notifications';
import { addressedAs, initials } from './format';
import type { SignedInCustomer } from './session';

function greeting(now = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hour12: false, timeZone: 'Africa/Lagos' }).format(now));
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

/**
 * What the signed-in frame (components/customer/PortalShell) shows: the
 * customer's name, initials and greeting, and how many notices are unread.
 * Used by the dashboard's layout and by any page outside it shown to a
 * signed-in customer (the Install page).
 */
export async function portalShellProps(me: SignedInCustomer): Promise<{
  who: { fullName: string; firstName: string; email: string; initials: string; greeting: string };
  initialUnread: number;
}> {
  let unread = 0;
  try {
    unread = (await loadNotices(me)).filter((n) => !n.read).length;
  } catch {
    unread = 0;
  }
  return {
    who: { fullName: me.fullName, firstName: addressedAs(me.fullName, me.title), email: me.email, initials: initials(me.fullName), greeting: greeting() },
    initialUnread: unread,
  };
}
