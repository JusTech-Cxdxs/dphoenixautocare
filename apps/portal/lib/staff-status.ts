/**
 * A staff record's status in this edition:
 *
 *   Verified      has a login and has proved the email address is theirs
 *                 (set a password from the emailed link, or signed in).
 *                 Gets emails and notifications.
 *   Not verified  a staff record only (no login, no email yet), or invited
 *                 but the password is not set yet. No login, no emails, no
 *                 notifications; nothing fails for lack of an email.
 *
 * A staff record without a login keeps an internal placeholder address
 * (`…@no-login.invalid`): `.invalid` is a reserved domain, so it can never
 * receive mail, and without a password it can never sign in. When an email is
 * added later the invite goes out, and once they set a password they become
 * Verified and keep every past record (same person, same id).
 *
 * Pure: the users page, the job card and the notification filters read the
 * same rule.
 */

export const NO_LOGIN_DOMAIN = 'no-login.invalid';

export type StaffVerification = 'VERIFIED' | 'INVITED' | 'RECORD_ONLY';

export type StaffForStatus = { hasLogin: boolean; emailVerified: boolean; email: string };

export function isNoLoginEmail(email: string | null | undefined): boolean {
  return (email ?? '').toLowerCase().endsWith(`@${NO_LOGIN_DOMAIN}`);
}

export function staffVerification(s: StaffForStatus): StaffVerification {
  if (!s.hasLogin || isNoLoginEmail(s.email)) return 'RECORD_ONLY';
  return s.emailVerified ? 'VERIFIED' : 'INVITED';
}

export function isVerifiedStaff(s: StaffForStatus): boolean {
  return staffVerification(s) === 'VERIFIED';
}

/** The words on the users page and the job card. */
export function staffStatusLabel(s: StaffForStatus): { label: 'Verified' | 'Not verified'; hint: string } {
  switch (staffVerification(s)) {
    case 'VERIFIED':
      return { label: 'Verified', hint: 'Signs in and gets emails and notifications.' };
    case 'INVITED':
      return { label: 'Not verified', hint: 'Invitation sent: they have not set their password yet.' };
    default:
      return { label: 'Not verified', hint: 'Staff record only: no login, no emails. Add an email to send an invitation.' };
  }
}

/** Prisma filter for staff who may be emailed or notified: Verified only. */
export const VERIFIED_STAFF_WHERE = { hasLogin: true, emailVerified: true } as const;
