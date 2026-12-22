import { prisma, type Prisma } from '@ejo/database';
import { checklistOf, documentTermsOf, type ChecklistItem, type DocumentTerms } from '@ejo/utils/document-terms';

/**
 * Phase 3, server only (not a server action: no sign-in check here, the
 * callers check). The document settings versions an issued document points at
 * (lib/actions/document-settings.ts writes them):
 *
 *  - `currentTermsVersion` is the version a document issued now is stamped
 *    with (null while the MD has never saved the settings);
 *  - `termsForVersion` reads that version back for printing: a reprint shows
 *    the version the document was issued with, never the latest. A document
 *    with no version (issued before the Terms existed) prints none.
 */

type Db = Prisma.TransactionClient | typeof prisma;

/** The latest saved version of an organisation's document settings, or null when there is none. */
export async function currentTermsVersion(organisationId: string | null | undefined, db: Db = prisma): Promise<number | null> {
  if (!organisationId) return null;
  const org = await db.organisation.findUnique({ where: { id: organisationId }, select: { documentSettingsVersion: true } });
  return org && org.documentSettingsVersion > 0 ? org.documentSettingsVersion : null;
}

/** The organisation a Job Card belongs to (through its branch). */
export async function organisationOfJobCard(jobCardId: string, db: Db = prisma): Promise<string | null> {
  const j = await db.jobCard.findUnique({ where: { id: jobCardId }, select: { branch: { select: { businessUnit: { select: { organisationId: true } } } } } });
  return j?.branch.businessUnit.organisationId ?? null;
}

/** One saved version, for printing; null for no version (nothing prints). */
export async function termsForVersion(organisationId: string | null | undefined, version: number | null | undefined, db: Db = prisma): Promise<DocumentTerms | null> {
  if (!organisationId || !version) return null;
  const row = await db.documentSettingsVersion.findUnique({ where: { organisationId_version: { organisationId, version } }, select: { version: true, terms: true, notes: true, tagline: true, closing: true } });
  return documentTermsOf(row);
}

/** The latest saved version, for a screen that shows the Terms before a document exists (the approval screen of an older estimate). */
export async function currentTerms(organisationId: string | null | undefined, db: Db = prisma): Promise<DocumentTerms | null> {
  return termsForVersion(organisationId, await currentTermsVersion(organisationId, db), db);
}

/** The check-in tick boxes as they stand now, with the version they belong to (none: no boxes). */
export async function currentChecklist(organisationId: string | null | undefined, db: Db = prisma): Promise<{ version: number | null; items: ChecklistItem[] }> {
  if (!organisationId) return { version: null, items: [] };
  const org = await db.organisation.findUnique({ where: { id: organisationId }, select: { checkInChecklist: true, documentSettingsVersion: true } });
  if (!org) return { version: null, items: [] };
  return { version: org.documentSettingsVersion > 0 ? org.documentSettingsVersion : null, items: checklistOf(org.checkInChecklist) };
}

/** A Job Card's tick boxes as saved on it (the wording at check-in), with who ticked and when. */
export type JobCardTick = { position: number; text: string; required: boolean; version: number; tickedAt: Date | null; tickedByName: string | null; tickedByCustomer: boolean };
export async function jobCardTicks(jobCardId: string, db: Db = prisma): Promise<JobCardTick[]> {
  return db.jobCardCheckInTick.findMany({
    where: { jobCardId },
    orderBy: { position: 'asc' },
    select: { position: true, text: true, required: true, version: true, tickedAt: true, tickedByName: true, tickedByCustomer: true },
  });
}
