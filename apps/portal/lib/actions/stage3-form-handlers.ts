'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import {
  addFinding, bringFindingForward, declineFinding, removeFinding, saveExaminedBy, sendAllFindingsToEstimate, sendFindingToEstimate, undeclineFinding, updateFinding,
} from './examination';
import { addRepair, removeRepair, setOldPartDisposition } from './repairs';
import { releaseVehicle, signRelease } from './release';
import { giveReleaseRight, takeBackReleaseRight } from './release-delegation';
import { saveQualityCheck } from './quality-check';

/**
 * Form handlers for Stage 3's screens (examination, repairs, QC, release):
 * each runs the guarded action and comes back to the page with a plain
 * message, or the error in words.
 */

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();
const back = (id: string, page: '' | 'examination' | 'release', q: string, hash = '') =>
  `/workshop/job-cards/${encodeURIComponent(id)}${page ? `/${page}` : ''}?${q}${hash ? `#${hash}` : ''}`;

async function run(id: string, page: '' | 'examination' | 'release', work: () => Promise<unknown>, fallback: string, status: string, hash = ''): Promise<never> {
  let error = '';
  let extra = '';
  try {
    const r = await work();
    if (r && typeof r === 'object' && 'id' in r && typeof (r as { id: unknown }).id === 'string') hash = `finding-${(r as { id: string }).id}`;
    if (r && typeof r === 'object' && 'added' in r) extra = `&added=${(r as { added: number }).added}`;
    if (r && typeof r === 'object' && 'lineLeft' in r && (r as { lineLeft: boolean }).lineLeft) extra = `&lineLeft=${(r as { lineLeftWhy?: string }).lineLeftWhy === 'failed' ? 'failed' : 'approved'}`;
  } catch (err) {
    error = friendlyError(err, fallback, 'stage3');
  }
  redirect(back(id, page, error ? `error=${encodeURIComponent(error)}` : `status=${status}${extra}`, hash));
}

// ── Examination ─────────────────────────────────────────────────────────

export async function saveExaminedByFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => saveExaminedBy(id, { byStaffId: str(f, 'byStaffId'), notes: str(f, 'notes') }), 'Could not save the examination.', 'examined');
}
export async function addFindingFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => addFinding(id, { grade: str(f, 'grade'), title: str(f, 'title'), remark: str(f, 'remark') }), 'Could not add the finding.', 'finding-added');
}
export async function updateFindingFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => updateFinding(str(f, 'findingId'), { grade: str(f, 'grade'), title: str(f, 'title'), remark: str(f, 'remark') }), 'Could not change the finding.', 'finding-changed', `finding-${str(f, 'findingId')}`);
}
export async function removeFindingFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => removeFinding(str(f, 'findingId')), 'Could not remove the finding.', 'finding-removed');
}
export async function sendFindingToEstimateFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => sendFindingToEstimate(str(f, 'findingId'), str(f, 'as') === 'PART' ? 'PART' : 'LABOUR'), 'Could not add it to the estimate.', 'finding-to-estimate', `finding-${str(f, 'findingId')}`);
}
export async function sendAllFindingsToEstimateFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => sendAllFindingsToEstimate(id), 'Could not add them to the estimate.', 'findings-to-estimate');
}
export async function declineFindingFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => declineFinding(str(f, 'findingId')), 'Could not record it.', 'finding-declined', `finding-${str(f, 'findingId')}`);
}
export async function undeclineFindingFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => undeclineFinding(str(f, 'findingId')), 'Could not record it.', 'finding-undeclined', `finding-${str(f, 'findingId')}`);
}
export async function bringFindingForwardFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'examination', () => bringFindingForward(id, str(f, 'earlierFindingId')), 'Could not bring it onto this job.', 'finding-brought-forward');
}

// ── Repairs and old parts ───────────────────────────────────────────────

export async function addRepairFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  let error = '';
  let repairId = '';
  try { repairId = (await addRepair(id, { description: str(f, 'description'), oldPart: str(f, 'oldPart') })).id; } catch (err) { error = friendlyError(err, 'Could not add the repair.', 'stage3'); }
  redirect(back(id, '', error ? `error=${encodeURIComponent(error)}` : 'status=repair-added', error ? 'repairs' : `repair-${repairId}`));
}
export async function setOldPartDispositionFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  let error = '';
  try { await setOldPartDisposition(str(f, 'repairId'), str(f, 'disposition'), str(f, 'oldPart')); } catch (err) { error = friendlyError(err, 'Could not save it.', 'stage3'); }
  redirect(back(id, '', error ? `error=${encodeURIComponent(error)}` : 'status=old-part-saved', `repair-${str(f, 'repairId')}`));
}
export async function removeRepairFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  let error = '';
  try { await removeRepair(str(f, 'repairId')); } catch (err) { error = friendlyError(err, 'Could not remove it.', 'stage3'); }
  redirect(back(id, '', error ? `error=${encodeURIComponent(error)}` : 'status=repair-removed', 'repairs'));
}

// ── QC ──────────────────────────────────────────────────────────────────

export type QcFormState = { ok: boolean; message: string; passed?: boolean; notOk?: string[]; missing?: string[] } | null;

/** The QC checklist form (useActionState): the answers come as JSON in "payload". */
export async function saveQualityCheckAction(_prev: QcFormState, f: FormData): Promise<QcFormState> {
  const id = str(f, 'jobCardId');
  try {
    const payload = JSON.parse(str(f, 'payload') || '{}');
    const r = await saveQualityCheck(id, payload);
    const message = r.passed
      ? 'QC passed. The job can be marked ready for collection.'
      : r.notOk.length
        ? `Saved. ${r.notOk.length} item${r.notOk.length === 1 ? '' : 's'} Not OK: fix and recheck before release.`
        : `Saved. Still to answer: ${r.missing.slice(0, 6).join(', ')}${r.missing.length > 6 ? ` and ${r.missing.length - 6} more` : ''}.`;
    return { ok: true, message, passed: r.passed, notOk: r.notOk, missing: r.missing };
  } catch (err) {
    return { ok: false, message: friendlyError(err, 'Could not save the QC checklist.', 'stage3') };
  }
}

// ── Release ─────────────────────────────────────────────────────────────

export async function releaseVehicleFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  const km = str(f, 'nextServiceKm').replace(/[^0-9]/g, '');
  let error = '';
  try {
    await releaseVehicle(id, {
      collectedByName: str(f, 'collectedByName'),
      customerSignature: str(f, 'customerSignature') || null,
      customerSignedName: str(f, 'customerSignedName') || null,
      nextServiceDate: str(f, 'nextServiceDate') || null,
      nextServiceKm: km ? Number(km) : null,
      overCreditLimit: f.get('overCreditLimit') === 'on',
      paymentOverrideReason: str(f, 'paymentOverrideReason') || null,
      qcOverrideReason: str(f, 'qcOverrideReason') || null,
      ownerCollected: f.get('ownerCollected') === '1',
    });
  } catch (err) {
    error = friendlyError(err, 'Could not release the vehicle.', 'stage3');
  }
  redirect(error ? back(id, 'release', `error=${encodeURIComponent(error)}`) : back(id, '', 'status=released', 'job-flow'));
}
export async function signReleaseFormAction(f: FormData) {
  const id = str(f, 'jobCardId');
  await run(id, 'release', () => signRelease(id, { customerSignature: str(f, 'customerSignature'), customerSignedName: str(f, 'customerSignedName') }), 'Could not save the signature.', 'release-signed');
}

/** Row 27: the MD gives or takes back the right to release. */
export async function giveReleaseRightFormAction(f: FormData) {
  let error = '';
  try { await giveReleaseRight(str(f, 'userId')); } catch (err) { error = friendlyError(err, 'Could not give the right to release.', 'stage3'); }
  redirect(`/workshop/release-right?${error ? `error=${encodeURIComponent(error)}` : 'status=given'}`);
}
export async function takeBackReleaseRightFormAction(f: FormData) {
  let error = '';
  try { await takeBackReleaseRight(str(f, 'delegationId')); } catch (err) { error = friendlyError(err, 'Could not take the right back.', 'stage3'); }
  redirect(`/workshop/release-right?${error ? `error=${encodeURIComponent(error)}` : 'status=taken-back'}`);
}
