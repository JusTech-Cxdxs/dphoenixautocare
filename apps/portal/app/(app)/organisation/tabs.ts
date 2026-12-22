import type { IconName } from '@/components/ui';
import { decide, type Principal } from '@/lib/authz/catalogue';
import { pageOpens } from '@/lib/authz/page-areas';

/** Organisation's own tabs: its printed details, the people it publishes, and (Phase 3) what prints at the foot of documents. */
export const ORGANISATION_TABS: { href: string; label: string; icon: IconName }[] = [
  { href: '/organisation', label: 'Details', icon: 'building' },
  { href: '/organisation/people', label: 'People we publish', icon: 'users' },
  { href: '/organisation/documents', label: 'Documents', icon: 'file' },
];

/**
 * The tabs a person sees: those whose pages open for them (`opens`, from the page-access map), and, for the
 * platform account, the read-only Organisation check. The Administrator, who reads the document settings
 * only, sees the Documents tab alone.
 */
export function organisationTabs(isPlatform: boolean, opens: (href: string) => boolean = () => true): { href: string; label: string; icon: IconName }[] {
  const own = ORGANISATION_TABS.filter((t) => opens(t.href));
  return isPlatform ? [...own, { href: '/organisation/check', label: 'Organisation check', icon: 'search' }] : own;
}

/** The tabs for this person, from their own permissions (the page-access map: lib/authz/page-areas). */
export function organisationTabsFor(principal: Principal): { href: string; label: string; icon: IconName }[] {
  return organisationTabs(principal.isSuperAdmin, (href) => pageOpens(href, (k) => decide(principal, k).allowed, principal));
}
