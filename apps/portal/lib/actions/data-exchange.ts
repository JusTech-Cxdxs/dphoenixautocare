'use server';

/**
 * Data Exchange — bringing existing records in from SAP and spreadsheets.
 *
 * The flow, for every kind of record (lib/data-exchange/fields.ts):
 *   1. upload   the browser reads the file and sends its rows in blocks
 *               (UPLOADING → UPLOADED); nothing live is touched;
 *   2. match    which column feeds which field (auto-matched, SAP names
 *               included; saved as reusable profiles);
 *   3. check    every row checked and matched to existing records, in
 *               batches (VALIDATING → VALIDATED); still nothing live;
 *   4. approve  a second person approves (AWAITING_APPROVAL → APPROVED) —
 *               the person who prepared it cannot, except the master
 *               administrator while roles are empty (audited);
 *   5. load     in batches, locked per import, idempotent, pausable
 *               (LOADING ⇄ PAUSED → COMPLETED);
 *   6. undo     removes exactly what the import created, and empties what it
 *               filled in — refused while anything has been built on it.
 *
 * Every step is in the audit trail; every read and write is fenced to the
 * person's own organisation (myImportJob / exchangeOrg).
 */
import { canRevealPrivate, nextWorkshopNumber } from '@/lib/private-customers';
import { prisma, Prisma } from '@ejo/database';
import { allows, authorize, financeConfirmsImports, getPrincipal, myOrganisationId, refuse, refuseDuringAssist } from '@/lib/authz/server';
import { writeAuditLog } from '@/lib/workshop-core';
import { requireUser } from '@/lib/actions/workshop';
import { lagosYear } from '@/lib/utils/format-date';
import { highestSequence } from '@/lib/recycle-bin/numbers';
import { ENTITIES, autoMap, cleanMapping, isEntityKey, mappingProblems, profileFromMapping, type EntityKey, type Mapping } from '@/lib/data-exchange/fields';
import { moveManyToBinInTx } from '@/lib/recycle-bin/server';
import { checkPartRow, checkSupplierRow } from '@/lib/data-exchange/check-inventory';
import { findCustomers } from '@/lib/data-exchange/lookup-server';
import { measureStagedBytes, refreshStagedBytes, releaseStagedRows, releaseState, stagingDays } from '@/lib/data-exchange/staging-server';
import { readDatabaseSpace } from '@/lib/database-space';
import { AREA_BRANCH_TYPES, branchTypeMismatch } from '@/lib/branch-types';
import { PAUSED_FOR_SPACE, importFits, shouldPauseLoad, stagingFits, type Space } from '@/lib/database-space-core';
import { checkHistoryRows, invoiceTotalsLoaded, invoiceTotalsOfRows, isHistoryEntity, jobTotalsOfRows, loadHistoryRows, voidHistoryBatch, type HistoryJob } from '@/lib/data-exchange/history-server';
import { checkInventoryRows, isInventoryEntity, loadInventoryRows, reverseStockBatch, stockReversalBlockers, stockTotalsOfRows, type InvJob } from '@/lib/data-exchange/inventory-server';
import { checkOpenJobRows, loadOpenJobRows, openJobTotalsLoaded, openJobTotalsOfRows, untouchedSinceImport, type OpenJobsJob } from '@/lib/data-exchange/open-jobs-server';
import { moveImportedJobCardsToBinInTx, moveImportedPlantToBinInTx, moveImportedServicesToBinInTx, moveImportedStaffToBinInTx, moveImportedWarrantyRecordsToBinInTx } from '@/lib/recycle-bin/server';
import { checkStaffRows, loadStaffRows, staffTotalsLoaded, staffTotalsOfRows, staffUntouchedSinceImport } from '@/lib/data-exchange/staff-server';
import { sendStaffAccessEmail } from '@/lib/staff-onboarding';
import { sendCustomerAccessEmail } from '@/lib/customer-access';
import { scopeFor } from '@/lib/authz/catalogue';
import { checkRoundTripRows, loadRoundTripRows, roundTripChanges, roundTripTotals, undoRoundTripBatch } from '@/lib/data-exchange/round-trip-server';
import { isRoundTripEntity } from '@/lib/data-exchange/round-trip';
import { checkPlantKitIssueRows, checkPlantKitRows, checkPlantShipmentRows, checkPlantVehicleRows, isPlantEntity, loadPlantKitIssueRows, loadPlantKitRows, loadPlantShipmentRows, loadPlantVehicleRows, plantTotalsLoaded, plantTotalsOfRows, plantUntouchedSinceImport } from '@/lib/data-exchange/plant-server';
import { checkOpenServiceRows, loadOpenServiceRows, openServiceTotalsLoaded, openServiceTotalsOfRows, serviceUntouchedSinceImport } from '@/lib/data-exchange/open-services-server';
import { checkClaimRows, checkWarrantyRows, claimTotalsLoaded, claimTotalsOfRows, claimUntouchedSinceImport, loadClaimRows, loadWarrantyRows, warrantyTotalsLoaded, warrantyTotalsOfRows, warrantyUntouchedSinceImport, type WarrantyImportJob } from '@/lib/data-exchange/warranties-server';
import { keyVal, newId, writeLoadResults, writeRowResults, type JobForLoad, type LoadRow, type Result, type RowUpdate } from '@/lib/data-exchange/rows-server';
import { checkCustomerRow, checkVehicleRow, phoneKey, type CustomerValues, type Issue, type VehicleValues } from '@/lib/data-exchange/check';

export type ImportStatus = 'UPLOADING' | 'UPLOADED' | 'VALIDATING' | 'VALIDATED' | 'AWAITING_APPROVAL' | 'APPROVED' | 'LOADING' | 'PAUSED' | 'COMPLETED' | 'UNDOING' | 'UNDONE' | 'CANCELLED' | 'FAILED';

class DataExchangeError extends Error {}

/** The database's size against its plan, in a sentence. */
function spaceWords(space: Space): string {
  if (!space.limitBytes) return '';
  return `It uses ${Math.round(space.usedBytes / 1048576).toLocaleString('en-NG')} MB of its ${Math.round(space.limitBytes / 1048576).toLocaleString('en-NG')} MB plan.`;
}

type RoomJob = { entity: string; status: string; goodRows: number; warningRows: number; createdRows?: number; updatedRows?: number; skippedRows?: number };
/** Whether what is left of an import fits in the database's plan; the message says what to do. */
function roomFor(job: RoomJob, space: Space): { ok: boolean; message: string | null } {
  if (job.status === 'PAUSED' && shouldPauseLoad(space)) return { ok: false, message: `The database is nearly full. ${spaceWords(space)} Free space or move it to a bigger plan before resuming.` };
  const left = Math.max(0, job.goodRows + job.warningRows - (job.createdRows ?? 0) - (job.updatedRows ?? 0) - (job.skippedRows ?? 0));
  const fits = importFits(space, job.entity, left, isEntityKey(job.entity) ? ENTITIES[job.entity].plural : 'records');
  return fits.ok ? { ok: true, message: null } : { ok: false, message: fits.message };
}
/** Refuses (in plain words) an import whose records would not fit in the database's plan. */
async function refuseIfNoRoom(job: RoomJob, space: Space): Promise<void> {
  const room = roomFor({ ...job, status: 'CHECK' }, space);
  if (!room.ok) throw new DataExchangeError(room.message ?? 'Not enough database space.');
}

/** Blocks sent from the browser, rows per check / load batch, rows read per undo step. */
const MAX_BLOCK_ROWS = 5000;
const CHECK_BATCH = 2000;
/** How long one check, load or undo request works before answering (blocks are repeated until then). */
const STEP_BUDGET_MS = 2_500;
const LOAD_BATCH = 1000;
const UNDO_BATCH = 500;
const MAX_COLUMNS = 400;
const MAX_CELL = 2000;
const MAX_FILE_ROWS = 1_100_000;
/** One load / check step must finish well inside a serverless function's time. */
const TX = { timeout: 55_000, maxWait: 15_000 } as const;

/** The person and the organisation they are acting for (the platform team: the branch they work in). */
async function exchangeOrg(): Promise<{ userId: string; organisationId: string; isSuperAdmin: boolean }> {
  const me = await requireUser();
  const p = await getPrincipal();
  const organisationId = p.organisationId ?? (await myOrganisationId());
  if (!organisationId) throw new DataExchangeError('Your account is not placed in an organisation yet.');
  return { userId: me.id, organisationId, isSuperAdmin: p.isSuperAdmin };
}

/** An import of the person's own organisation, or "not found" (never another organisation's). */
async function myImportJob(jobId: string) {
  const { organisationId } = await exchangeOrg();
  const job = typeof jobId === 'string' && jobId ? await prisma.importJob.findFirst({ where: { id: jobId, organisationId } }) : null;
  if (!job) throw new DataExchangeError('This import was not found.');
  return job;
}

async function canRun(): Promise<boolean> {
  return allows('dataexchange.import.run');
}
/** May see and act on imports as an approver (which records they may approve depends on the department: approverOf). */
async function canApprove(): Promise<boolean> {
  return allows('dataexchange.import.approve');
}
/** Approves THIS kind of record: the Data Exchange approval plus the owning department's own permission. */
async function approverOf(entity: EntityKey): Promise<boolean> {
  return (await allows('dataexchange.import.approve')) && (await allows(ENTITIES[entity].needs));
}
/** Finance confirms the opening stock value (Finance, or the master administrator while the role is empty). */
async function financeSignatory(userId: string): Promise<boolean> {
  if (await financeConfirmsImports()) return true;
  return Boolean(await prisma.userRole.findFirst({ where: { userId, role: { isSuperAdmin: true } }, select: { userId: true } }));
}
/** The kinds of record this person approves (their department's). */
async function approvableEntities(): Promise<EntityKey[]> {
  const out: EntityKey[] = [];
  for (const e of Object.keys(ENTITIES) as EntityKey[]) if (await approverOf(e)) out.push(e);
  return out;
}
const asEntity = (e: string): EntityKey => (isEntityKey(e) ? e : 'customers');
/** Imports whose totals Finance confirms (opening stock, invoice history): Finance may open these, and only these. */
const financeSigned = (e: string): boolean => Boolean(ENTITIES[asEntity(e)].financeSignOff);
const histJob = (j: { id: string; number: string; organisationId: string; branchId: string | null; sourceSystem: string; createdById: string; defaultKind: string | null }): HistoryJob => ({ id: j.id, number: j.number, organisationId: j.organisationId, branchId: j.branchId, sourceSystem: j.sourceSystem, createdById: j.createdById, defaultKind: j.defaultKind });
const openJobsJob = (j: { id: string; number: string; organisationId: string; branchId: string | null; sourceSystem: string; createdById: string; approvedById: string | null }): OpenJobsJob => ({ id: j.id, number: j.number, organisationId: j.organisationId, branchId: j.branchId, sourceSystem: j.sourceSystem, createdById: j.createdById, approvedById: j.approvedById });
const warrantyJob = (j: { id: string; number: string; organisationId: string; sourceSystem: string; createdById: string; approvedById: string | null }): WarrantyImportJob => ({ id: j.id, number: j.number, organisationId: j.organisationId, sourceSystem: j.sourceSystem, createdById: j.createdById, approvedById: j.approvedById });
const roundTripJob = (j: { id: string; number: string; organisationId: string; branchId: string | null; sourceSystem: string; createdById: string; approvedById: string | null }) => ({ id: j.id, number: j.number, organisationId: j.organisationId, branchId: j.branchId, sourceSystem: j.sourceSystem, createdById: j.createdById, approvedById: j.approvedById });
const invJob = (j: { id: string; number: string; organisationId: string; branchId: string | null; sourceSystem: string; matchMode: string; createdById: string; approvedById: string | null; asOf: Date | null }): InvJob => ({ id: j.id, number: j.number, organisationId: j.organisationId, branchId: j.branchId, sourceSystem: j.sourceSystem, matchMode: j.matchMode, createdById: j.createdById, approvedById: j.approvedById, asOf: j.asOf });

async function nextImportNumber(): Promise<string> {
  const prefix = `IMP-${lagosYear()}-`;
  const rows = await prisma.importJob.findMany({ where: { number: { startsWith: prefix } }, select: { number: true }, orderBy: { number: 'desc' }, take: 1 });
  return `${prefix}${String(highestSequence(prefix, rows.map((r) => r.number)) + 1).padStart(6, '0')}`;
}

// Control characters (and characters Windows forbids) are taken out of a file name before it is stored.
// eslint-disable-next-line no-control-regex
const cleanFileName = (n: string) => String(n ?? '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200) || 'import';

/**
 * Who may sign the second step on their own import: the master
 * administrator while nobody else holds the role, and the people who run a
 * two-person workshop alone (the Owner / MD and the Front Desk (Admin):
 * 'workshop.job.run_alone'). Either way it is recorded, and Integrity sees it.
 */
async function secondSignatureAsMaster(userId: string, jobId: string): Promise<boolean> {
  const master = await prisma.userRole.findFirst({ where: { userId, role: { isSuperAdmin: true } }, select: { userId: true } });
  const alone = master ? false : await allows('workshop.job.run_alone');
  if (!master && !alone) return false;
  await writeAuditLog({ userId, action: 'separation_of_duties.waived', entityType: 'ImportJob', entityId: jobId, metadata: { step: 'import approval', by: master ? 'master administrator' : 'the person who runs the workshop alone' } });
  return true;
}

// ── Lists and one import ────────────────────────────────────────────────

export type ImportJobRow = {
  id: string; number: string; entity: EntityKey; fileName: string; status: ImportStatus; fileRows: number;
  /** Bytes the staged copy of the file takes now (null: not measured yet). */
  stagedBytes: number | null; rowsReleasedAt: Date | null;
  goodRows: number; warningRows: number; rejectedRows: number; duplicateRows: number; createdRows: number; updatedRows: number; skippedRows: number;
  createdBy: string; createdAt: Date; approvedBy: string | null; completedAt: Date | null;
};

export async function listImportJobs(opts: { take?: number; before?: string } = {}): Promise<{ jobs: ImportJobRow[]; canRun: boolean; canApprove: boolean; staging: { days: number; totalBytes: number; canSet: boolean }; space: Space }> {
  const [run, approve] = await Promise.all([canRun(), canApprove()]);
  if (!run && !approve) await authorize('dataexchange.import.run', undefined, 'listImportJobs', 'Only the people who bring records into the system can see imports.');
  const { organisationId } = await exchangeOrg();
  const take = Math.min(Math.max(opts.take ?? 30, 1), 100);
  const jobs = await prisma.importJob.findMany({
    where: { organisationId, ...(opts.before ? { createdAt: { lt: new Date(opts.before) } } : {}) },
    orderBy: { createdAt: 'desc' },
    take,
    select: { id: true, number: true, entity: true, fileName: true, status: true, fileRows: true, goodRows: true, warningRows: true, rejectedRows: true, duplicateRows: true, createdRows: true, updatedRows: true, skippedRows: true, createdAt: true, completedAt: true, stagedBytes: true, rowsReleasedAt: true, createdBy: { select: { fullName: true } }, approvedBy: { select: { fullName: true } } },
  });
  // Imports staged before sizes were recorded: measured a few at a time, then kept.
  for (const j of jobs.filter((x) => x.stagedBytes === null && !['UPLOADING', 'CANCELLED'].includes(x.status)).slice(0, 3)) j.stagedBytes = await refreshStagedBytes(j.id);
  const [org, total, canSet, space] = await Promise.all([
    prisma.organisation.findUnique({ where: { id: organisationId }, select: { importStagingDays: true } }),
    prisma.importJob.aggregate({ where: { organisationId, status: { not: 'CANCELLED' } }, _sum: { stagedBytes: true } }),
    allows('admin.settings.manage'),
    readDatabaseSpace({ fresh: true }),
  ]);
  return {
    canRun: run,
    canApprove: approve,
    staging: { days: stagingDays(org?.importStagingDays), totalBytes: total._sum.stagedBytes ?? 0, canSet },
    space,
    jobs: jobs.map((j) => ({ ...j, entity: (isEntityKey(j.entity) ? j.entity : 'customers') as EntityKey, status: j.status as ImportStatus, createdBy: j.createdBy.fullName, approvedBy: j.approvedBy?.fullName ?? null })),
  };
}

export type ImportJobDetail = ImportJobRow & {
  headers: string[];
  mapping: Mapping | null;
  matchMode: 'ADD_ONLY' | 'FILL_BLANKS' | 'UPDATE';
  sourceSystem: 'SAP' | 'LEGACY';
  possibleDuplicates: 'SKIP' | 'ADD';
  matchedRows: number;
  error: string | null;
  createdById: string;
  approvedAt: Date | null;
  submittedAt: Date | null;
  undoneAt: Date | null;
  preview: { rowNumber: number; cells: string[] }[];
  problems: { rowNumber: number; status: string; issues: Issue[]; matchedBy: string | null }[];
  possible: { rowNumber: number; cells: string[]; matchedId: string | null; matchedBy: string | null }[];
  progress: Record<string, number>;
  profiles: { id: string; name: string; mapping: Record<string, string> }[];
  sameFileBefore: { id: string; number: string; status: string } | null;
  branch: { id: string; name: string } | null;
  asOf: Date | null;
  totals: { check?: { lines: number; quantity: number; value: number; estimates?: number; vehicles?: number; parts?: number; notActive?: number; bookings?: number; inWorkshop?: number; counts?: Record<string, number>; noRole?: number; branches?: number; accepted?: number; withProvider?: number; from?: string | null; to?: string | null }; loaded?: { lines: number; quantity: number; value: number }; receipts?: { id: string; number: string }[] } | null;
  signedOff: { by: string; at: Date } | null;
  /** A staff import (P7): its accounts now, and how many have been invited. */
  staffAccounts: { accounts: number; invited: number } | null;
  /** A customers import (B): who can be invited to the customer portal, who has been, and who has no email (reached by phone). */
  customerPortal: { withEmail: number; invited: number; waiting: number; noEmail: number; alreadyIn: number } | null;
  /** The staged copy of the file: its size, whether it was released (by whom), and when it will be. */
  staged: { bytes: number | null; releasedAt: Date | null; releasedBy: string | null; releasable: boolean; why: string | null; dueAt: Date | null; days: number };
  me: { id: string; canRun: boolean; canApprove: boolean; /** May approve an import they prepared themselves. */ isMaster: boolean; /** …because they run a two-person workshop alone. */ runsAlone: boolean; canSignOff: boolean; canInvite: boolean; canInvitePortal: boolean };
  /** Whether what is left to load fits in the database's plan (checked before sending, approving, loading and resuming). */
  room: { ok: boolean; message: string | null };
};

export async function getImportJob(jobId: string): Promise<ImportJobDetail> {
  const [run, approve, finance] = await Promise.all([canRun(), canApprove(), financeConfirmsImports()]);
  if (!run && !approve && !finance) await authorize('dataexchange.import.run', undefined, 'getImportJob', 'Only the people who bring records into the system can see imports.');
  const job = await myImportJob(jobId);
  // Finance opens the imports whose totals it confirms (opening stock, invoice history) — never a file of customers.
  if (!run && !approve && !financeSigned(job.entity)) throw new DataExchangeError('This import was not found.');
  const me = await exchangeOrg();
  const entity = asEntity(job.entity);
  const [approveThis, signOff, branch, signer, releaser, org] = await Promise.all([
    approverOf(entity), financeSignatory(me.userId),
    job.branchId ? prisma.branch.findUnique({ where: { id: job.branchId }, select: { id: true, name: true } }) : null,
    job.signedOffById ? prisma.user.findUnique({ where: { id: job.signedOffById }, select: { fullName: true } }) : null,
    job.rowsReleasedById ? prisma.user.findUnique({ where: { id: job.rowsReleasedById }, select: { fullName: true } }) : null,
    prisma.organisation.findUnique({ where: { id: job.organisationId }, select: { importStagingDays: true } }),
  ]);
  const days = stagingDays(org?.importStagingDays);
  const rel = releaseState(job, days);
  const runsAlone = await allows('workshop.job.run_alone');
  const stagedBytes = job.stagedBytes ?? (['UPLOADING', 'CANCELLED'].includes(job.status) ? null : await refreshStagedBytes(job.id));
  const [createdBy, approvedBy, preview, problems, possible, groups, profiles, sameFileBefore, master] = await Promise.all([
    prisma.user.findUnique({ where: { id: job.createdById }, select: { fullName: true } }),
    job.approvedById ? prisma.user.findUnique({ where: { id: job.approvedById }, select: { fullName: true } }) : null,
    prisma.importRow.findMany({ where: { jobId: job.id }, orderBy: { rowNumber: 'asc' }, take: 5, select: { rowNumber: true, cells: true } }),
    prisma.importRow.findMany({ where: { jobId: job.id, status: { in: ['REJECTED', 'DUPLICATE', 'WARNING'] } }, orderBy: [{ status: 'asc' }, { rowNumber: 'asc' }], take: 60, select: { rowNumber: true, status: true, issues: true, matchedBy: true } }),
    prisma.importRow.findMany({ where: { jobId: job.id, matchedBy: 'phone' }, orderBy: { rowNumber: 'asc' }, take: 30, select: { rowNumber: true, cells: true, matchedId: true, matchedBy: true } }),
    prisma.importRow.groupBy({ by: ['status'], where: { jobId: job.id }, _count: { _all: true } }),
    prisma.importMappingProfile.findMany({ where: { organisationId: me.organisationId, entity }, orderBy: { name: 'asc' }, take: 50, select: { id: true, name: true, mapping: true } }),
    prisma.importJob.findFirst({ where: { organisationId: me.organisationId, entity, fileSha256: job.fileSha256, id: { not: job.id }, status: { notIn: ['CANCELLED', 'UNDONE'] } }, orderBy: { createdAt: 'desc' }, select: { id: true, number: true, status: true } }),
    prisma.userRole.findFirst({ where: { userId: me.userId, role: { isSuperAdmin: true } }, select: { userId: true } }),
  ]);
  return {
    id: job.id, number: job.number, entity, fileName: job.fileName, status: job.status as ImportStatus, fileRows: job.fileRows,
    stagedBytes, rowsReleasedAt: job.rowsReleasedAt,
    goodRows: job.goodRows, warningRows: job.warningRows, rejectedRows: job.rejectedRows, duplicateRows: job.duplicateRows, matchedRows: job.matchedRows,
    createdRows: job.createdRows, updatedRows: job.updatedRows, skippedRows: job.skippedRows,
    createdBy: createdBy?.fullName ?? 'Someone', createdById: job.createdById, createdAt: job.createdAt, approvedBy: approvedBy?.fullName ?? null, approvedAt: job.approvedAt,
    submittedAt: job.submittedAt, completedAt: job.completedAt, undoneAt: job.undoneAt, error: job.error,
    headers: Array.isArray(job.headers) ? (job.headers as unknown[]).map(String) : [],
    mapping: (job.mapping as Mapping | null) ?? null,
    matchMode: job.matchMode === 'FILL_BLANKS' || job.matchMode === 'UPDATE' ? job.matchMode : 'ADD_ONLY',
    sourceSystem: job.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP',
    possibleDuplicates: job.possibleDuplicates === 'ADD' ? 'ADD' : 'SKIP',
    preview: preview.map((r) => ({ rowNumber: r.rowNumber, cells: (r.cells as unknown[]).map((c) => String(c ?? '')) })),
    problems: problems.map((r) => ({ rowNumber: r.rowNumber, status: r.status, issues: (r.issues as Issue[] | null) ?? [], matchedBy: r.matchedBy })),
    possible: possible.map((r) => ({ rowNumber: r.rowNumber, cells: (r.cells as unknown[]).map((c) => String(c ?? '')), matchedId: r.matchedId, matchedBy: r.matchedBy })),
    progress: Object.fromEntries(groups.map((g) => [g.status, g._count._all])),
    profiles: profiles.map((p) => ({ id: p.id, name: p.name, mapping: (p.mapping as Record<string, string>) ?? {} })),
    sameFileBefore,
    branch: branch ?? null,
    asOf: job.asOf,
    totals: (job.totals as ImportJobDetail['totals']) ?? null,
    signedOff: job.signedOffAt ? { by: signer?.fullName ?? 'Finance', at: job.signedOffAt } : null,
    staffAccounts: job.entity === 'staff' && job.status === 'COMPLETED' ? await staffAccountsOf(job.id) : null,
    customerPortal: job.entity === 'customers' && job.status === 'COMPLETED' ? await customerPortalOf(job.id, job.organisationId) : null,
    staged: { bytes: stagedBytes, releasedAt: job.rowsReleasedAt, releasedBy: job.rowsReleasedAt ? releaser?.fullName ?? 'the daily clean-up' : null, releasable: rel.releasable, why: rel.why, dueAt: rel.dueAt, days },
    me: { id: me.userId, canRun: run, canApprove: approve && approveThis, isMaster: Boolean(master) || runsAlone, runsAlone: runsAlone && !master, canSignOff: financeSigned(entity) && signOff, canInvite: entity === 'staff' && (await getPrincipal().then((pr) => pr.isSuperAdmin || scopeFor(pr, 'admin.users.manage') === 'ALL')), canInvitePortal: entity === 'customers' && (await allows('crm.manage')) },
    room: ['VALIDATED', 'AWAITING_APPROVAL', 'APPROVED', 'PAUSED'].includes(job.status) ? roomFor(job, await readDatabaseSpace({ fresh: true })) : { ok: true, message: null },
  };
}

// ── 1. Upload ───────────────────────────────────────────────────────────

/** Starts an import: the file's name, fingerprint, headers and row count, read in the browser. */
export async function createImportJob(input: { entity: string; fileName: string; fileSha256: string; headers: string[]; fileRows: number; sourceSystem?: string; branchId?: string; asOf?: string; defaultKind?: string }): Promise<{ id: string; number: string; sameFileBefore: { number: string } | null }> {
  await authorize('dataexchange.import.run', undefined, 'createImportJob', 'Only the people who bring records into the system can start an import.');
  const { userId, organisationId } = await exchangeOrg();
  if (!isEntityKey(input.entity)) throw new DataExchangeError('Choose what the file holds.');
  const name = cleanFileName(input.fileName);
  if (!/\.(csv|txt|xlsx)$/i.test(name)) throw new DataExchangeError('Choose a CSV file or an Excel workbook (.xlsx). Macro workbooks (.xlsm) and old .xls files are not accepted — save as .xlsx or CSV.');
  const sha = String(input.fileSha256 ?? '').toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new DataExchangeError('The file could not be read. Choose it again.');
  const headers = (Array.isArray(input.headers) ? input.headers : []).slice(0, MAX_COLUMNS).map((h, i) => String(h ?? '').replace(/\s+/g, ' ').trim().slice(0, 120) || `Column ${i + 1}`);
  if (!headers.length || headers.every((h) => /^Column \d+$/.test(h))) throw new DataExchangeError('The first row of the file must hold the column names (headers).');
  // The browser starts the import as soon as it has read the headers; the real count is set when the upload finishes.
  const fileRows = Math.max(0, Math.trunc(Number(input.fileRows)) || 0);
  if (fileRows > MAX_FILE_ROWS) throw new DataExchangeError(`The file has more than ${MAX_FILE_ROWS.toLocaleString('en-NG')} rows. Split it into smaller files.`);
  const entity = input.entity;
  // Parts and stock load into one branch of the person's own organisation.
  let branchId: string | null = null;
  if (ENTITIES[entity].branch) {
    const b = typeof input.branchId === 'string' && input.branchId ? await prisma.branch.findFirst({ where: { id: input.branchId, businessUnit: { organisationId } }, select: { id: true, name: true, type: true } }) : null;
    if (!b) throw new DataExchangeError(entity === 'invoices' ? 'Choose the branch whose sales these invoices were.' : entity === 'jobs' ? 'Choose the workshop these jobs were done at.' : 'Choose the branch whose Store this file belongs to.');
    // Parts, stock and invoices belong to a branch that keeps a store; job history to a workshop: never an assembly plant (lib/branch-types.ts).
    const mismatch = branchTypeMismatch(ENTITIES[entity].branchArea ?? 'store', b.name, b.type);
    if (mismatch) throw new DataExchangeError(mismatch);
    // And a branch this person may bring records into (a Branch Administrator: their own branch only).
    if (!(await allows('dataexchange.import.run', { branchId: b.id }))) throw new DataExchangeError(`You may bring records into your own branch only, not ${b.name}.`);
    branchId = b.id;
  }
  // Opening stock: the cut-over date it was counted at (not in the future).
  let asOf: Date | null = null;
  if (entity === 'stock') {
    const d = input.asOf ? new Date(`${String(input.asOf).slice(0, 10)}T12:00:00+01:00`) : new Date();
    if (Number.isNaN(d.getTime()) || d.getTime() > Date.now() + 36 * 3600_000 || d.getFullYear() < 2000) throw new DataExchangeError('Choose the date the stock was counted (today or earlier).');
    asOf = d;
  }
  // Registers: the register the whole file is, when it has no column for it (Production, QC, PDI).
  const defaultKind = entity === 'registers' && ['PRODUCTION', 'QC', 'PDI'].includes(String(input.defaultKind)) ? String(input.defaultKind) : null;
  const before = await prisma.importJob.findFirst({ where: { organisationId, entity, fileSha256: sha, status: { notIn: ['CANCELLED', 'UNDONE'] } }, orderBy: { createdAt: 'desc' }, select: { number: true } });
  let job: { id: string; number: string } | null = null;
  for (let attempt = 0; attempt < 4 && !job; attempt += 1) {
    try {
      job = await prisma.importJob.create({
        data: { number: await nextImportNumber(), organisationId, entity, fileName: name, fileSha256: sha, fileRows, headers, mapping: autoMap(entity, headers), sourceSystem: input.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP', createdById: userId, branchId, asOf, defaultKind },
        select: { id: true, number: true },
      });
    } catch (err) {
      if ((err as { code?: string }).code !== 'P2002') throw err; // two imports started at the same moment: next number
    }
  }
  if (!job) throw new DataExchangeError('The import could not be started. Try again.');
  await writeAuditLog({ userId, action: 'data_exchange.started', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, entity: ENTITIES[entity].label, file: name, rows: fileRows, columns: headers.length, ...(before ? { sameFileAs: before.number } : {}) } });
  return { ...job, sameFileBefore: before };
}

/** One block of rows, as read in the browser (rowNumber = the line in the file; the header is line 1). Safe to send twice. */
export async function appendImportRows(jobId: string, rows: { rowNumber: number; cells: string[] }[]): Promise<{ received: number; stop?: string }> {
  await authorize('dataexchange.import.run', undefined, 'appendImportRows', 'Only the people who bring records into the system can upload a file.');
  const job = await myImportJob(jobId);
  if (job.status !== 'UPLOADING') throw new DataExchangeError('This import is no longer receiving rows.');
  if (!Array.isArray(rows) || rows.length > MAX_BLOCK_ROWS) throw new DataExchangeError(`Send at most ${MAX_BLOCK_ROWS} rows at a time.`);
  const width = Array.isArray(job.headers) ? (job.headers as unknown[]).length : 0;
  const data: Prisma.ImportRowCreateManyInput[] = [];
  for (const r of rows) {
    const n = Math.trunc(Number(r?.rowNumber));
    if (!Number.isFinite(n) || n < 2 || n > MAX_FILE_ROWS + 1 || !Array.isArray(r.cells)) continue;
    data.push({ jobId: job.id, rowNumber: n, cells: r.cells.slice(0, width).map((c) => String(c ?? '').slice(0, MAX_CELL)) });
  }
  if (!data.length) return { received: 0 };
  // Returned, not thrown: the person must read why (a thrown message is hidden in production, and the upload would retry it).
  const room = stagingFits(await readDatabaseSpace(), data.length);
  if (!room.ok) return { received: 0, stop: room.message };
  const res = await prisma.importRow.createMany({ data, skipDuplicates: true });
  return { received: res.count };
}

/** The whole file has been sent: count what arrived, and offer the column matching. */
export async function finishImportUpload(jobId: string): Promise<{ rows: number }> {
  await authorize('dataexchange.import.run', undefined, 'finishImportUpload', 'Only the people who bring records into the system can upload a file.');
  const job = await myImportJob(jobId);
  if (job.status !== 'UPLOADING') return { rows: job.fileRows };
  const rows = await prisma.importRow.count({ where: { jobId: job.id } });
  if (!rows) throw new DataExchangeError('No rows arrived. Choose the file again.');
  await prisma.importJob.updateMany({ where: { id: job.id, status: 'UPLOADING' }, data: { status: 'UPLOADED', fileRows: rows, stagedBytes: await measureStagedBytes(job.id) } });
  await writeAuditLog({ userId: job.createdById, action: 'data_exchange.uploaded', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, rows } });
  return { rows };
}

// ── 2. Match columns ────────────────────────────────────────────────────

/** Which column feeds which field, and how matches are treated. Any earlier checking is redone. */
export async function saveImportMapping(jobId: string, input: { mapping: Record<string, unknown>; matchMode?: string; sourceSystem?: string; possibleDuplicates?: string; saveAsProfile?: string }): Promise<{ problems: string[] }> {
  await authorize('dataexchange.import.run', undefined, 'saveImportMapping', 'Only the people who bring records into the system can match the columns.');
  const job = await myImportJob(jobId);
  const { userId, organisationId } = await exchangeOrg();
  if (!['UPLOADED', 'VALIDATING', 'VALIDATED'].includes(job.status)) throw new DataExchangeError('The columns can only be changed before the import is sent for approval.');
  const entity = job.entity as EntityKey;
  const headers = (job.headers as unknown[]).map(String);
  const mapping = cleanMapping(entity, input.mapping, headers.length);
  const problems = mappingProblems(entity, mapping);
  // An update from an edited export (P10): only the lists an export writes, and only with the EJO record matched.
  const matchMode = input.matchMode === 'FILL_BLANKS' ? 'FILL_BLANKS' : input.matchMode === 'UPDATE' && isRoundTripEntity(entity) ? 'UPDATE' : 'ADD_ONLY';
  if (input.matchMode === 'UPDATE' && !isRoundTripEntity(entity)) problems.push(`Updating from an edited export is for customers, vehicles, parts and suppliers, not ${ENTITIES[entity].plural}.`);
  // Or SAP's own extract (C1b): each row found by its SAP number (KUNNR, EQUNR, LIFNR, MATNR), and only by it.
  if (matchMode === 'UPDATE' && mapping.ejoRecord == null && !(input.sourceSystem !== 'LEGACY' && mapping.externalId != null)) problems.push(input.sourceSystem === 'LEGACY' ? 'Match the “EJO record” column: each row is found by it, and only by it.' : 'Match the “EJO record” column (an edited export from EJO) or the SAP number column (SAP’s own file): each row is found by it, and only by it.');
  if (problems.length) return { problems };
  await prisma.$transaction(async (tx) => {
    const moved = await tx.importJob.updateMany({
      where: { id: job.id, status: job.status },
      data: {
        mapping, status: 'UPLOADED', error: null,
        matchMode,
        sourceSystem: input.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP',
        possibleDuplicates: input.possibleDuplicates === 'ADD' ? 'ADD' : 'SKIP',
        goodRows: 0, warningRows: 0, rejectedRows: 0, duplicateRows: 0, matchedRows: 0,
      },
    });
    if (!moved.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
    if (job.status !== 'UPLOADED') await tx.importRow.updateMany({ where: { jobId: job.id }, data: { status: 'PENDING', issues: Prisma.DbNull, matchedId: null, matchedBy: null, keys: [], changes: Prisma.DbNull } });
  }, TX);
  const profileName = String(input.saveAsProfile ?? '').replace(/\s+/g, ' ').trim().slice(0, 80);
  if (profileName) {
    const saved = profileFromMapping(mapping, headers);
    await prisma.importMappingProfile.upsert({
      where: { organisationId_entity_name: { organisationId, entity, name: profileName } },
      create: { organisationId, entity, name: profileName, mapping: saved, createdById: userId },
      update: { mapping: saved },
    });
  }
  await writeAuditLog({ userId, action: 'data_exchange.columns_matched', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, fields: Object.values(mapping).filter((v) => v !== null).length, matchMode: matchMode === 'FILL_BLANKS' ? 'fill blanks' : matchMode === 'UPDATE' ? 'update from an edited export' : 'add new only', ...(profileName ? { savedAs: profileName } : {}) } });
  return { problems: [] };
}

// ── 3. Check ────────────────────────────────────────────────────────────

/** Existing vehicles these keys point at (SAP number within the organisation, VIN, plate — the last two are unique on the platform). */
async function findVehicles(db: Prisma.TransactionClient | typeof prisma, organisationId: string, source: string, keys: { ext: string[]; vin: string[]; plate: string[] }) {
  const [byExt, byVin, byPlate] = await Promise.all([
    keys.ext.length ? db.customerVehicle.findMany({ where: { externalSource: source, externalId: { in: keys.ext }, customer: { organisationId } }, select: { id: true, externalId: true } }) : [],
    keys.vin.length ? db.customerVehicle.findMany({ where: { chassisNumber: { in: keys.vin } }, select: { id: true, chassisNumber: true, customer: { select: { organisationId: true } } } }) : [],
    keys.plate.length
      ? db.$queryRaw<{ id: string; k: string; org: string }[]>`
          SELECT v.id, upper(regexp_replace(v."plateNumber", '[\\s-]', '', 'g')) AS k, c."organisationId" AS org
            FROM customer_vehicles v JOIN customers c ON c.id = v."customerId"
           WHERE upper(regexp_replace(coalesce(v."plateNumber", ''), '[\\s-]', '', 'g')) = ANY(${keys.plate}::text[])`
      : [],
  ]);
  return {
    ext: new Map(byExt.map((v) => [String(v.externalId).toUpperCase(), v.id])),
    vin: new Map(byVin.map((v) => [String(v.chassisNumber), { id: v.id, sameOrg: v.customer.organisationId === organisationId }])),
    plate: new Map(byPlate.map((v) => [v.k, { id: v.id, sameOrg: v.org === organisationId }])),
  };
}


/** Checks the next batch of rows (call until done). Nothing live is changed. */
/**
 * Checks the next block of rows. `after` is the last row number the page saw
 * checked: reading on from it through the (job, row number) index keeps
 * every block equally quick however large the file (and whatever the
 * planner's statistics on a freshly staged file). One block at a time per
 * import, under the import's lock, so two open pages never check the same
 * rows twice.
 */
export async function checkImportBatch(jobId: string, after = 0): Promise<{ done: boolean; checked: number; total: number; last: number }> {
  await authorize('dataexchange.import.run', undefined, 'checkImportBatch', 'Only the people who bring records into the system can check a file.');
  const job = await myImportJob(jobId);
  if (!['UPLOADED', 'VALIDATING'].includes(job.status)) return { done: true, checked: job.fileRows, total: job.fileRows, last: 0 };
  const entity = job.entity as EntityKey;
  const mapping = (job.mapping as Mapping | null) ?? {};
  if (mappingProblems(entity, mapping).length) throw new DataExchangeError('Match the columns first.');
  if (job.status === 'UPLOADED') await prisma.importJob.updateMany({ where: { id: job.id, status: 'UPLOADED' }, data: { status: 'VALIDATING' } });

  // Blocks of rows until about two seconds have passed: few, steady requests whatever the speed of the
  // server, well inside the flood limit on submissions (middleware.ts), and the bar still moves often.
  let last = Number.isInteger(after) && after > 0 ? after : 0;
  const next = (gt: number) => prisma.importRow.findMany({ where: { jobId: job.id, status: 'PENDING', rowNumber: { gt } }, orderBy: { rowNumber: 'asc' }, take: CHECK_BATCH, select: { id: true, rowNumber: true, cells: true } });
  const begun = Date.now();
  for (;;) {
    // Nothing after the page's place (another page checked them, or the place is stale): start again from the top.
    let rows = await next(last);
    if (!rows.length && last > 0) rows = await next(0);
    if (!rows.length) break;
    last = rows[rows.length - 1]!.rowNumber;
    const updates: RowUpdate[] = [];
    if (job.matchMode === 'UPDATE' && isRoundTripEntity(entity)) {
      updates.push(...(await checkRoundTripRows(entity, roundTripJob(job), mapping, rows)));
    } else if (isHistoryEntity(entity)) {
      updates.push(...(await checkHistoryRows(entity, histJob(job), mapping, rows)));
    } else if (entity === 'openJobs') {
      updates.push(...(await checkOpenJobRows(openJobsJob(job), mapping, rows)));
    } else if (entity === 'staff') {
      updates.push(...(await checkStaffRows(warrantyJob(job), mapping, rows)));
    } else if (entity === 'openServices') {
      updates.push(...(await checkOpenServiceRows(openJobsJob(job), mapping, rows)));
    } else if (entity === 'plantShipments') {
      updates.push(...(await checkPlantShipmentRows(openJobsJob(job), mapping, rows)));
    } else if (entity === 'plantVehicles') {
      updates.push(...(await checkPlantVehicleRows(openJobsJob(job), mapping, rows)));
    } else if (entity === 'plantKits') {
      updates.push(...(await checkPlantKitRows(openJobsJob(job), mapping, rows)));
    } else if (entity === 'plantKitIssues') {
      updates.push(...(await checkPlantKitIssueRows(openJobsJob(job), mapping, rows)));
    } else if (entity === 'warranties') {
      updates.push(...(await checkWarrantyRows(warrantyJob(job), mapping, rows)));
    } else if (entity === 'claims') {
      updates.push(...(await checkClaimRows(warrantyJob(job), mapping, rows)));
    } else if (isInventoryEntity(entity)) {
      updates.push(...(await checkInventoryRows(entity, invJob(job), mapping, rows)));
    } else if (entity === 'customers') {
      const checked = rows.map((r) => ({ r, c: checkCustomerRow(r.cells as unknown[], mapping) }));
      const found = await findCustomers(prisma, job.organisationId, job.sourceSystem, {
        ext: checked.map((x) => keyVal(x.c.keys, 'ext')).filter((v): v is string => Boolean(v)),
        email: checked.map((x) => x.c.values?.email).filter((v): v is string => Boolean(v)),
        phone: checked.map((x) => keyVal(x.c.keys, 'phone')).filter((v): v is string => Boolean(v)),
      });
      for (const { r, c } of checked) {
        const issues = [...c.issues];
        let status: string = c.status;
        let matchedId: string | null = null;
        let matchedBy: string | null = null;
        const ext = keyVal(c.keys, 'ext');
        const email = c.values?.email ?? null;
        const ph = keyVal(c.keys, 'phone');
        if (status !== 'REJECTED') {
          if (ext && found.ext.has(ext)) { matchedId = found.ext.get(ext)!; matchedBy = 'ext'; }
          else if (email && found.email.has(email)) {
            const hit = found.email.get(email)!;
            if (hit.sameOrg) { matchedId = hit.id; matchedBy = 'email'; }
            else { issues.push({ field: 'email', level: 'warning', message: 'This email is already registered on the platform for another organisation, so the customer will be added without it.' }); status = 'WARNING'; }
          } else if (ph && found.phone.has(ph.slice(-10))) {
            matchedId = found.phone.get(ph.slice(-10))!; matchedBy = 'phone';
            issues.push({ field: 'phone', level: 'warning', message: 'Possibly an existing customer (same phone number, no matching customer number or email). See “Possible duplicates”.' });
            status = 'WARNING';
          }
        }
        updates.push({ id: r.id, status, issues, matchedId, matchedBy, keys: c.keys });
      }
    } else {
      const checked = rows.map((r) => ({ r, c: checkVehicleRow(r.cells as unknown[], mapping) }));
      const cust = await findCustomers(prisma, job.organisationId, job.sourceSystem, {
        ext: checked.map((x) => x.c.values?.customer.externalId?.toUpperCase()).filter((v): v is string => Boolean(v)),
        email: checked.map((x) => x.c.values?.customer.email).filter((v): v is string => Boolean(v)),
        phone: checked.map((x) => x.c.values?.customer.phone).filter((v): v is string => Boolean(v)),
      });
      const veh = await findVehicles(prisma, job.organisationId, job.sourceSystem, {
        ext: checked.map((x) => keyVal(x.c.keys, 'ext')).filter((v): v is string => Boolean(v)),
        vin: checked.map((x) => keyVal(x.c.keys, 'vin')).filter((v): v is string => Boolean(v)),
        plate: checked.map((x) => keyVal(x.c.keys, 'plate')).filter((v): v is string => Boolean(v)),
      });
      for (const { r, c } of checked) {
        const issues = [...c.issues];
        let status: string = c.status;
        let matchedId: string | null = null;
        let matchedBy: string | null = null;
        if (status !== 'REJECTED' && c.values) {
          const k = c.values.customer;
          const owner = (k.externalId && cust.ext.get(k.externalId.toUpperCase())) || (k.email && cust.email.get(k.email)?.sameOrg ? cust.email.get(k.email)!.id : null) || (k.phone && cust.phone.get(k.phone.slice(-10))) || null;
          if (!owner) { issues.push({ field: 'customer', level: 'error', message: 'The customer was not found. Import the customers file first, or check the customer number, email or phone.' }); status = 'REJECTED'; }
          const ext = keyVal(c.keys, 'ext');
          const vin = keyVal(c.keys, 'vin');
          const plate = keyVal(c.keys, 'plate');
          const hit = (ext && veh.ext.has(ext) ? { id: veh.ext.get(ext)!, sameOrg: true, by: 'ext' } : null)
            ?? (vin && veh.vin.has(vin) ? { ...veh.vin.get(vin)!, by: 'vin' } : null)
            ?? (plate && veh.plate.has(plate) ? { ...veh.plate.get(plate)!, by: 'plate' } : null);
          if (status !== 'REJECTED' && hit) {
            if (!hit.sameOrg) { issues.push({ field: hit.by === 'plate' ? 'plateNumber' : 'chassisNumber', level: 'error', message: `This ${hit.by === 'plate' ? 'plate' : 'chassis number'} is already registered on the platform for another organisation.` }); status = 'REJECTED'; }
            else { matchedId = hit.id; matchedBy = hit.by; }
          }
        }
        updates.push({ id: r.id, status, issues, matchedId, matchedBy, keys: c.keys });
      }
    }
    await prisma.$transaction(async (tx) => { await writeRowResults(tx, updates, 'PENDING'); }, TX);
    if (Date.now() - begun > STEP_BUDGET_MS) break;
  }

  const pending = await prisma.importRow.count({ where: { jobId: job.id, status: 'PENDING' } });
  if (pending > 0) return { done: false, checked: job.fileRows - pending, total: job.fileRows, last };

  // The whole file is checked: the second copy of the same customer or vehicle in the file is a duplicate (the first one loads).
  await prisma.$transaction(async (tx) => {
    const strong = { staff: ['email', 'emp'], customers: ['ext', 'email', 'ejo'], vehicles: ['ext', 'vin', 'plate', 'ejo'], suppliers: ['ext', 'name', 'ejo'], parts: ['ext', 'part', 'ejo'], stock: ['line', 'serial'], invoices: ['inv'], jobs: ['job'], openJobs: ['job', 'vin', 'plate'], openServices: ['svc', 'vin', 'plate'], warranties: ['wty'], claims: ['claim'], registers: ['check'], plantShipments: ['shp', 'bl'], plantVehicles: ['vin'], plantKits: ['vin'], plantKitIssues: ['issue'] }[entity];
    const dups = await tx.$queryRaw<{ id: string; first: number; key: string }[]>`
      WITH k AS (
        SELECT r.id, r."rowNumber", unnest(r.keys) AS key FROM import_rows r WHERE r."jobId" = ${job.id} AND r.status IN ('GOOD', 'WARNING')
      ), f AS (
        SELECT key, min("rowNumber") AS first FROM k WHERE split_part(key, ':', 1) = ANY(${strong}::text[]) GROUP BY key HAVING count(*) > 1
      )
      SELECT DISTINCT ON (k.id) k.id, f.first, k.key FROM k JOIN f ON f.key = k.key WHERE k."rowNumber" > f.first ORDER BY k.id, f.first`;
    if (dups.length) {
      const words: Record<string, string> = { ext: entity === 'parts' ? 'part number (SAP material number)' : entity === 'suppliers' ? 'supplier number' : 'customer number', email: 'email', vin: 'chassis number', plate: 'plate', name: 'name', part: 'part number', line: 'part, batch and storage location', serial: 'serial number', inv: 'invoice number', check: 'register, chassis number, date and station', job: 'job number', emp: 'employee ID', svc: 'booking or service number', wty: 'warranty number', claim: 'claim number', shp: 'shipment reference', bl: 'bill of lading', issue: 'kit, kind, part, case and description', ejo: 'EJO record' };
      const existing = await tx.importRow.findMany({ where: { id: { in: dups.map((d) => d.id) } }, select: { id: true, issues: true, keys: true, matchedId: true, matchedBy: true } });
      const byId = new Map(existing.map((e) => [e.id, e]));
      await writeRowResults(tx, dups.map((d) => {
        const e = byId.get(d.id)!;
        const kind = d.key.split(':')[0]!;
        return { id: d.id, status: 'DUPLICATE', matchedId: e.matchedId, matchedBy: e.matchedBy, keys: e.keys, issues: [...((e.issues as Issue[] | null) ?? []), { field: kind, level: 'error', message: `Same ${words[kind] ?? kind} as row ${d.first} of the file; only the first is loaded.` }] };
      }));
    }
    const counts = await tx.importRow.groupBy({ by: ['status'], where: { jobId: job.id }, _count: { _all: true } });
    const n = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
    const matched = await tx.importRow.count({ where: { jobId: job.id, matchedId: { not: null }, status: { in: ['GOOD', 'WARNING'] } } });
    await tx.importJob.updateMany({ where: { id: job.id, status: 'VALIDATING' }, data: { status: 'VALIDATED', goodRows: n('GOOD'), warningRows: n('WARNING'), rejectedRows: n('REJECTED'), duplicateRows: n('DUPLICATE'), matchedRows: entity === 'stock' ? 0 : matched } });
  }, TX);
  // An update from an edited export: how many records change, and which fields.
  if (job.matchMode === 'UPDATE' && isRoundTripEntity(entity)) {
    const check = await roundTripTotals(job.id);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  // Opening stock: the quantity and value that will load, to reconcile against SAP before approving.
  if (entity === 'stock') {
    const check = await stockTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  // Invoice history: how many invoices, how much, over which years — to reconcile with SAP before approving.
  if (entity === 'invoices') {
    const check = await invoiceTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  // Open job cards: how many, the estimates and the opening payments Finance will confirm.
  if (entity === 'openJobs') {
    const check = await openJobTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  // Warranties: how many, on vehicles and parts, still in force. Open claims: how many, the amount claimed and accepted.
  if (entity === 'staff') {
    const check = await staffTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  // The plant: how many shipments, vehicles by stage, kits and issues by status — to compare with SAP and the plant's registers.
  if (isPlantEntity(entity)) {
    const check = await plantTotalsOfRows(entity, job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  if (entity === 'openServices') {
    const check = await openServiceTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  if (entity === 'warranties') {
    const check = await warrantyTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  if (entity === 'claims') {
    const check = await claimTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  // Job history: how many past jobs, over which dates — to reconcile with SAP's order list before approving.
  if (entity === 'jobs') {
    const check = await jobTotalsOfRows(job.id, mapping, ['GOOD', 'WARNING']);
    await prisma.importJob.update({ where: { id: job.id }, data: { totals: { check } } });
  }
  const counted = await prisma.importJob.findUnique({ where: { id: job.id }, select: { goodRows: true, warningRows: true, rejectedRows: true, duplicateRows: true, matchedRows: true } });
  await writeAuditLog({ userId: (await exchangeOrg()).userId, action: 'data_exchange.checked', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, ...counted } });
  return { done: true, checked: job.fileRows, total: job.fileRows, last };
}

// ── 4. Approval ─────────────────────────────────────────────────────────

export async function submitImportForApproval(jobId: string): Promise<void> {
  await authorize('dataexchange.import.run', undefined, 'submitImportForApproval', 'Only the people who bring records into the system can send an import for approval.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  if (job.status !== 'VALIDATED') throw new DataExchangeError('Check the file first.');
  if (job.goodRows + job.warningRows === 0) throw new DataExchangeError('No row of this file can be loaded. Fix the rejected rows and upload the file again.');
  await refuseIfNoRoom(job, await readDatabaseSpace({ fresh: true }));
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'VALIDATED' }, data: { status: 'AWAITING_APPROVAL', submittedAt: new Date(), error: null } });
  if (!res.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
  await writeAuditLog({ userId, action: 'data_exchange.submitted', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, toLoad: job.goodRows + job.warningRows, rejected: job.rejectedRows + job.duplicateRows } });
}

export async function approveImport(jobId: string): Promise<void> {
  await refuseDuringAssist('approveImport');
  await authorize('dataexchange.import.approve', undefined, 'approveImport', 'Only a manager or administrator can approve an import.');
  const job = await myImportJob(jobId);
  await authorize(ENTITIES[asEntity(job.entity)].needs, undefined, 'approveImport', `Only ${ENTITIES[asEntity(job.entity)].approver} can approve this import.`);
  if (job.entity === 'staff') await requireOrganisationWideUsers('approveImport');
  const { userId } = await exchangeOrg();
  if (job.status !== 'AWAITING_APPROVAL') throw new DataExchangeError('This import is not waiting for approval.');
  if (job.createdById === userId && !(await secondSignatureAsMaster(userId, job.id))) {
    throw new DataExchangeError('You prepared this import, so another manager or administrator must approve it.');
  }
  await refuseIfNoRoom(job, await readDatabaseSpace({ fresh: true }));
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'AWAITING_APPROVAL' }, data: { status: 'APPROVED', approvedById: userId, approvedAt: new Date() } });
  if (!res.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
  await writeAuditLog({ userId, action: 'data_exchange.approved', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, toLoad: job.goodRows + job.warningRows } });
}

export async function sendImportBack(jobId: string, reason: string): Promise<void> {
  await refuseDuringAssist('sendImportBack');
  await authorize('dataexchange.import.approve', undefined, 'sendImportBack', 'Only a manager or administrator can send an import back.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  const why = String(reason ?? '').replace(/\s+/g, ' ').trim().slice(0, 500);
  if (why.length < 5) throw new DataExchangeError('Say what needs changing (at least a few words).');
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: { in: ['AWAITING_APPROVAL', 'APPROVED'] } }, data: { status: 'VALIDATED', error: `Sent back: ${why}`, approvedById: null, approvedAt: null } });
  if (!res.count) throw new DataExchangeError('This import can no longer be sent back.');
  await writeAuditLog({ userId, action: 'data_exchange.sent_back', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, reason: why } });
}

export async function cancelImport(jobId: string): Promise<void> {
  await authorize('dataexchange.import.run', undefined, 'cancelImport', 'Only the people who bring records into the system can cancel an import.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  if (!['UPLOADING', 'UPLOADED', 'VALIDATING', 'VALIDATED', 'AWAITING_APPROVAL', 'APPROVED', 'FAILED'].includes(job.status)) throw new DataExchangeError('An import that has started loading cannot be cancelled — pause it, or undo it once finished.');
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: job.status }, data: { status: 'CANCELLED' } });
  if (!res.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
  // The staged copy of the file goes: nothing was loaded from it.
  await prisma.importRow.deleteMany({ where: { jobId: job.id } });
  await prisma.importJob.update({ where: { id: job.id }, data: { stagedBytes: 0 } });
  await writeAuditLog({ userId, action: 'data_exchange.cancelled', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number } });
}

// ── 5. Load ─────────────────────────────────────────────────────────────


/** Who may press "Load": the person who prepared it or an approver. */
async function authorizeLoader(job: { createdById: string }, userId: string): Promise<void> {
  if (job.createdById === userId) return authorize('dataexchange.import.run', undefined, 'loadImportBatch', 'Only the people who bring records into the system can load an import.');
  return authorize('dataexchange.import.approve', undefined, 'loadImportBatch', 'Only the person who prepared this import, or an approver, can load it.');
}

/**
 * Loads the next batch of approved rows (call until done). Locked per import;
 * a row is never loaded twice. `after` is the last row number this page
 * loaded: reading on from it keeps each batch as quick at row 800,000 as at
 * row 1 (a stale place just means starting again from the top).
 */
export async function loadImportBatch(jobId: string, after = 0): Promise<{ done: boolean; loaded: number; total: number; status: ImportStatus; last: number }> {
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  await authorizeLoader(job, userId);
  if (job.status === 'PAUSED') return { done: false, loaded: job.createdRows + job.updatedRows + job.skippedRows, total: job.goodRows + job.warningRows, status: 'PAUSED', last: 0 };
  if (!['APPROVED', 'LOADING'].includes(job.status)) return { done: true, loaded: job.createdRows + job.updatedRows + job.skippedRows, total: job.goodRows + job.warningRows, status: job.status as ImportStatus, last: 0 };
  if (job.status === 'APPROVED') {
    // Space may have gone since approval: checked again before anything is written.
    await refuseIfNoRoom(job, await readDatabaseSpace({ fresh: true }));
    await prisma.importJob.updateMany({ where: { id: job.id, status: 'APPROVED' }, data: { status: 'LOADING', startedAt: new Date() } });
    await writeAuditLog({ userId, action: 'data_exchange.load_started', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number } });
  }
  const entity = job.entity as EntityKey;
  const mapping = (job.mapping as Mapping | null) ?? {};
  let last = Number.isInteger(after) && after > 0 ? after : 0;
  // Batches, each in its own transaction (a failure loses only that batch), until about two seconds have passed:
  // few, steady requests, well inside the flood limit on submissions (middleware.ts).
  const begun = Date.now();
  // A load that has run the database close to its plan's limit pauses (the rest of the space is kept for daily work).
  const space = await readDatabaseSpace();
  if (shouldPauseLoad(space)) {
    const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'LOADING' }, data: { status: 'PAUSED', error: `${PAUSED_FOR_SPACE} ${spaceWords(space)} Free space or move the database to a bigger plan, then press Resume: the load carries on from where it stopped.` } });
    if (res.count) await writeAuditLog({ userId, action: 'data_exchange.load_paused', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, reason: 'database nearly full', usedBytes: space.usedBytes, limitBytes: space.limitBytes } });
    return { done: false, loaded: job.createdRows + job.updatedRows + job.skippedRows, total: job.goodRows + job.warningRows, status: 'PAUSED', last };
  }
  try {
    for (;;) {
      const from = last;
      const loaded = await prisma.$transaction(async (tx) => {
        // One loader at a time for this import (a second tab waits, then finds nothing left to do).
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`import:${job.id}`}))`;
        const fresh = await tx.importJob.findUnique({ where: { id: job.id }, select: { status: true } });
        if (fresh?.status !== 'LOADING') return 0;
        const next = (gt: number) => tx.importRow.findMany({ where: { jobId: job.id, status: { in: ['GOOD', 'WARNING'] }, rowNumber: { gt } }, orderBy: { rowNumber: 'asc' }, take: LOAD_BATCH, select: { id: true, rowNumber: true, cells: true, issues: true, matchedBy: true } });
        let rows = await next(from);
        if (!rows.length && from > 0) rows = await next(0);
        if (!rows.length) return 0;
        last = rows[rows.length - 1]!.rowNumber;
        if (job.matchMode === 'UPDATE' && isRoundTripEntity(entity)) await loadRoundTripRows(tx, entity, roundTripJob(job), rows);
        else if (isHistoryEntity(entity)) await loadHistoryRows(tx, entity, histJob(job), mapping, rows);
        else if (entity === 'openJobs') await loadOpenJobRows(tx, openJobsJob(job), mapping, rows);
        else if (entity === 'staff') await loadStaffRows(tx, warrantyJob(job), mapping, rows);
        else if (entity === 'openServices') await loadOpenServiceRows(tx, openJobsJob(job), mapping, rows);
        else if (entity === 'plantShipments') await loadPlantShipmentRows(tx, openJobsJob(job), mapping, rows);
        else if (entity === 'plantVehicles') await loadPlantVehicleRows(tx, openJobsJob(job), mapping, rows);
        else if (entity === 'plantKits') await loadPlantKitRows(tx, openJobsJob(job), mapping, rows);
        else if (entity === 'plantKitIssues') await loadPlantKitIssueRows(tx, openJobsJob(job), mapping, rows);
        else if (entity === 'warranties') await loadWarrantyRows(tx, warrantyJob(job), mapping, rows);
        else if (entity === 'claims') await loadClaimRows(tx, warrantyJob(job), mapping, rows);
        else if (isInventoryEntity(entity)) await loadInventoryRows(tx, entity, invJob(job), mapping, rows);
        else if (entity === 'customers') await loadCustomers(tx, job, mapping, rows);
        else await loadVehicles(tx, job, mapping, rows);
        return rows.length;
      }, TX);
      if (!loaded || Date.now() - begun > STEP_BUDGET_MS) break;
    }
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 300) : 'Unknown error';
    await prisma.importJob.updateMany({ where: { id: job.id, status: 'LOADING' }, data: { status: 'PAUSED', error: `Paused after a problem: ${message}. Nothing from the failed batch was saved; press Resume to try it again.` } });
    await writeAuditLog({ userId, action: 'data_exchange.load_paused', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, reason: message } });
    throw new DataExchangeError('The batch could not be saved, so the import was paused. Nothing from that batch was saved; press Resume to try it again.');
  }

  const counts = await prisma.importRow.groupBy({ by: ['status'], where: { jobId: job.id }, _count: { _all: true } });
  const n = (s: string) => counts.find((c) => c.status === s)?._count._all ?? 0;
  const left = n('GOOD') + n('WARNING');
  const data = { createdRows: n('CREATED'), updatedRows: n('UPDATED'), skippedRows: n('SKIPPED') };
  if (left > 0) {
    await prisma.importJob.update({ where: { id: job.id }, data });
    return { done: false, loaded: data.createdRows + data.updatedRows + data.skippedRows, total: job.goodRows + job.warningRows, status: 'LOADING', last };
  }
  // Opening stock: what was actually received, read back from the opening-balance receipts (the reconciliation).
  let totals: Prisma.InputJsonValue | undefined;
  if (entity === 'stock') {
    const [agg, receipts] = await Promise.all([
      prisma.goodsReceiptLine.aggregate({ where: { goodsReceipt: { importJobId: job.id } }, _sum: { totalCost: true, quantityReceivedInUnit: true }, _count: { _all: true } }),
      prisma.goodsReceipt.findMany({ where: { importJobId: job.id }, orderBy: { referenceNumber: 'asc' }, take: 200, select: { id: true, referenceNumber: true } }),
    ]);
    totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: { lines: agg._count._all, quantity: Number(agg._sum.quantityReceivedInUnit ?? 0), value: Number(agg._sum.totalCost ?? 0) }, receipts: receipts.map((r) => ({ id: r.id, number: r.referenceNumber })) } as Prisma.InputJsonValue;
  }
  if (entity === 'invoices') totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await invoiceTotalsLoaded(job.id) } as Prisma.InputJsonValue;
  if (entity === 'openJobs') totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await openJobTotalsLoaded(job.id) } as Prisma.InputJsonValue;
  if (entity === 'staff') totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await staffTotalsLoaded(job.id) } as Prisma.InputJsonValue;
  if (entity === 'openServices') totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await openServiceTotalsLoaded(job.id) } as Prisma.InputJsonValue;
  if (isPlantEntity(entity)) totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await plantTotalsLoaded(entity, job.id) } as Prisma.InputJsonValue;
  if (entity === 'warranties') totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await warrantyTotalsLoaded(job.id) } as Prisma.InputJsonValue;
  if (entity === 'claims') totals = { ...((job.totals as Record<string, unknown> | null) ?? {}), loaded: await claimTotalsLoaded(job.id) } as Prisma.InputJsonValue;
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'LOADING' }, data: { ...data, ...(totals ? { totals } : {}), status: 'COMPLETED', completedAt: new Date(), error: null } });
  if (res.count) await writeAuditLog({ userId, action: 'data_exchange.completed', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, entity: ENTITIES[entity].label, ...data, rejected: job.rejectedRows + job.duplicateRows } });
  return { done: true, loaded: data.createdRows + data.updatedRows + data.skippedRows, total: job.goodRows + job.warningRows, status: 'COMPLETED', last };
}

async function loadCustomers(tx: Prisma.TransactionClient, job: JobForLoad, mapping: Mapping, rows: LoadRow[]): Promise<void> {
  const checked = rows.map((r) => ({ r, c: checkCustomerRow(r.cells as unknown[], mapping) }));
  // Matched again now (the front desk may have added someone since the file was checked).
  const found = await findCustomers(tx, job.organisationId, job.sourceSystem, {
    ext: checked.map((x) => x.c.values?.externalId?.toUpperCase()).filter((v): v is string => Boolean(v)),
    email: checked.map((x) => x.c.values?.email).filter((v): v is string => Boolean(v)),
    phone: checked.map((x) => x.c.values?.phone ? phoneKey(x.c.values.phone) : null).filter((v): v is string => Boolean(v)),
  });
  const results: Result[] = [];
  const creates: { rowId: string; id: string; v: CustomerValues; email: string | null }[] = [];
  const fills: { rowId: string; id: string; v: CustomerValues }[] = [];
  for (const { r, c } of checked) {
    const v = c.values;
    if (!v) { results.push({ id: r.id, status: 'SKIPPED', resultId: null, note: 'Could not be read again when loading.' }); continue; }
    const ext = v.externalId?.toUpperCase() ?? null;
    const emailHit = v.email ? found.email.get(v.email) : undefined;
    const ph = v.phone ? phoneKey(v.phone)?.slice(-10) : null;
    const strong = (ext && found.ext.get(ext)) || (emailHit?.sameOrg ? emailHit.id : null);
    if (strong) {
      if (job.matchMode === 'FILL_BLANKS') fills.push({ rowId: r.id, id: strong, v });
      else results.push({ id: r.id, status: 'SKIPPED', resultId: strong, note: 'Already a customer (matched by customer number or email); left as it is.' });
      continue;
    }
    if (ph && found.phone.has(ph) && job.possibleDuplicates !== 'ADD') {
      results.push({ id: r.id, status: 'SKIPPED', resultId: null, note: 'Possibly an existing customer (same phone); not added. Follow it up from the list of possible duplicates.' });
      continue;
    }
    // An email registered for another organisation (or taken meanwhile) is left off rather than shared.
    creates.push({ rowId: r.id, id: newId(), v, email: v.email && !emailHit ? v.email : null });
  }

  if (creates.length) {
    const source = job.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP';
    await tx.customer.createMany({
      skipDuplicates: true,
      data: creates.map(({ id, v, email }) => ({
        id, organisationId: job.organisationId, customerType: v.customerType, fullName: v.fullName, email, phone: v.phone, altPhone: v.altPhone,
        address: v.address, tags: v.tags, notifyByEmail: Boolean(email), createdById: job.createdById, importJobId: job.id,
        externalSource: v.externalId ? source : null, externalId: v.externalId,
        customerSince: v.customerSince ? new Date(`${v.customerSince}T00:00:00.000Z`) : null,
        // WhatsApp only when the file said yes; recorded as given by whoever ran the import.
        ...(v.whatsappOptIn === true ? { whatsappOptIn: true, whatsappOptInAt: new Date(), whatsappOptInById: job.createdById } : {}),
      })),
    });
    const made = new Set((await tx.customer.findMany({ where: { id: { in: creates.map((x) => x.id) } }, select: { id: true } })).map((c) => c.id));
    const companies = creates.filter((x) => made.has(x.id) && x.v.customerType === 'ORGANIZATION').map((x) => ({ customerId: x.id, companyName: x.v.companyName ?? x.v.fullName, taxId: x.v.taxId }));
    if (companies.length) await tx.customerCompany.createMany({ data: companies, skipDuplicates: true });
    const addresses = creates.filter((x) => made.has(x.id) && x.v.fullAddress).map((x) => ({ customerId: x.id, label: 'Full address (imported)', line1: x.v.fullAddress!.line1.slice(0, 500), city: x.v.fullAddress!.city, state: x.v.fullAddress!.state }));
    if (addresses.length) await tx.customerAddress.createMany({ data: addresses });
    for (const x of creates) {
      results.push(made.has(x.id)
        ? { id: x.rowId, status: 'CREATED', resultId: x.id }
        : { id: x.rowId, status: 'SKIPPED', resultId: null, note: 'A customer with the same customer number or email was added meanwhile; not added twice.' });
    }
  }

  for (const f of fills) {
    const cur = await tx.customer.findUnique({ where: { id: f.id }, select: { email: true, phone: true, altPhone: true, address: true, externalId: true, customerSince: true } });
    if (!cur) { results.push({ id: f.rowId, status: 'SKIPPED', resultId: null }); continue; }
    const data: Prisma.CustomerUpdateInput = {};
    const filled: string[] = [];
    if (!cur.phone && f.v.phone) { data.phone = f.v.phone; filled.push('phone'); }
    if (!cur.altPhone && f.v.altPhone && f.v.altPhone !== cur.phone) { data.altPhone = f.v.altPhone; filled.push('altPhone'); }
    if (!cur.address && f.v.address) { data.address = f.v.address; filled.push('address'); }
    if (!cur.customerSince && f.v.customerSince) { data.customerSince = new Date(`${f.v.customerSince}T00:00:00.000Z`); filled.push('customerSince'); }
    if (!cur.externalId && f.v.externalId) { data.externalId = f.v.externalId; data.externalSource = job.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP'; filled.push('externalId'); }
    if (!cur.email && f.v.email && !(await tx.customer.findUnique({ where: { email: f.v.email }, select: { id: true } }))) { data.email = f.v.email; filled.push('email'); }
    if (filled.length) {
      await tx.customer.update({ where: { id: f.id }, data });
      results.push({ id: f.rowId, status: 'UPDATED', resultId: f.id, filled, note: `Already a customer; filled in what was empty (${filled.length} field${filled.length === 1 ? '' : 's'}).` });
    } else results.push({ id: f.rowId, status: 'SKIPPED', resultId: f.id, note: 'Already a customer with these details; nothing to fill in.' });
  }
  await writeLoadResults(tx, rows, results);
}

async function loadVehicles(tx: Prisma.TransactionClient, job: JobForLoad, mapping: Mapping, rows: LoadRow[]): Promise<void> {
  const checked = rows.map((r) => ({ r, c: checkVehicleRow(r.cells as unknown[], mapping) }));
  const cust = await findCustomers(tx, job.organisationId, job.sourceSystem, {
    ext: checked.map((x) => x.c.values?.customer.externalId?.toUpperCase()).filter((v): v is string => Boolean(v)),
    email: checked.map((x) => x.c.values?.customer.email).filter((v): v is string => Boolean(v)),
    phone: checked.map((x) => x.c.values?.customer.phone).filter((v): v is string => Boolean(v)),
  });
  const veh = await findVehicles(tx, job.organisationId, job.sourceSystem, {
    ext: checked.map((x) => keyVal(x.c.keys, 'ext')).filter((v): v is string => Boolean(v)),
    vin: checked.map((x) => keyVal(x.c.keys, 'vin')).filter((v): v is string => Boolean(v)),
    plate: checked.map((x) => keyVal(x.c.keys, 'plate')).filter((v): v is string => Boolean(v)),
  });
  const results: Result[] = [];
  const creates: { rowId: string; id: string; customerId: string; v: VehicleValues }[] = [];
  const fills: { rowId: string; id: string; v: VehicleValues }[] = [];
  const source = job.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP';
  for (const { r, c } of checked) {
    const v = c.values;
    if (!v) { results.push({ id: r.id, status: 'SKIPPED', resultId: null, note: 'Could not be read again when loading.' }); continue; }
    const k = v.customer;
    const owner = (k.externalId && cust.ext.get(k.externalId.toUpperCase())) || (k.email && cust.email.get(k.email)?.sameOrg ? cust.email.get(k.email)!.id : null) || (k.phone && cust.phone.get(k.phone.slice(-10))) || null;
    if (!owner) { results.push({ id: r.id, status: 'SKIPPED', resultId: null, note: 'The customer was not found when loading.' }); continue; }
    const ext = keyVal(c.keys, 'ext');
    const vin = keyVal(c.keys, 'vin');
    const plate = keyVal(c.keys, 'plate');
    const hit = (ext && veh.ext.get(ext) ? { id: veh.ext.get(ext)!, sameOrg: true } : null) ?? (vin && veh.vin.get(vin)) ?? (plate && veh.plate.get(plate)) ?? null;
    if (hit) {
      if (!hit.sameOrg) results.push({ id: r.id, status: 'SKIPPED', resultId: null, note: 'Registered on the platform for another organisation; not added.' });
      else if (job.matchMode === 'FILL_BLANKS') fills.push({ rowId: r.id, id: hit.id, v });
      else results.push({ id: r.id, status: 'SKIPPED', resultId: hit.id, note: 'Already registered (same chassis number, plate or vehicle number); left as it is.' });
      continue;
    }
    creates.push({ rowId: r.id, id: newId(), customerId: owner, v });
  }
  if (creates.length) {
    // A vehicle that comes in without a plate (a VIN-only row) gets the workshop's own number, in this same transaction.
    const numbers = new Map<string, { workshopNumber: string; workshopSeq: number; workshopOrganisationId: string }>();
    for (const x of creates) if (!x.v.plateNumber) numbers.set(x.id, await nextWorkshopNumber(tx, job.organisationId));
    await tx.customerVehicle.createMany({
      skipDuplicates: true,
      data: creates.map(({ id, customerId, v }) => ({
        id, customerId, ...(numbers.get(id) ?? {}), chassisNumber: v.chassisNumber, plateNumber: v.plateNumber, engineNumber: v.engineNumber, engineType: v.engineType,
        make: v.make, model: v.model, year: v.year, vehicleType: v.vehicleType, mileage: v.mileage, createdById: job.createdById, importJobId: job.id,
        externalSource: v.externalId ? source : null, externalId: v.externalId,
      })),
    });
    const made = new Set((await tx.customerVehicle.findMany({ where: { id: { in: creates.map((x) => x.id) } }, select: { id: true } })).map((x) => x.id));
    for (const x of creates) {
      results.push(made.has(x.id)
        ? { id: x.rowId, status: 'CREATED', resultId: x.id }
        : { id: x.rowId, status: 'SKIPPED', resultId: null, note: 'A vehicle with the same chassis number or plate was registered meanwhile; not added twice.' });
    }
  }
  for (const f of fills) {
    const cur = await tx.customerVehicle.findUnique({ where: { id: f.id }, select: { engineNumber: true, engineType: true, make: true, model: true, year: true, vehicleType: true, mileage: true, externalId: true, chassisNumber: true, plateNumber: true } });
    if (!cur) { results.push({ id: f.rowId, status: 'SKIPPED', resultId: null }); continue; }
    const data: Prisma.CustomerVehicleUpdateInput = {};
    const filled: string[] = [];
    const fill = <K extends 'engineNumber' | 'engineType' | 'make' | 'model'>(k: K) => { if (!cur[k] && f.v[k]) { (data as Record<string, unknown>)[k] = f.v[k]; filled.push(k); } };
    fill('engineNumber'); fill('engineType'); fill('make'); fill('model');
    if (cur.year == null && f.v.year != null) { data.year = f.v.year; filled.push('year'); }
    if (!cur.vehicleType && f.v.vehicleType) { data.vehicleType = f.v.vehicleType; filled.push('vehicleType'); }
    if (cur.mileage == null && f.v.mileage != null) { data.mileage = f.v.mileage; filled.push('mileage'); }
    if (!cur.externalId && f.v.externalId) { data.externalId = f.v.externalId; data.externalSource = source; filled.push('externalId'); }
    if (!cur.chassisNumber && f.v.chassisNumber && !(await tx.customerVehicle.findUnique({ where: { chassisNumber: f.v.chassisNumber }, select: { id: true } }))) { data.chassisNumber = f.v.chassisNumber; filled.push('chassisNumber'); }
    if (!cur.plateNumber && f.v.plateNumber && !(await tx.customerVehicle.findUnique({ where: { plateNumber: f.v.plateNumber }, select: { id: true } }))) { data.plateNumber = f.v.plateNumber; filled.push('plateNumber'); }
    if (filled.length) {
      await tx.customerVehicle.update({ where: { id: f.id }, data });
      results.push({ id: f.rowId, status: 'UPDATED', resultId: f.id, filled, note: `Already registered; filled in what was empty (${filled.length} field${filled.length === 1 ? '' : 's'}).` });
    } else results.push({ id: f.rowId, status: 'SKIPPED', resultId: f.id, note: 'Already registered with these details; nothing to fill in.' });
  }
  await writeLoadResults(tx, rows, results);
}

export async function pauseImport(jobId: string): Promise<void> {
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  await authorizeLoader(job, userId);
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'LOADING' }, data: { status: 'PAUSED' } });
  if (res.count) await writeAuditLog({ userId, action: 'data_exchange.paused', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number } });
}

export async function resumeImport(jobId: string): Promise<void> {
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  await authorizeLoader(job, userId);
  const space = await readDatabaseSpace({ fresh: true });
  if (shouldPauseLoad(space)) throw new DataExchangeError(`The database is still nearly full. ${spaceWords(space)} Free space or move it to a bigger plan first.`);
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'PAUSED' }, data: { status: 'LOADING', error: null } });
  if (res.count) await writeAuditLog({ userId, action: 'data_exchange.resumed', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number } });
}

// ── 6. Undo ─────────────────────────────────────────────────────────────

/** What stands in the way of undoing (records built on what the import created), up to 20, with links. */
export async function importUndoBlockers(jobId: string): Promise<{ label: string; href: string; why: string }[]> {
  await authorize('dataexchange.import.approve', undefined, 'importUndoBlockers', 'Only a manager or administrator can undo an import.');
  const job = await myImportJob(jobId);
  return undoBlockers(job.id, job.entity as EntityKey);
}

async function undoBlockers(jobId: string, entity: EntityKey): Promise<{ label: string; href: string; why: string }[]> {
  if (entity === 'stock') return stockReversalBlockers(jobId);
  // History is read-only and nothing is built on it: undoing voids it (kept, restored by loading the file again).
  if (isHistoryEntity(entity)) return [];
  // Open job cards, warranties and claims: the undo itself keeps (and reports) any that have been worked on since.
  if (entity === 'staff' || entity === 'openJobs' || entity === 'openServices' || entity === 'warranties' || entity === 'claims' || isPlantEntity(entity)) return [];
  if (entity === 'parts') {
    const busy = await prisma.part.findMany({
      where: { importJobId: jobId, OR: [{ goodsReceiptLines: { some: {} } }, { batches: { some: {} } }, { serials: { some: {} } }, { quantityConsumptions: { some: {} } }, { requestSlipLines: { some: {} } }, { matchedOnEstimateLines: { some: {} } }, { matchedOnServiceEstimateLines: { some: {} } }, { warranties: { some: {} } }] },
      take: 20, select: { id: true, partNumber: true, name: true },
    });
    return busy.map((x) => ({ label: [x.partNumber, x.name].filter(Boolean).join(' · '), href: `/inventory/parts/${x.id}`, why: 'stock has been received, issued or estimated on it since (reverse an opening-stock import first)' }));
  }
  if (entity === 'suppliers') {
    const busy = await prisma.supplier.findMany({ where: { importJobId: jobId, receipts: { some: {} } }, take: 20, select: { id: true, name: true } });
    return busy.map((x) => ({ label: x.name, href: `/inventory/suppliers?q=${encodeURIComponent(x.name)}`, why: 'goods receipts name this supplier' }));
  }
  if (entity === 'customers') {
    const busy = await prisma.customer.findMany({
      where: { importJobId: jobId, OR: [{ jobCards: { some: {} } }, { vehicleServices: { some: {} } }, { warranties: { some: {} } }, { warrantyClaims: { some: {} } }, { accounts: { some: {} } }, { sessions: { some: {} } }, { lastLoginAt: { not: null } }, { vehicles: { some: { OR: [{ importJobId: null }, { importJobId: { not: jobId } }] } } }] },
      take: 20,
      select: { id: true, fullName: true, lastLoginAt: true, _count: { select: { jobCards: true, vehicleServices: true, warranties: true, accounts: true, sessions: true } } },
    });
    return busy.map((c) => ({ label: c.fullName, href: `/crm/customers/${c.id}`, why: [c._count.jobCards && 'job cards', c._count.vehicleServices && 'vehicle services', c._count.warranties && 'warranties', (c._count.accounts || c._count.sessions || c.lastLoginAt) && 'has set up or used the customer portal'].filter(Boolean).join(', ') || 'vehicles registered since' }));
  }
  const busy = await prisma.customerVehicle.findMany({
    where: { importJobId: jobId, OR: [{ jobCards: { some: {} } }, { vehicleServices: { some: {} } }, { warranties: { some: {} } }, { warrantyClaims: { some: {} } }, { gateExits: { some: {} } }, { roadTestPermits: { some: {} } }, { reminderLogs: { some: {} } }] },
    take: 20,
    select: { id: true, plateNumber: true, chassisNumber: true, make: true, model: true, customerId: true },
  });
  return busy.map((v) => ({ label: [v.make, v.model, v.plateNumber ?? v.chassisNumber].filter(Boolean).join(' '), href: `/crm/customers/${v.customerId}`, why: 'work has been recorded on it since' }));
}

/**
 * Undoes a finished import, a batch at a time (call until done): moves the
 * records it created to the Recycle bin — each its own item, restorable for
 * the bin's retention period — and empties the fields it filled in (only
 * where they still hold the imported value). Refused while anything has been
 * built on them; one that gets work recorded while the undo runs is kept and
 * reported. The staged copy of the file stays too.
 */
export async function undoImportBatch(jobId: string): Promise<{ done: boolean; left: number; blockers: { label: string; href: string; why: string }[] }> {
  await refuseDuringAssist('undoImportBatch');
  await authorize('dataexchange.import.approve', undefined, 'undoImportBatch', 'Only a manager or administrator can undo an import.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  const entity = asEntity(job.entity);
  await authorize(ENTITIES[entity].needs, undefined, 'undoImportBatch', `Only ${ENTITIES[entity].approver} can undo this import.`);
  if (entity === 'staff') await requireOrganisationWideUsers('undoImportBatch');
  if (!['COMPLETED', 'UNDOING'].includes(job.status)) throw new DataExchangeError('Only a finished import can be undone.');
  if (job.status === 'COMPLETED') {
    // An update from an edited export added nothing: nothing can be built on it, and each field is put back on its own.
    const blockers = job.matchMode === 'UPDATE' ? [] : await undoBlockers(job.id, entity);
    if (blockers.length) return { done: false, left: -1, blockers };
    const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'COMPLETED' }, data: { status: 'UNDOING', undoneById: userId } });
    if (!res.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
    await writeAuditLog({ userId, action: 'data_exchange.undo_started', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, created: job.createdRows, updated: job.updatedRows } });
  }
  // Batches until about two seconds have passed (few, steady requests; see checkImportBatch).
  const begun = Date.now();
  for (;;) {
    const did = await prisma.$transaction(async (tx): Promise<number> => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`import:${job.id}`}))`;
      if (job.matchMode === 'UPDATE' && isRoundTripEntity(entity)) return undoRoundTripBatch(tx, entity, roundTripJob(job), userId, UNDO_BATCH);
      // Opening stock: the opening-balance receipts are reversed one at a time (stock off, receipt gone), then the rows marked.
      if (isHistoryEntity(entity)) return voidHistoryBatch(tx, entity, job.id);
      if (entity === 'stock') {
        const left = await reverseStockBatch(tx, job.id);
        if (left === 0) await tx.importRow.updateMany({ where: { jobId: job.id, status: 'CREATED' }, data: { status: 'UNDONE' } });
        return left;
      }
      const rows = await tx.importRow.findMany({ where: { jobId: job.id, status: { in: ['CREATED', 'UPDATED'] } }, orderBy: { rowNumber: 'asc' }, take: UNDO_BATCH, select: { id: true, status: true, resultId: true, filled: true, cells: true } });
      if (!rows.length) return 0;
      // Only what this import made (importJobId), each moved to the Recycle bin as its own restorable item, with the
      // bin's own rules checked again under the lock: one that has had work recorded meanwhile is kept and reported.
      const createdRows = rows.filter((r) => r.status === 'CREATED' && r.resultId);
      const createdIds = createdRows.map((r) => r.resultId!);
      const mineOf = async (): Promise<{ id: string }[]> => {
        if (!createdIds.length) return [];
        const where = { id: { in: createdIds }, importJobId: job.id };
        if (entity === 'customers') return tx.customer.findMany({ where, select: { id: true } });
        if (entity === 'vehicles') return tx.customerVehicle.findMany({ where, select: { id: true } });
        if (entity === 'parts') return tx.part.findMany({ where, select: { id: true } });
        if (entity === 'openJobs') return tx.jobCard.findMany({ where, select: { id: true } });
        if (entity === 'openServices') return tx.vehicleService.findMany({ where, select: { id: true } });
        if (entity === 'staff') return tx.user.findMany({ where, select: { id: true } });
        if (entity === 'warranties') return tx.warranty.findMany({ where, select: { id: true } });
        if (entity === 'claims') return tx.warrantyClaim.findMany({ where, select: { id: true } });
        if (entity === 'plantShipments') return tx.plantShipment.findMany({ where, select: { id: true } });
        if (entity === 'plantVehicles') return tx.plantVehicle.findMany({ where, select: { id: true } });
        if (entity === 'plantKits') return tx.plantKit.findMany({ where, select: { id: true } });
        if (entity === 'plantKitIssues') return tx.plantKitIssue.findMany({ where, select: { id: true } });
        return tx.supplier.findMany({ where, select: { id: true } });
      };
      const mine = new Set((await mineOf()).map((x) => x.id));
      let moved: Set<string>;
      if (entity === 'openJobs') {
        // Open job cards: to the bin with their estimate and opening payments, only those nobody has worked on since the import.
        const loadedAt = job.completedAt ?? new Date(0);
        const quiet: string[] = [];
        for (const id of createdIds) if (await untouchedSinceImport(tx, id, job.id, loadedAt)) quiet.push(id);
        moved = new Set(await moveImportedJobCardsToBinInTx(tx, quiet, job.id, `Undo of import ${job.number}`, userId));
      } else if (entity === 'staff') {
        // People: to the bin only those never invited, never signed in and with nothing done by or about them since.
        const quiet: string[] = [];
        for (const id of mine) if (await staffUntouchedSinceImport(tx, id, job.id)) quiet.push(id);
        moved = new Set(await moveImportedStaffToBinInTx(tx, quiet, job.id, `Undo of import ${job.number}`, userId));
      } else if (entity === 'openServices') {
        // Services and bookings: to the bin whole, only those nobody has worked on since the import.
        const quiet: string[] = [];
        for (const id of mine) if (await serviceUntouchedSinceImport(tx, id, job.id)) quiet.push(id);
        moved = new Set(await moveImportedServicesToBinInTx(tx, quiet, job.id, `Undo of import ${job.number}`, userId));
      } else if (isPlantEntity(entity)) {
        // The plant: to the bin only what nobody has touched since and nothing hangs on (a shipment with kits, a kit with
        // issues, a vehicle a kit is linked to stays: undo the later file first).
        const loadedAt = job.completedAt ?? new Date(0);
        const quiet: string[] = [];
        for (const id of mine) if (await plantUntouchedSinceImport(tx, entity, id, job.id, loadedAt)) quiet.push(id);
        moved = new Set(await moveImportedPlantToBinInTx(tx, entity, quiet, job.id, `Undo of import ${job.number}`, userId));
      } else if (entity === 'warranties' || entity === 'claims') {
        // Warranties and claims: to the bin, each restorable on its own, only those nobody has used since the import
        // (a warranty with a claim on it stays: undo the claims import first).
        const loadedAt = job.completedAt ?? new Date(0);
        const quiet: string[] = [];
        for (const id of mine) if (await (entity === 'warranties' ? warrantyUntouchedSinceImport : claimUntouchedSinceImport)(tx, id, job.id, loadedAt)) quiet.push(id);
        moved = new Set(await moveImportedWarrantyRecordsToBinInTx(tx, entity === 'warranties' ? 'Warranty' : 'WarrantyClaim', quiet, job.id, `Undo of import ${job.number}`, userId));
      } else {
        const binKind = ({ customers: 'Customer', vehicles: 'CustomerVehicle', parts: 'Part', suppliers: 'Supplier' } as const)[entity as 'customers' | 'vehicles' | 'parts' | 'suppliers'];
        moved = new Set(await moveManyToBinInTx(tx, binKind, [...mine], `Undo of import ${job.number}`, userId));
      }
      const kept = createdRows.filter((r) => !moved.has(r.resultId!));
      if (kept.length) {
        await tx.importRow.updateMany({ where: { id: { in: kept.map((r) => r.id) } }, data: { status: 'KEPT' } });
      }
      const mapping = (job.mapping as Mapping | null) ?? {};
      for (const r of rows.filter((x) => x.status === 'UPDATED' && x.resultId && x.filled.length)) {
        if (entity === 'parts') {
          const v = checkPartRow(r.cells as unknown[], mapping, job.sourceSystem === 'LEGACY' ? 'LEGACY' : 'SAP').values;
          const cur = await tx.part.findUnique({ where: { id: r.resultId! }, select: { category: true, barcode: true, sellingPrice: true, reorderPoint: true, safetyStock: true, externalId: true } });
          if (!v || !cur) continue;
          const data: Prisma.PartUpdateInput = {};
          if (r.filled.includes('category') && cur.category === v.category) data.category = null;
          if (r.filled.includes('barcode') && cur.barcode === v.barcode) data.barcode = null;
          if (r.filled.includes('sellingPrice') && Number(cur.sellingPrice) === v.sellingPrice) data.sellingPrice = null;
          if (r.filled.includes('reorderPoint') && Number(cur.reorderPoint) === v.reorderPoint) data.reorderPoint = null;
          if (r.filled.includes('safetyStock') && Number(cur.safetyStock) === v.safetyStock) data.safetyStock = null;
          if (r.filled.includes('externalId') && cur.externalId === v.externalId) { data.externalId = null; data.externalSource = null; }
          if (Object.keys(data).length) await tx.part.update({ where: { id: r.resultId! }, data });
          continue;
        }
        if (entity === 'suppliers') {
          const v = checkSupplierRow(r.cells as unknown[], mapping).values;
          const cur = await tx.supplier.findUnique({ where: { id: r.resultId! }, select: { contactName: true, phone: true, email: true, address: true, taxId: true, externalId: true } });
          if (!v || !cur) continue;
          const data: Prisma.SupplierUpdateInput = {};
          for (const k of ['contactName', 'phone', 'email', 'address', 'taxId'] as const) if (r.filled.includes(k) && cur[k] === v[k]) data[k] = null;
          if (r.filled.includes('externalId') && cur.externalId === v.externalId) { data.externalId = null; data.externalSource = null; }
          if (Object.keys(data).length) await tx.supplier.update({ where: { id: r.resultId! }, data });
          continue;
        }
        if (entity === 'customers') {
          const v = checkCustomerRow(r.cells as unknown[], mapping).values;
          const cur = await tx.customer.findUnique({ where: { id: r.resultId! }, select: { email: true, phone: true, altPhone: true, address: true, externalId: true, customerSince: true } });
          if (!v || !cur) continue;
          const data: Prisma.CustomerUpdateInput = {};
          if (r.filled.includes('customerSince') && cur.customerSince && v.customerSince && cur.customerSince.toISOString().slice(0, 10) === v.customerSince) data.customerSince = null;
          if (r.filled.includes('phone') && cur.phone === v.phone) data.phone = null;
          if (r.filled.includes('altPhone') && cur.altPhone === v.altPhone) data.altPhone = null;
          if (r.filled.includes('address') && cur.address === v.address) data.address = null;
          if (r.filled.includes('externalId') && cur.externalId === v.externalId) { data.externalId = null; data.externalSource = null; }
          if (r.filled.includes('email') && cur.email === v.email && !(await tx.customerAccount.count({ where: { customerId: r.resultId! } }))) data.email = null;
          if (Object.keys(data).length) await tx.customer.update({ where: { id: r.resultId! }, data });
        } else {
          const v = checkVehicleRow(r.cells as unknown[], mapping).values;
          const cur = await tx.customerVehicle.findUnique({ where: { id: r.resultId! }, select: { engineNumber: true, engineType: true, make: true, model: true, year: true, vehicleType: true, mileage: true, externalId: true, chassisNumber: true, plateNumber: true } });
          if (!v || !cur) continue;
          const data: Record<string, null> = {};
          for (const k of ['engineNumber', 'engineType', 'make', 'model', 'year', 'vehicleType', 'mileage', 'chassisNumber', 'plateNumber'] as const) if (r.filled.includes(k) && cur[k] === v[k]) data[k] = null;
          if (r.filled.includes('externalId') && cur.externalId === v.externalId) { data.externalId = null; data.externalSource = null; }
          if (Object.keys(data).length) await tx.customerVehicle.update({ where: { id: r.resultId! }, data });
        }
      }
      const keptIds = new Set(kept.map((r) => r.id));
      await tx.importRow.updateMany({ where: { id: { in: rows.filter((r) => !keptIds.has(r.id)).map((r) => r.id) } }, data: { status: 'UNDONE' } });
      return rows.length;
    }, TX);
    if (!did || Date.now() - begun > STEP_BUDGET_MS) break;
  }
  const left = await prisma.importRow.count({ where: { jobId: job.id, status: { in: ['CREATED', 'UPDATED'] } } });
  if (left > 0) return { done: false, left, blockers: [] };
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'UNDOING' }, data: { status: 'UNDONE', undoneAt: new Date(), undoneById: userId } });
  if (res.count) {
    const [binned, kept] = await Promise.all([prisma.importRow.count({ where: { jobId: job.id, status: 'UNDONE', resultId: { not: null }, filled: { isEmpty: true } } }), prisma.importRow.count({ where: { jobId: job.id, status: 'KEPT' } })]);
    await writeAuditLog({ userId, action: 'data_exchange.undone', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, entity: ENTITIES[entity].label, movedToRecycleBin: binned, keptBecauseOfNewWork: kept } });
  }
  return { done: true, left: 0, blockers: [] };
}

// ── Opening stock: Finance confirms the totals ──────────────────────────

/** Finance confirms the totals of opening stock (quantity, value) or invoice history (invoices, amount) after the approval and the load. Recorded with the totals. */
export async function signOffImportTotals(jobId: string): Promise<void> {
  await refuseDuringAssist('signOffImportTotals');
  await requireUser();
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  if (!financeSigned(job.entity)) throw new DataExchangeError('Only opening stock, invoice history and the open job cards’ opening payments are signed off by Finance.');
  if (!(await financeSignatory(userId))) await refuse('workshop.payment.record', 'signOffImportTotals', 'Only Finance can confirm these totals.');
  if (job.status !== 'COMPLETED') throw new DataExchangeError('The totals are confirmed once the import has loaded.');
  if (userId === job.createdById || userId === job.approvedById) {
    if (!(await secondSignatureAsMaster(userId, job.id))) throw new DataExchangeError('You prepared or approved this import, so someone else in Finance confirms its totals.');
  }
  const res = await prisma.importJob.updateMany({ where: { id: job.id, status: 'COMPLETED', signedOffAt: null }, data: { signedOffById: userId, signedOffAt: new Date() } });
  if (!res.count) throw new DataExchangeError('These totals were already confirmed.');
  const loaded = ((job.totals as { loaded?: { quantity: number; value: number; lines: number } } | null) ?? {}).loaded;
  await writeAuditLog({ userId, action: 'data_exchange.totals_confirmed', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, lines: loaded?.lines ?? null, quantity: loaded?.quantity ?? null, valueNaira: loaded?.value ?? null } });
}

/**
 * Releases a finished import's staged file now, before its period ends (an
 * approver of this kind of record). Keeps the summary, every row's outcome,
 * rejected rows, possible duplicates and what undo needs.
 */
export async function releaseImportRows(jobId: string): Promise<{ rowsCleared: number; bytesFreed: number }> {
  await refuseDuringAssist('releaseImportRows');
  await authorize('dataexchange.import.approve', undefined, 'releaseImportRows', 'Only an approver can release an import’s staged file.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  await authorize(ENTITIES[asEntity(job.entity)].needs, undefined, 'releaseImportRows', `Only ${ENTITIES[asEntity(job.entity)].approver} can release this import’s file.`);
  const st = releaseState(job, 0);
  if (!st.releasable) throw new DataExchangeError(st.why ?? 'This import’s file cannot be released yet.');
  const claimed = await prisma.importJob.updateMany({ where: { id: job.id, status: 'COMPLETED', rowsReleasedAt: null }, data: { error: null } });
  if (!claimed.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
  const r = await releaseStagedRows(job.id, userId);
  await writeAuditLog({ userId, action: 'data_exchange.rows_released', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, by: 'approver', rowsCleared: r.rowsCleared, bytesBefore: r.bytesBefore, bytesAfter: r.bytesAfter } });
  return { rowsCleared: r.rowsCleared, bytesFreed: Math.max(0, r.bytesBefore - r.bytesAfter) };
}

/** How many days after a finished import its staged file is released (0 = never; administrators). */
export async function setImportStagingDays(days: number): Promise<void> {
  await authorize('admin.settings.manage', undefined, 'setImportStagingDays', 'Only an administrator can change how long imported files are kept.');
  const { userId, organisationId } = await exchangeOrg();
  const n = Math.trunc(Number(days));
  if (!Number.isFinite(n) || n < 0 || n > 3650) throw new DataExchangeError('Give a number of days from 0 (keep for ever) to 3,650.');
  const before = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { importStagingDays: true } });
  await prisma.organisation.update({ where: { id: organisationId }, data: { importStagingDays: n } });
  await writeAuditLog({ userId, action: 'data_exchange.staging_days_set', entityType: 'Organisation', entityId: organisationId, metadata: { before: stagingDays(before?.importStagingDays), after: n } });
}

/** An undone import, back to "Match the columns": the staged file is checked again and needs a fresh approval to load. */
export async function reopenUndoneImport(jobId: string): Promise<void> {
  await authorize('dataexchange.import.run', undefined, 'reopenUndoneImport', 'Only the people who bring records into the system can reopen an import.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  if (job.status !== 'UNDONE') throw new DataExchangeError('Only an undone import can be reopened.');
  if (job.rowsReleasedAt) throw new DataExchangeError('This import’s file was released, so it cannot be checked again here. Start a new import with the same file.');
  await prisma.$transaction(async (tx) => {
    const res = await tx.importJob.updateMany({
      where: { id: job.id, status: 'UNDONE' },
      data: { status: 'UPLOADED', error: null, approvedById: null, approvedAt: null, submittedAt: null, startedAt: null, completedAt: null, undoneAt: null, undoneById: null, signedOffById: null, signedOffAt: null, goodRows: 0, warningRows: 0, rejectedRows: 0, duplicateRows: 0, matchedRows: 0, createdRows: 0, updatedRows: 0, skippedRows: 0, totals: Prisma.DbNull },
    });
    if (!res.count) throw new DataExchangeError('This import changed meanwhile. Refresh the page.');
    // Rows kept during the undo (work was recorded on them) stay as they are; the rest are checked again.
    await tx.importRow.updateMany({ where: { jobId: job.id, status: { not: 'KEPT' } }, data: { status: 'PENDING', issues: Prisma.DbNull, matchedId: null, matchedBy: null, resultId: null, filled: [], keys: [] } });
  }, TX);
  await writeAuditLog({ userId, action: 'data_exchange.reopened', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number } });
}

/** The branches an import can load into (parts, stock, invoices): the person's own organisation's branches that keep a store (lib/branch-types.ts) — never an assembly plant. */
export async function listImportBranches(area: 'store' | 'workshop' | 'plant' = 'store'): Promise<{ id: string; name: string }[]> {
  await authorize('dataexchange.import.run', undefined, 'listImportBranches', 'Only the people who bring records into the system can start an import.');
  const { organisationId } = await exchangeOrg();
  const all = await prisma.branch.findMany({ where: { businessUnit: { organisationId }, isActive: true, type: { in: AREA_BRANCH_TYPES[area] } }, orderBy: { name: 'asc' }, select: { id: true, name: true } });
  // Only the branches this person may bring records into: every branch for the organisation's own importers, their own branch for a Branch Administrator.
  const mine: { id: string; name: string }[] = [];
  for (const b of all) if (await allows('dataexchange.import.run', { branchId: b.id })) mine.push(b);
  return mine;
}

async function staffAccountsOf(jobId: string): Promise<{ accounts: number; invited: number }> {
  const t = await staffTotalsLoaded(jobId);
  return { accounts: t.lines, invited: t.quantity };
}

/** A staff file reaches every branch: only someone who manages the people of the whole organisation (the Organisation or IT Administrator) approves it, undoes it or sends its invitations — never a Branch Administrator. */
async function requireOrganisationWideUsers(where: string): Promise<void> {
  const p = await getPrincipal();
  if (!p.isSuperAdmin && scopeFor(p, 'admin.users.manage') !== 'ALL') await refuse('admin.users.manage', where, 'Only someone who manages the people of the whole organisation can do this for a staff import: it reaches every branch.');
}

/**
 * The invitations of a staff import: each account the import made that is
 * still switched off and not yet invited is switched on and emailed its
 * welcome, with a one-time link to set its own password (the same email as a
 * person added on the Users page). In steps (a few dozen a call), so the
 * page shows the progress; each person is invited once (compare-and-set on
 * invitedAt) and audited. Returns how many were invited now and how many wait.
 */
export async function sendStaffInvitations(jobId: string): Promise<{ invited: number; failed: number; left: number }> {
  await refuseDuringAssist('sendStaffInvitations');
  await authorize('admin.users.manage', undefined, 'sendStaffInvitations', 'Only an administrator who manages the organisation’s people can send the invitations.');
  await requireOrganisationWideUsers('sendStaffInvitations');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  if (job.entity !== 'staff') throw new DataExchangeError('Only a staff import sends invitations.');
  if (job.status !== 'COMPLETED') throw new DataExchangeError('The invitations are sent once the import has loaded.');
  const batch = await prisma.user.findMany({ where: { importJobId: job.id, organisationId: job.organisationId, invitedAt: null, isActive: false, lastLoginAt: null }, orderBy: { createdAt: 'asc' }, take: 25, select: { id: true, fullName: true, email: true } });
  let invited = 0; let failed = 0;
  for (const u of batch) {
    const claimed = await prisma.user.updateMany({ where: { id: u.id, invitedAt: null, isActive: false }, data: { invitedAt: new Date(), isActive: true } });
    if (claimed.count !== 1) continue;
    const sent = await sendStaffAccessEmail(u.id, 'welcome');
    if (sent) invited += 1; else failed += 1;
    await writeAuditLog({ userId, action: 'user.invited', entityType: 'User', entityId: u.id, metadata: { person: u.fullName, email: u.email, import: job.number, sent } });
  }
  const left = await prisma.user.count({ where: { importJobId: job.id, organisationId: job.organisationId, invitedAt: null, isActive: false, lastLoginAt: null } });
  return { invited, failed, left };
}

/** Customers of an import still to be invited: theirs to use (access on), an email on file, never invited from the import, never signed in, no portal account yet. */
const portalWaiting = (jobId: string, organisationId: string): Prisma.CustomerWhereInput => ({ importJobId: jobId, organisationId, isActive: true, email: { not: null }, portalInvitedAt: null, lastLoginAt: null, accounts: { none: {} } });

async function customerPortalOf(jobId: string, organisationId: string): Promise<{ withEmail: number; invited: number; waiting: number; noEmail: number; alreadyIn: number }> {
  const mine = { importJobId: jobId, organisationId };
  const [withEmail, invited, waiting, noEmail] = await Promise.all([
    prisma.customer.count({ where: { ...mine, email: { not: null } } }),
    prisma.customer.count({ where: { ...mine, portalInvitedAt: { not: null } } }),
    prisma.customer.count({ where: portalWaiting(jobId, organisationId) }),
    prisma.customer.count({ where: { ...mine, email: null } }),
  ]);
  // With an email but neither invited here nor waiting: already has portal access, or it is switched off.
  return { withEmail, invited, waiting, noEmail, alreadyIn: Math.max(0, withEmail - invited - waiting) };
}

/**
 * B — the portal invitations of a customers import: each customer the import
 * made who has an email on file, has never signed in and has no portal
 * account yet is emailed their welcome, with a one-time link to set their
 * own password (the same email as a customer registered at the front desk;
 * no password is ever sent or seen). Customers with no email are left out:
 * they are reached by phone. In steps (25 a call), so the page shows the
 * progress; each customer is invited once (compare-and-set on
 * portalInvitedAt) and audited. A new link after that is sent from the
 * customer's own page. For the people who manage customers' portal access.
 */
export async function sendCustomerPortalInvitations(jobId: string): Promise<{ invited: number; failed: number; left: number }> {
  await refuseDuringAssist('sendCustomerPortalInvitations');
  await authorize('crm.manage', undefined, 'sendCustomerPortalInvitations', 'Only front desk, managers and administrators can invite customers to the portal.');
  const job = await myImportJob(jobId);
  const { userId } = await exchangeOrg();
  if (job.entity !== 'customers') throw new DataExchangeError('Only a customers import sends portal invitations.');
  if (job.status !== 'COMPLETED') throw new DataExchangeError('The invitations are sent once the import has loaded.');
  // A private client is invited by the MD or the Administrator only: anyone else's batch leaves them out.
  const notPrivate = (await canRevealPrivate()) ? {} : { isPrivate: false };
  const batch = await prisma.customer.findMany({ where: { ...portalWaiting(job.id, job.organisationId), ...notPrivate }, orderBy: { createdAt: 'asc' }, take: 25, select: { id: true, fullName: true } });
  let invited = 0; let failed = 0;
  for (const c of batch) {
    const claimed = await prisma.customer.updateMany({ where: { id: c.id, organisationId: job.organisationId, portalInvitedAt: null }, data: { portalInvitedAt: new Date() } });
    if (claimed.count !== 1) continue;
    const r = await sendCustomerAccessEmail(c.id, 'welcome', userId);
    if (r.sent) invited += 1; else failed += 1;
    await writeAuditLog({ userId, action: 'customer.portal_invited', entityType: 'Customer', entityId: c.id, metadata: { customer: c.fullName, import: job.number, sent: r.sent, ...(r.sent ? {} : { reason: r.reason }) } });
  }
  const left = await prisma.customer.count({ where: { ...portalWaiting(job.id, job.organisationId), ...notPrivate } });
  return { invited, failed, left };
}

/** Where a record brought in by an import came from, for a banner on its page: the import's number and when it loaded (the person's own organisation only). */
export async function getImportOrigin(importJobId: string): Promise<{ number: string; loadedAt: Date | null; mayOpen: boolean } | null> {
  const j = await myImportJob(importJobId).catch(() => null);
  if (!j) return null;
  const [run, approve] = await Promise.all([canRun(), canApprove()]);
  return { number: j.number, loadedAt: j.completedAt, mayOpen: run || approve };
}

// ── Dashboard ───────────────────────────────────────────────────────────

/** Imports waiting on this person: approval (for approvers, never their own), and their own sent back or ready to load. */
export async function getDataExchangeDashboardItems(): Promise<{ id: string; title: string; detail: string; url: string; createdAt: Date }[]> {
  const [run, approve, finance, admin] = await Promise.all([canRun(), canApprove(), financeConfirmsImports(), allows('admin.settings.manage')]);
  if (!run && !approve && !finance) return [];
  const { userId, organisationId } = await exchangeOrg();
  // Administrators are told while there is still time to act (80% of the database plan, and again when nearly full).
  const space = admin && (run || approve) ? await readDatabaseSpace() : null;
  const spaceItem = space && (space.level === 'warn' || space.level === 'full') && space.limitBytes
    ? [{ id: `database-space-${space.level}`, title: space.level === 'full' ? 'The database is nearly full' : 'The database is filling up', detail: `${spaceWords(space)} Past the limit nothing can be saved: release finished imports’ staged files or move the database to a bigger plan.`, url: '/data-exchange#database-space', createdAt: new Date() }]
    : [];
  const [waiting, mine] = await Promise.all([
    approve ? prisma.importJob.findMany({ where: { organisationId, status: 'AWAITING_APPROVAL', createdById: { not: userId }, entity: { in: await approvableEntities() } }, orderBy: { submittedAt: 'asc' }, take: 10, select: { id: true, number: true, entity: true, fileName: true, goodRows: true, warningRows: true, submittedAt: true, createdAt: true } }) : [],
    run ? prisma.importJob.findMany({ where: { organisationId, createdById: userId, OR: [{ status: 'APPROVED' }, { status: 'VALIDATED', error: { startsWith: 'Sent back' } }] }, orderBy: { updatedAt: 'desc' }, take: 10, select: { id: true, number: true, status: true, entity: true, fileName: true, updatedAt: true } }) : [],
  ]);
  const label = (e: string) => (isEntityKey(e) ? ENTITIES[e].plural : 'records');
  // Finance: opening stock loaded and waiting for its value to be confirmed.
  const toConfirm = finance
    ? await prisma.importJob.findMany({ where: { organisationId, entity: { in: ['stock', 'invoices'] }, status: 'COMPLETED', signedOffAt: null, createdById: { not: userId }, approvedById: { not: userId } }, orderBy: { completedAt: 'asc' }, take: 10, select: { id: true, number: true, entity: true, totals: true, completedAt: true, updatedAt: true } })
    : [];
  return [
    ...spaceItem,
    ...toConfirm.map((j) => ({ id: `import-confirm-${j.id}`, title: `Confirm ${j.entity === 'invoices' ? 'invoice history' : 'opening stock'} ${j.number}`, detail: `${j.entity === 'invoices' ? 'Amount' : 'Value'} loaded: ₦${Math.round(((j.totals as { loaded?: { value: number } } | null)?.loaded?.value ?? 0)).toLocaleString('en-NG')}`, url: `/data-exchange/imports/${j.id}`, createdAt: j.completedAt ?? j.updatedAt })),
    ...waiting.map((j) => ({ id: `import-approve-${j.id}`, title: `Approve import ${j.number}`, detail: `${(j.goodRows + j.warningRows).toLocaleString('en-NG')} ${label(j.entity)} from ${j.fileName}`, url: `/data-exchange/imports/${j.id}`, createdAt: j.submittedAt ?? j.createdAt })),
    ...mine.map((j) => ({ id: `import-mine-${j.id}`, title: j.status === 'APPROVED' ? `Import ${j.number} approved — load it` : `Import ${j.number} sent back`, detail: `${label(j.entity)} from ${j.fileName}`, url: `/data-exchange/imports/${j.id}`, createdAt: j.updatedAt })),
  ];
}

// ── Files out: the rejects file and the full report ─────────────────────

/** One page of an import's rows for a download (kind: rejects = rejected and duplicates; possible = possible duplicates; all = every row with its outcome). */
export async function importRowsPage(jobId: string, kind: 'rejects' | 'possible' | 'all', afterRow: number): Promise<{ headers: string[]; rows: { rowNumber: number; status: string; cells: string[]; issues: Issue[]; matchedBy: string | null; resultId: string | null }[]; number: string; entity: EntityKey }> {
  const [run, approve, finance] = await Promise.all([canRun(), canApprove(), financeConfirmsImports()]);
  if (!run && !approve && !finance) await authorize('dataexchange.import.run', undefined, 'importRowsPage', 'Only the people who bring records into the system can download import files.');
  const job = await myImportJob(jobId);
  if (!run && !approve && !financeSigned(job.entity)) throw new DataExchangeError('This import was not found.');
  const where: Prisma.ImportRowWhereInput = { jobId: job.id, rowNumber: { gt: Math.trunc(Number(afterRow) || 0) } };
  if (kind === 'rejects') where.status = { in: ['REJECTED', 'DUPLICATE'] };
  if (kind === 'possible') where.matchedBy = 'phone';
  const rows = await prisma.importRow.findMany({ where, orderBy: { rowNumber: 'asc' }, take: 5000, select: { rowNumber: true, status: true, cells: true, issues: true, matchedBy: true, resultId: true } });
  if (Math.trunc(Number(afterRow) || 0) === 0) {
    await writeAuditLog({ userId: (await exchangeOrg()).userId, action: 'data_exchange.file_downloaded', entityType: 'ImportJob', entityId: job.id, metadata: { number: job.number, file: kind === 'rejects' ? 'rejected rows' : kind === 'possible' ? 'possible duplicates' : 'full report' } });
  }
  return {
    number: job.number,
    entity: job.entity as EntityKey,
    headers: (job.headers as unknown[]).map(String),
    rows: rows.map((r) => ({ rowNumber: r.rowNumber, status: r.status, cells: (r.cells as unknown[]).map((c) => String(c ?? '')), issues: (r.issues as Issue[] | null) ?? [], matchedBy: r.matchedBy, resultId: r.resultId })),
  };
}

// ── Timeline ────────────────────────────────────────────────────────────

export type ExchangeEvent = {
  at: Date; kind: 'started' | 'loaded' | 'confirmed' | 'undone' | 'released' | 'cancelled' | 'exported';
  /** The import or export, and its page. */
  id: string; number: string; href: string;
  /** "Customers · kna1.csv · 1,204 rows", or "Parts · Excel · Search: brake". */
  what: string; by: string | null;
};

/**
 * One Lagos calendar month of Data Exchange activity, day by day: imports
 * started, loaded, confirmed by Finance, undone, released and cancelled —
 * each opening its import. (Exports and the daily SAP files join this
 * timeline when they arrive.)
 */
export async function getDataExchangeTimeline(month?: string): Promise<{ month: string; events: ExchangeEvent[] }> {
  const [run, approve] = await Promise.all([canRun(), canApprove()]);
  if (!run && !approve) await authorize('dataexchange.import.run', undefined, 'getDataExchangeTimeline', 'Only the people who bring records into the system can see imports.');
  const { organisationId } = await exchangeOrg();
  const now = new Date(Date.now() + 3_600_000).toISOString().slice(0, 7);
  const m = /^(\d{4})-(\d{2})$/.exec(String(month ?? '')) && Number(String(month).slice(5)) >= 1 && Number(String(month).slice(5)) <= 12 ? String(month) : now;
  const from = new Date(`${m}-01T00:00:00+01:00`);
  const next = new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)), 1));
  const to = new Date(`${next.toISOString().slice(0, 7)}-01T00:00:00+01:00`);
  const range = { gte: from, lt: to };
  const jobs = await prisma.importJob.findMany({
    where: { organisationId, OR: [{ createdAt: range }, { completedAt: range }, { signedOffAt: range }, { undoneAt: range }, { rowsReleasedAt: range }, { status: 'CANCELLED', updatedAt: range }] },
    take: 2000,
    select: { id: true, number: true, entity: true, fileName: true, fileRows: true, status: true, createdAt: true, completedAt: true, signedOffAt: true, undoneAt: true, rowsReleasedAt: true, updatedAt: true, createdById: true, approvedById: true, signedOffById: true, undoneById: true, rowsReleasedById: true },
  });
  const ids = [...new Set(jobs.flatMap((j) => [j.createdById, j.approvedById, j.signedOffById, j.undoneById, j.rowsReleasedById]).filter((x): x is string => Boolean(x)))];
  const names = new Map((ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, fullName: true } }) : []).map((u) => [u.id, u.fullName]));
  const inside = (d: Date | null | undefined): d is Date => Boolean(d && +d >= +from && +d < +to);
  const events: ExchangeEvent[] = [];
  for (const j of jobs) {
    const base = { id: j.id, number: j.number, href: `/data-exchange/imports/${j.id}`, what: `${ENTITIES[asEntity(j.entity)].label} · ${j.fileName} · ${j.fileRows.toLocaleString('en-NG')} rows` };
    if (inside(j.createdAt)) events.push({ ...base, at: j.createdAt, kind: 'started', by: names.get(j.createdById) ?? null });
    if (inside(j.completedAt)) events.push({ ...base, at: j.completedAt, kind: 'loaded', by: j.approvedById ? names.get(j.approvedById) ?? null : null });
    if (inside(j.signedOffAt)) events.push({ ...base, at: j.signedOffAt, kind: 'confirmed', by: j.signedOffById ? names.get(j.signedOffById) ?? null : null });
    if (inside(j.undoneAt)) events.push({ ...base, at: j.undoneAt, kind: 'undone', by: j.undoneById ? names.get(j.undoneById) ?? null : null });
    if (inside(j.rowsReleasedAt)) events.push({ ...base, at: j.rowsReleasedAt, kind: 'released', by: j.rowsReleasedById ? names.get(j.rowsReleasedById) ?? null : 'the daily clean-up' });
    if (j.status === 'CANCELLED' && inside(j.updatedAt)) events.push({ ...base, at: j.updatedAt, kind: 'cancelled', by: null });
  }
  // Exports in the month: the person's own, or everyone's for those who read the audit trail.
  const me = await getPrincipal();
  const everyone = await allows('audit.view');
  const exports = await prisma.exportJob.findMany({
    where: { organisationId, createdAt: range, ...(everyone ? {} : { createdById: me.userId }) },
    take: 2000,
    select: { id: true, number: true, kind: true, format: true, summary: true, rowCount: true, createdAt: true, createdById: true },
  });
  const exporters = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(exports.map((x) => x.createdById))] } }, select: { id: true, fullName: true } })).map((u) => [u.id, u.fullName]));
  for (const x of exports) {
    const list = x.kind.replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
    events.push({ id: x.id, number: x.number, href: `/data-exchange/exports/${x.id}`, at: x.createdAt, kind: 'exported', what: [list, x.format === 'csv' ? 'CSV' : 'Excel', x.summary, x.rowCount !== null ? `${x.rowCount.toLocaleString('en-NG')} rows` : null].filter(Boolean).join(' · '), by: exporters.get(x.createdById) ?? null });
  }
  events.sort((a, b) => +a.at - +b.at);
  return { month: m, events };
}

/** An update from an edited export (P10): its changes, a page at a time — previewed before approval, as applied after the load. */
export async function listImportChanges(jobId: string, page = 0): Promise<{ rows: { rowNumber: number; recordId: string | null; status: string; changes: { field: string; label: string; from: string | number | null; to: string | number | null }[] }[]; more: boolean }> {
  const [run, approve] = await Promise.all([canRun(), canApprove()]);
  if (!run && !approve) await authorize('dataexchange.import.run', undefined, 'listImportChanges', 'Only the people who bring records into the system can see an import’s changes.');
  const job = await myImportJob(jobId);
  if (job.matchMode !== 'UPDATE') return { rows: [], more: false };
  return roundTripChanges(job.id, Number.isInteger(page) && page >= 0 && page < 10_000 ? page : 0);
}
