/**
 * Which organisation the website serves when WEBSITE_ORGANISATION_SLUG is not
 * set: the only active organisation, when there is exactly one and it is not
 * the demo (detected as the staff portal's demo console does: marked isDemo,
 * never the real organisation's slug). Otherwise none: the site fails closed
 * rather than guess (never by name — the demo carries the real name). Pure.
 */
const REAL_ORG_SLUG = 'dphoenix-autocare';

export function soleSiteOrganisation<T extends { id: string; name: string; isDemo: boolean; slug: string }>(active: T[]): { id: string; name: string } | null {
  if (active.length !== 1) return null;
  const only = active[0]!;
  if (only.isDemo && only.slug !== REAL_ORG_SLUG) return null;
  return { id: only.id, name: only.name };
}
