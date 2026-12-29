/**
 * The page-by-role table in docs/ROLES_AND_ACCESS.md, worked out from the code (never typed): for every page of the
 * staff portal and every role, whether the page opens. Pure; the file system is read by the caller
 * (tests/page-access-table.test.ts, which also rewrites the docs with WRITE_ROLE_TABLE=1).
 */
import { decide, issuesDirectInvoices, mayContinueWithoutApprovalBeSwitched, ROLE_GRANTS, ROLE_LABELS, withheldFor, type PermissionKey, type Principal } from './catalogue';
import { isOffPermission } from '../edition';
import { EVERYONE, FRONT_DESK_BY_SETTING, SWITCHED_BY_MD, pageOffInEdition, pageOpens, ruleFor } from './page-areas';

/** The roles in the table, most senior first. The roles of the modules this edition switches off (Store, Warranty, Security, the assembly plant) are left out: their pages are not found for anyone, and the docs say so. */
export const TABLE_ROLES: { slug: string; label: string }[] = [
  ['owner', 'MD'], ['front-desk-admin', 'Administrator'], ['executive', 'Executive'], ['administrator', 'Org admin'], ['it-administrator', 'IT admin'],
  ['workshop-manager', 'Manager'], ['workshop-supervisor', 'Supervisor'], ['technician', 'Technician'], ['finance-officer', 'Accounts'], ['receptionist', 'Receptionist'],
  ['customer-care-lead', 'Care lead'], ['customer-care', 'Care'], ['branch-administrator', 'Branch admin'], ['department-head', 'Dept head'],
  ['scheduling-admin', 'Scheduling'], ['broadcaster', 'Broadcaster'], ['calendar-user', 'Calendar'], ['branch-assistant', 'Assistant'],
].map(([slug, label]) => ({ slug: slug!, label: label! })).filter((r) => r.slug in ROLE_GRANTS || r.slug in ROLE_LABELS);

/** The platform team's own account: no role, the platform flag. */
const PLATFORM = 'platform';

const principalOf = (slug: string): Principal => (slug === PLATFORM ? { userId: 'x', isSuperAdmin: true, roleSlugs: [], branchId: 'b', departmentId: null } : principalOfRoles([slug]));

/** A person holding these roles together (Phase 4: a person may hold several; they get what the roles allow together). */
const principalOfRoles = (slugs: string[]): Principal =>
  ({ userId: 'x', isSuperAdmin: false, roleSlugs: slugs, branchId: 'b', departmentId: null, withheld: withheldFor(slugs, { frontDeskSeesMoney: true }, []) });

/** Whether a person holding all of these roles opens the page (the same answers as opensFor, for several roles). */
export function opensForRoles(slugs: string[], url: string): boolean {
  if (pageOffInEdition(url)) return false;
  const p = principalOfRoles(slugs);
  // Phase 5: with the organisation's default list (lib/authz/server: any role of the person that is on it).
  const switched = SWITCHED_BY_MD[url];
  // A technician never, whatever else they hold (the same rule as the server's, lib/authz/catalogue).
  const byDefault = switched && issuesDirectInvoices(slugs, switched.onByDefault);
  return EVERYONE.includes(url) || pageOpens(url, (k: PermissionKey) => (byDefault && k === switched.key) || (!isOffPermission(k) && decide(p, k).allowed), p);
}

export type Opens = 'yes' | 'own jobs' | 'no' | 'off' | 'setting' | 'switched' | 'switched on';

/** Whether this role opens the page ("own jobs": only what is on their own jobs; "off": the edition has switched the page's part off). */
export function opensFor(slug: string, url: string): Opens {
  if (pageOffInEdition(url)) return 'off';
  const p = principalOf(slug);
  const allowed = (k: PermissionKey) => !isOffPermission(k) && decide(p, k).allowed;
  if (EVERYONE.includes(url)) return 'yes';
  // Phase 5: a page the MD switches on or off for each role (the direct invoice): on by default for some roles, open to
  // the others the MD may switch on (and who can open the area it is in), never to a role that works on the vehicle.
  const switched = SWITCHED_BY_MD[url];
  if (switched && slug !== 'owner' && slug !== PLATFORM) {
    if (!mayContinueWithoutApprovalBeSwitched(slug)) return 'no';
    const withIt = (k: PermissionKey) => k === switched.key || allowed(k);
    const parent = url.split('/').slice(0, 2).join('/');
    if (!pageOpens(url, withIt, p) || !pageOpens(parent, withIt, p)) return 'no';
    return switched.onByDefault.includes(slug) ? 'switched on' : 'switched';
  }
  if (!pageOpens(url, allowed, p)) return 'no';
  // Front Desk opens the QC queue only where the organisation's "Who does QC" setting says so.
  if (FRONT_DESK_BY_SETTING.includes(url) && (slug === 'front-desk-admin' || slug === 'receptionist')) return 'setting';
  const rule = ruleFor(url);
  if (rule?.ownJobs && decide(p, 'workshop.job_card.view').scope === 'ASSIGNED' && !rule.any.some((k) => allowed(k))) return 'own jobs';
  return 'yes';
}

const CELL: Record<Opens, string> = { yes: 'Opens', 'own jobs': 'Own jobs', no: '–', off: 'Off', setting: 'If set', 'switched on': 'On (MD)', switched: 'If MD' };

/** The table in Markdown: one row per page, one column per role, then the platform account; then the pages left out of it (open to everyone, or off in this edition), each named. */
export function renderPageTable(urls: string[]): string {
  const cols = [...TABLE_ROLES.map((r) => ({ slug: r.slug, label: r.label })), { slug: PLATFORM, label: 'Platform' }];
  const sorted = [...urls].sort();
  const off = sorted.filter((u) => pageOffInEdition(u));
  const rest = sorted.filter((u) => !pageOffInEdition(u));
  const everyone = rest.filter((u) => cols.every((c) => opensFor(c.slug, u) === 'yes'));
  const matrix = rest.filter((u) => !everyone.includes(u));
  const head = `| Page | ${cols.map((c) => c.label).join(' | ')} |`;
  const rule = `|---|${cols.map(() => ':-:').join('|')}|`;
  const rows = matrix.map((u) => `| \`${u}\` | ${cols.map((c) => CELL[opensFor(c.slug, u)]).join(' | ')} |`);
  const list = (us: string[]) => us.map((u) => `\`${u}\``).join(', ');
  return [
    head, rule, ...rows, '',
    `**Open to everyone signed in** (each person sees only their own): ${list(everyone)}.`, '',
    `**Switched off in this edition, not found for anyone** (the Store, Warranty, Security and assembly-plant modules and the features this edition does not have): ${list(off)}.`,
  ].join('\n');
}
