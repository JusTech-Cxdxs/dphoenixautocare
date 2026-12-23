import type { ReactNode } from 'react';
import { layoutGuardAny } from '@/lib/authz/layout-guard';

/**
 * Server-side guard for everything under /organisation — pasted links included. The organisation profile
 * (admin.organisation.manage), or (Phase 3) the document settings alone (documents.settings.view: the
 * Administrator reads Organisation → Documents). Each page keeps its own guard for what it shows.
 */
export default async function Guard({ children }: { children: ReactNode }) {
  const refused = await layoutGuardAny(['admin.organisation.manage', 'documents.settings.view'], '/organisation');
  if (refused) return refused;
  return children;
}
