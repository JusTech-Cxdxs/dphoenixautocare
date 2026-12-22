'use server';

import { revalidatePath } from 'next/cache';
import { prisma, type Prisma } from '@ejo/database';
import { requireUser } from './workshop';
import { writeAuditLog } from '@/lib/workshop-core';
import { authorize, getPrincipal, myOrganisationId } from '@/lib/authz/server';
import { decide } from '@/lib/authz/catalogue';
import {
  LIMITS, checklistOf, cleanChecklist, cleanLine, cleanPoints, sameChecklist, samePoints, type ChecklistItem,
} from '@ejo/utils/document-terms';

/**
 * Phase 3: Organisation → Documents. The MD (documents.settings.manage, kept
 * from the Administrator: MD_ONLY_KEYS) edits the Terms and Conditions, the
 * notes, tagline and closing message, and the check-in tick boxes; the
 * Administrator (documents.settings.view) reads them and their history.
 * Everyone else is refused, here as on the page.
 *
 * Every save that changes something is a new numbered version, written in
 * the same transaction as the organisation's current wording, with who saved
 * it and when. Versions are never edited: a document issued with a version
 * reprints that version.
 */

// Not exported: a 'use server' file may only export async functions and types.
class DocumentSettingsError extends Error {}

export type DocumentSettingsVersionRow = { version: number; changed: string | null; savedByName: string; savedAt: Date; terms: string[]; checklist: ChecklistItem[] };
export type DocumentSettingsView = {
  organisationId: string;
  version: number;
  terms: string[];
  notes: string[];
  tagline: string | null;
  closing: string | null;
  checklist: ChecklistItem[];
  /** Newest first. */
  history: DocumentSettingsVersionRow[];
  mayEdit: boolean;
};

/** The document settings of the person's own organisation, for Organisation → Documents (read: the MD and the Administrator). */
export async function getDocumentSettings(): Promise<DocumentSettingsView | null> {
  await requireUser();
  await authorize('documents.settings.view', undefined, 'documentSettings.read', 'You do not have permission to see the document settings.');
  const organisationId = await myOrganisationId();
  if (!organisationId) return null;
  const org = await prisma.organisation.findUnique({
    where: { id: organisationId },
    select: { id: true, documentTerms: true, documentNotes: true, documentTagline: true, documentClosing: true, checkInChecklist: true, documentSettingsVersion: true },
  });
  if (!org) return null;
  const rows = await prisma.documentSettingsVersion.findMany({
    where: { organisationId },
    orderBy: { version: 'desc' },
    take: 50,
    select: { version: true, changed: true, savedByName: true, savedAt: true, terms: true, checklist: true },
  });
  return {
    organisationId: org.id,
    version: org.documentSettingsVersion,
    terms: org.documentTerms,
    notes: org.documentNotes,
    tagline: org.documentTagline,
    closing: org.documentClosing,
    checklist: checklistOf(org.checkInChecklist),
    history: rows.map((r) => ({ ...r, checklist: checklistOf(r.checklist) })),
    mayEdit: decide(await getPrincipal(), 'documents.settings.manage').allowed,
  };
}

type Patch = { terms?: string[]; notes?: string[]; tagline?: string | null; closing?: string | null; checklist?: ChecklistItem[] };

/**
 * One save: the MD only, in their own organisation. Nothing changes when
 * nothing is different (no empty versions). The version number is taken
 * atomically, so two saves at once make two versions, never one twice.
 */
async function saveVersion(patch: Patch, where: string): Promise<{ version: number | null }> {
  const user = await requireUser();
  await authorize('documents.settings.manage', undefined, where, 'Only the MD can change the document settings.');
  const organisationId = await myOrganisationId();
  if (!organisationId) throw new DocumentSettingsError('Organisation not found.');
  const me = await prisma.user.findUnique({ where: { id: user.id }, select: { fullName: true } });
  return prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const before = await tx.organisation.findUnique({
      where: { id: organisationId },
      select: { documentTerms: true, documentNotes: true, documentTagline: true, documentClosing: true, checkInChecklist: true },
    });
    if (!before) throw new DocumentSettingsError('Organisation not found.');
    const now = {
      terms: patch.terms ?? before.documentTerms,
      notes: patch.notes ?? before.documentNotes,
      tagline: patch.tagline !== undefined ? patch.tagline : before.documentTagline,
      closing: patch.closing !== undefined ? patch.closing : before.documentClosing,
      checklist: patch.checklist ?? checklistOf(before.checkInChecklist),
    };
    const changed: string[] = [];
    if (!samePoints(now.terms, before.documentTerms)) changed.push('Terms and Conditions');
    if (!samePoints(now.notes, before.documentNotes)) changed.push('Notes');
    if ((now.tagline ?? null) !== (before.documentTagline ?? null)) changed.push('Tagline');
    if ((now.closing ?? null) !== (before.documentClosing ?? null)) changed.push('Closing message');
    if (!sameChecklist(now.checklist, checklistOf(before.checkInChecklist))) changed.push('Check-in tick boxes');
    if (!changed.length) return { version: null };
    const org = await tx.organisation.update({
      where: { id: organisationId },
      data: {
        documentTerms: now.terms, documentNotes: now.notes, documentTagline: now.tagline, documentClosing: now.closing,
        checkInChecklist: now.checklist as unknown as Prisma.InputJsonValue,
        documentSettingsVersion: { increment: 1 },
      },
      select: { documentSettingsVersion: true },
    });
    await tx.documentSettingsVersion.create({
      data: {
        organisationId, version: org.documentSettingsVersion,
        terms: now.terms, notes: now.notes, tagline: now.tagline, closing: now.closing,
        checklist: now.checklist as unknown as Prisma.InputJsonValue,
        changed: changed.join(', '), savedById: user.id, savedByName: me?.fullName ?? 'Staff',
      },
    });
    await writeAuditLog({ userId: user.id, action: 'organisation.document_settings_saved', entityType: 'Organisation', entityId: organisationId, metadata: { version: org.documentSettingsVersion, changed } });
    return { version: org.documentSettingsVersion };
  });
}

export type DocumentTermsInput = { terms: string[]; notes: string[]; tagline: string; closing: string };

/** The Terms and Conditions, notes, tagline and closing message (the MD). */
export async function saveDocumentTerms(input: DocumentTermsInput): Promise<{ version: number | null }> {
  const terms = cleanPoints(input.terms);
  const notes = cleanPoints(input.notes, LIMITS.notes, LIMITS.noteLength);
  const result = await saveVersion({ terms, notes, tagline: cleanLine(input.tagline), closing: cleanLine(input.closing) }, 'documentSettings.terms');
  revalidatePath('/organisation/documents');
  return result;
}

/** The check-in tick boxes, each with its wording and whether it is required (the MD). */
export async function saveCheckInChecklist(items: { text: string; required: boolean }[]): Promise<{ version: number | null }> {
  const checklist = cleanChecklist(items);
  const result = await saveVersion({ checklist }, 'documentSettings.checklist');
  revalidatePath('/organisation/documents');
  return result;
}
