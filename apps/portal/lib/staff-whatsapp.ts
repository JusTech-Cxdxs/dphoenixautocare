/**
 * The staff set-password message for WhatsApp (Stage 7), pure so it is
 * tested as it is: the same single-use, expiring link as the email, how
 * long it works, where to sign in, and where to install the staff app.
 * Plain English, first name only.
 */
import { appNames } from '@ejo/utils/pwa';

const whenText = (d: Date) => `${d.toLocaleDateString('en-NG', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Africa/Lagos' })}, ${d.toLocaleTimeString('en-NG', { hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Lagos' })}`;

export function staffSetPasswordMessage(o: {
  fullName: string; organisationName: string; email: string; setPasswordUrl: string; expiresAt: Date; signInUrl: string; installUrl: string | null; verified: boolean;
}): string {
  const first = o.fullName.trim().split(/\s+/)[0] || o.fullName.trim();
  const app = appNames(o.organisationName).staff;
  return [
    `Hello ${first},`,
    o.verified
      ? `Here is a link to set a new password for your ${o.organisationName} staff account (${app}).`
      : `You have been invited to ${app}, the ${o.organisationName} staff portal.`,
    `Set your password here: ${o.setPasswordUrl}`,
    `The link works once, until ${whenText(o.expiresAt)} (Lagos time). It is the same link as in the email to ${o.email}; only the newest link works.`,
    `Then sign in at ${o.signInUrl} with your email address ${o.email}.`,
    o.installUrl ? `Install the app on your phone: ${o.installUrl}` : null,
    o.organisationName,
  ].filter(Boolean).join('\n');
}
