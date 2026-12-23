import 'server-only';
import { after } from 'next/server';
import { prisma } from '@ejo/database';
import { sendEmail } from '@/lib/email';
import { portalBaseUrl } from '@/lib/portal-url';
import { logFailure } from '@/lib/log';
import { letterheadFor } from '@/lib/support/server';
import { renderWorkflowNoticeEmail, type WorkflowNoticeOptions } from '@/lib/email-templates/workflow-notice';
import { whatsAppToStaff } from '@/lib/whatsapp/send';
import { VERIFIED_STAFF_WHERE } from '@/lib/staff-status';
import { pushToStaff } from '@/lib/push';

/**
 * Emails colleagues at a workflow step: the people who must act next, or who
 * asked and should hear the outcome. Each person once, active accounts of the
 * same organisation only, never the person who just acted. Never throws: a
 * failed email is logged and the work carries on (the bell still shows it).
 *
 * A notice that asks the colleague to act (it has `next`) also goes on
 * WhatsApp to those who switched it on (dpa_staff_update); an outcome they
 * only need to know stays email-only.
 */
export async function emailColleagues(o: {
  branchId: string | null;
  /** When the record has no branch (a support request, say): its organisation. */
  organisationId?: string | null;
  userIds: (string | null | undefined)[];
  exceptUserId?: string | null;
  path: string;
  where: string;
  notice: Omit<WorkflowNoticeOptions, 'companyName' | 'logoUrl' | 'recipientName' | 'url'>;
}): Promise<number> {
  try {
    const ids = [...new Set(o.userIds.filter((x): x is string => Boolean(x) && x !== o.exceptUserId))];
    if (!ids.length) return 0;
    const branch = o.branchId ? await prisma.branch.findUnique({ where: { id: o.branchId }, select: { name: true, businessUnit: { select: { organisationId: true } } } }) : null;
    const organisationId = branch?.businessUnit.organisationId ?? o.organisationId ?? null;
    if (!organisationId) return 0;
    const [people, head] = await Promise.all([
      prisma.user.findMany({ where: { id: { in: ids }, organisationId, isActive: true, ...VERIFIED_STAFF_WHERE }, select: { fullName: true, email: true }, take: 25 }),
      letterheadFor(organisationId, o.branchId),
    ]);
    const url = `${portalBaseUrl()}${o.path}`;
    // Stage 7: every notice also goes to the colleagues' installed app (free, when push is set up).
    await pushToStaff({ to: ids.map((id) => ({ id })), message: { title: o.notice.heading, body: [o.notice.intro, o.notice.next].filter(Boolean).join(' '), url: o.path, tag: o.where.slice(0, 64) } });
    if (o.notice.next) {
      await whatsAppToStaff({ to: ids.map((id) => ({ id })), key: 'staff_update', related: { type: 'Workflow', id: o.where }, values: { what: o.notice.heading, details: `${o.notice.intro} ${o.notice.next}`, link: url }, push: false });
    }
    let sent = 0;
    for (const p of people) {
      const m = renderWorkflowNoticeEmail({ ...o.notice, companyName: head.companyName, logoUrl: head.logoUrl, recipientName: p.fullName, url, orgContext: o.notice.orgContext ?? [branch?.name] });
      try {
        await sendEmail(p.email, m.subject, m.html);
        sent += 1;
      } catch (err) {
        logFailure(`Could not email a colleague (${o.where})`, o.path, err);
      }
    }
    return sent;
  } catch (err) {
    logFailure(`Could not work out whom to email (${o.where})`, o.path, err);
    return 0;
  }
}

/** The same, after the response: a slow mail server never delays the person who acted. */
export function emailColleaguesLater(o: Parameters<typeof emailColleagues>[0]): void {
  const run = () => emailColleagues(o).then(() => undefined);
  try { after(run); } catch { void run(); }
}
