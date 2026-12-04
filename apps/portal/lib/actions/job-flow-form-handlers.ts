'use server';

import { redirect } from 'next/navigation';
import { friendlyError } from '@/lib/errors';
import { collectAndClose, markReady, recordInspection, setJobPeople, signOffOnBehalf, skipInspection, startWork } from './job-flow';

const str = (f: FormData, k: string) => String(f.get(k) ?? '').trim();

async function run(f: FormData, work: (id: string) => Promise<unknown>, fallback: string, status: string): Promise<never> {
  const id = str(f, 'jobCardId');
  let error = '';
  try { await work(id); } catch (err) { error = friendlyError(err, fallback, 'job-flow'); }
  redirect(`/workshop/job-cards/${encodeURIComponent(id)}?${error ? `error=${encodeURIComponent(error)}` : `status=${status}`}#job-flow`);
}

export async function recordInspectionFormAction(f: FormData) {
  await run(f, (id) => recordInspection(id, { byName: str(f, 'byName'), notes: str(f, 'notes') }), 'Could not record the inspection.', 'flow-inspection');
}
export async function skipInspectionFormAction(f: FormData) {
  await run(f, (id) => skipInspection(id, str(f, 'reason')), 'Could not skip the inspection.', 'flow-inspection-skipped');
}
export async function setJobPeopleFormAction(f: FormData) {
  await run(f, (id) => setJobPeople(id, { needsSignOff: f.get('needsSignOff') === 'on', supervisorStaffId: str(f, 'supervisorStaffId') || null, technicianStaffId: str(f, 'technicianStaffId') || null }), 'Could not save the people on this job.', 'flow-people');
}
export async function signOffOnBehalfFormAction(f: FormData) {
  await run(f, (id) => signOffOnBehalf(id, str(f, 'who') === 'technician' ? 'technician' : 'supervisor', str(f, 'reason')), 'Could not record it.', 'flow-signed');
}
export async function startWorkFormAction(f: FormData) {
  await run(f, (id) => startWork(id, str(f, 'reason')), 'Could not start the work.', 'flow-work');
}
export async function markReadyFormAction(f: FormData) {
  await run(f, (id) => markReady(id, str(f, 'reason')), 'Could not mark it ready.', 'flow-ready');
}
export async function collectAndCloseFormAction(f: FormData) {
  await run(f, (id) => collectAndClose(id, str(f, 'collectedByName'), f.get('overCreditLimit') === 'on'), 'Could not close the job.', 'flow-collected');
}
