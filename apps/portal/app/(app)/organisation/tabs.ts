import type { IconName } from '@/components/ui';

/** Organisation's own tabs: its printed details, and the people it publishes. */
export const ORGANISATION_TABS: { href: string; label: string; icon: IconName }[] = [
  { href: '/organisation', label: 'Details', icon: 'building' },
  { href: '/organisation/people', label: 'People we publish', icon: 'users' },
];

/** The tabs a person sees: the platform account also has the read-only Organisation check. */
export function organisationTabs(isPlatform: boolean): { href: string; label: string; icon: IconName }[] {
  return isPlatform ? [...ORGANISATION_TABS, { href: '/organisation/check', label: 'Organisation check', icon: 'search' }] : ORGANISATION_TABS;
}
