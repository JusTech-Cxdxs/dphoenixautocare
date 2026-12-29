import 'server-only';
import { prisma } from '@ejo/database';
import { continuedBefore } from '@/lib/skips';
import { qcStanding, qcStandingLine } from '@/lib/workshop/qc-checklist';

/**
 * Row 16: what every paper and screen says about a job that went on with the quality check not passed (one tap,
 * recorded, or the MD's release with a reason): exactly what was not checked and what was Not OK, never "passed".
 * After the release, the list kept on the release at that moment; before it, the check as it stands now.
 * Null when the check passed or the job never went past it.
 */
export async function qcNotPassedLine(jobCardId: string): Promise<string | null> {
  const [q, release] = await Promise.all([
    prisma.jobCardQualityCheck.findUnique({ where: { jobCardId }, select: { passedAt: true, answers: true, finalAnswers: true, mileageOut: true, roadTestKm: true } }),
    prisma.jobCardRelease.findUnique({ where: { jobCardId }, select: { qcOverrideReason: true, qcExceptions: true } }),
  ]);
  if (release?.qcOverrideReason) {
    const e = (release.qcExceptions ?? {}) as { notChecked?: unknown; notOk?: unknown };
    const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
    return qcStandingLine({ passed: false, notChecked: list(e.notChecked), notOk: list(e.notOk) });
  }
  const standing = qcStanding(q);
  if (standing.passed) return null;
  const wentPast = (await continuedBefore(prisma, jobCardId, 'qc-unfinished')) || (await continuedBefore(prisma, jobCardId, 'qc-not-ok'));
  return wentPast ? qcStandingLine(standing) : null;
}
