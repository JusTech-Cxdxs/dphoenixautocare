/**
 * Which organisation the website serves when WEBSITE_ORGANISATION_SLUG is not
 * set: the only active organisation that is not the demo (detected as the
 * staff portal's demo console does: marked isDemo, never the real
 * organisation's slug). The demo never counts, so the live site keeps serving
 * the real organisation while a demo exists beside it. None, or more than one
 * real organisation: none — the site fails closed rather than guess (never by
 * name — the demo carries the real name). Pure.
 */
const REAL_ORG_SLUG = 'dphoenix-autocare';

export function soleSiteOrganisation<T extends { id: string; name: string; isDemo: boolean; slug: string }>(active: T[]): { id: string; name: string } | null {
  const real = active.filter((o) => !o.isDemo || o.slug === REAL_ORG_SLUG);
  if (real.length !== 1) return null;
  const only = real[0]!;
  return { id: only.id, name: only.name };
}
