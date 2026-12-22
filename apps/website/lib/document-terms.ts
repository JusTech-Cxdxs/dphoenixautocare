import { prisma, type Prisma } from '@ejo/database';
import { documentTermsOf, type DocumentTerms } from '@ejo/utils/document-terms';

/**
 * Phase 3, the client portal's side (server only): the Terms and Conditions
 * a customer's document was issued with, read back from the organisation's
 * numbered document settings versions (the staff portal writes them:
 * Organisation → Documents). A document with no version (issued before the
 * Terms existed) shows none.
 */
type Db = Prisma.TransactionClient | typeof prisma;

/** One saved version; null for no version. */
export async function termsForVersion(organisationId: string | null | undefined, version: number | null | undefined, db: Db = prisma): Promise<DocumentTerms | null> {
  if (!organisationId || !version) return null;
  const row = await db.documentSettingsVersion.findUnique({ where: { organisationId_version: { organisationId, version } }, select: { version: true, terms: true, notes: true, tagline: true, closing: true } });
  return documentTermsOf(row);
}

/**
 * The Terms a customer is asked to agree to on an estimate: the version it was issued with, else (an estimate
 * sent before the Terms existed) the one in force now. Null while there are none.
 */
export async function estimateTerms(estimateId: string, db: Db = prisma): Promise<DocumentTerms | null> {
  const e = await db.estimate.findUnique({ where: { id: estimateId }, select: { termsVersion: true, jobCard: { select: { branch: { select: { businessUnit: { select: { organisationId: true, organisation: { select: { documentSettingsVersion: true } } } } } } } } } });
  if (!e) return null;
  const bu = e.jobCard.branch.businessUnit;
  const version = e.termsVersion ?? (bu.organisation.documentSettingsVersion > 0 ? bu.organisation.documentSettingsVersion : null);
  return termsForVersion(bu.organisationId, version, db);
}
