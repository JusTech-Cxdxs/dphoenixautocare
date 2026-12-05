/**
 * The demo organisation: "D'Phoenix Autocare", slug dphoenix-demo, marked
 * isDemo (the IT control room's Demo organisation card shows the Demo label),
 * kept apart from the real D'Phoenix Autocare organisation so that nothing
 * of the demo ever mixes with real customers, vehicles or money.
 *
 * Made only when the platform owner asks for the demo (DEMO_STAFF_PASSWORD
 * on a deploy, `npm run demo:people` / `npm run demo:reset`, or the IT
 * control room's Demo organisation card), and marked isDemo from the start.
 * It has its own business unit, its own Victoria Island workshop (with the
 * same departments as the real one: the workshop, cars and SUVs, fleet and
 * commercial vehicles), the same service interval, VAT, deposit and
 * discount settings a working workshop would have, and invented contact
 * details only (0800 000 numbers, a reserved email domain).
 *
 * Idempotent: a second call finds it and changes nothing. Takes the Prisma
 * client it should use, like lib/demo/people-load.ts. No '@/…' imports: tsx
 * runs this file outside Next.
 */
import type { PrismaClient } from '@prisma/client';
import { DEMO_DOMAIN } from './people';

export const DEMO_ORG_SLUG = 'dphoenix-demo';
/** No "(Demo)" in the name: it reaches emails and printouts, where test words read as spam. isDemo and the slug mark it. */
export const DEMO_ORG_NAME = "D'Phoenix Autocare";
/** What older versions called the demo's records, renamed on the next demo run (never deleted). */
const OLD_NAMES = { org: "D'Phoenix Autocare (Demo)", legal: "D'PHOENIX AUTOCARE (DEMO)", address: 'Victoria Island, Lagos (demo address)', vat: 'TIN 00000000-0001 (demo)', branch: 'Victoria Island Workshop (Demo)', bank: 'Demo Bank' } as const;
/** The real organisation (packages/database/prisma/seed.ts): never marked as a demo, never given demo records. */
export const REAL_ORG_SLUG = 'dphoenix-autocare';

const DEMO_ADDRESS = 'Victoria Island, Lagos';
const DEMO_VAT_NUMBER = 'TIN 00000000-0001';
const DEMO_HOTLINES = ['0800 000 0001', '0800 000 0002'];

/** The slug the demo tooling uses: DEMO_ORG_SLUG from the environment, or dphoenix-demo. */
export function demoOrgSlug(env: Record<string, string | undefined> = process.env): string {
  return (env.DEMO_ORG_SLUG ?? '').trim() || DEMO_ORG_SLUG;
}

/**
 * Whether an organisation may be marked as the demo: never the real one,
 * and never one that already holds customers or job cards (its own
 * records). A message says why not; null when it may.
 */
export async function demoMarkRefusal(prisma: PrismaClient, org: { id: string; slug: string; isDemo: boolean }): Promise<string | null> {
  if (org.isDemo) return null;
  if (org.slug === REAL_ORG_SLUG) return `${org.slug} is the real organisation; the demo lives in its own organisation (${DEMO_ORG_SLUG}).`;
  const [customers, jobCards] = await Promise.all([
    prisma.customer.count({ where: { organisationId: org.id } }),
    prisma.jobCard.count({ where: { branch: { businessUnit: { organisationId: org.id } } } }),
  ]);
  if (customers || jobCards) return `${org.slug} already holds its own records (${customers} customers, ${jobCards} job cards); the demo is never loaded on top of them. Use ${DEMO_ORG_SLUG} instead.`;
  return null;
}

/** The demo organisation, made the first time it is asked for. */
export async function ensureDemoOrganisation(prisma: PrismaClient, slug: string = DEMO_ORG_SLUG): Promise<{ id: string; name: string; slug: string; created: boolean }> {
  const existing = await prisma.organisation.findUnique({ where: { slug }, select: { id: true, name: true, slug: true, isDemo: true } });
  if (existing) {
    const refusal = await demoMarkRefusal(prisma, existing);
    if (refusal) throw new Error(refusal);
    if (!existing.isDemo) await prisma.organisation.update({ where: { id: existing.id }, data: { isDemo: true } });
    const name = await renameOldDemoLabels(prisma, existing.id);
    await ensureDemoWorkshop(prisma, existing.id);
    return { id: existing.id, name: name ?? existing.name, slug: existing.slug, created: false };
  }
  const org = await prisma.organisation.create({
    data: {
      name: slug === DEMO_ORG_SLUG ? DEMO_ORG_NAME : `${DEMO_ORG_NAME} — ${slug}`,
      slug,
      legalName: "D'Phoenix Autocare Limited",
      email: `frontdesk@${DEMO_DOMAIN}`,
      hqAddress: DEMO_ADDRESS,
      hotlines: DEMO_HOTLINES,
      // As the real workshop: every 5,000 km or 6 months, whichever comes first.
      primaryServiceIntervalKm: 5000,
      primaryServiceIntervalDays: 180,
      // Billing & tax as a working Lagos workshop would set it: VAT at 7.5%, a
      // deposit from individual customers, discounts above 10% for the Manager.
      vatEnabled: true,
      vatRate: 7.5,
      vatNumber: DEMO_VAT_NUMBER,
      depositRequired: true,
      depositPercent: 50,
      discountApprovalPercent: 10,
      isDemo: true,
      branding: { create: { primaryColor: '#F09E2C', secondaryColor: '#0A1628', accentColor: '#D6890B' } },
    },
    select: { id: true, name: true, slug: true },
  });
  await ensureDemoWorkshop(prisma, org.id);
  return { ...org, created: true };
}

/** The demo organisation's business unit, Victoria Island workshop and departments (only what is missing). */
async function ensureDemoWorkshop(prisma: PrismaClient, organisationId: string): Promise<void> {
  const nigeria = await prisma.country.upsert({ where: { name: 'Nigeria' }, update: {}, create: { name: 'Nigeria', isoCode: 'NG' } });
  const lagos = await prisma.state.upsert({ where: { countryId_name: { countryId: nigeria.id, name: 'Lagos State' } }, update: {}, create: { countryId: nigeria.id, name: 'Lagos State' } });
  const vi = await prisma.city.upsert({ where: { stateId_name: { stateId: lagos.id, name: 'Victoria Island' } }, update: {}, create: { stateId: lagos.id, name: 'Victoria Island' } });
  const unit = await prisma.businessUnit.upsert({
    where: { organisationId_slug: { organisationId, slug: 'workshop-fleet' } },
    update: {},
    create: { organisationId, name: 'Workshop & Fleet Services', slug: 'workshop-fleet' },
  });
  await prisma.countryLink.upsert({ where: { businessUnitId_countryId: { businessUnitId: unit.id, countryId: nigeria.id } }, update: {}, create: { businessUnitId: unit.id, countryId: nigeria.id } });
  const branchId = `${unit.id}-vi-demo`;
  const branch = await prisma.branch.upsert({
    where: { id: branchId },
    update: {},
    create: {
      id: branchId, businessUnitId: unit.id, cityId: vi.id, name: 'Victoria Island Workshop', code: 'DPD', type: 'WORKSHOP',
      address: DEMO_ADDRESS, email: `frontdesk@${DEMO_DOMAIN}`, hotlines: DEMO_HOTLINES,
      bankName: 'Example Bank', bankAccountName: DEMO_ORG_NAME, bankAccountNumber: '0000000000',
    },
    select: { id: true },
  });
  for (const [slug, name] of [['workshop', 'Workshop'], ['workshop-passenger', 'Cars and SUVs'], ['workshop-commercial', 'Fleet and commercial vehicles']] as const) {
    await prisma.department.upsert({ where: { branchId_slug: { branchId: branch.id, slug } }, update: {}, create: { branchId: branch.id, name, slug } });
  }
}

/**
 * Renames what older versions labelled "(Demo)" on the demo organisation and
 * its branches: only those exact old values, only in the demo organisation,
 * nothing deleted. Returns the organisation's new name when it changed.
 */
export async function renameOldDemoLabels(prisma: PrismaClient, organisationId: string): Promise<string | null> {
  const org = await prisma.organisation.findUnique({ where: { id: organisationId }, select: { name: true, legalName: true, hqAddress: true, vatNumber: true, isDemo: true } });
  if (!org?.isDemo) return null;
  const data: { name?: string; legalName?: string; hqAddress?: string; vatNumber?: string } = {};
  if (org.name.startsWith(OLD_NAMES.org)) data.name = org.name.replace(OLD_NAMES.org, DEMO_ORG_NAME);
  if (org.legalName === OLD_NAMES.legal) data.legalName = "D'Phoenix Autocare Limited";
  if (org.hqAddress === OLD_NAMES.address) data.hqAddress = DEMO_ADDRESS;
  if (org.vatNumber === OLD_NAMES.vat) data.vatNumber = DEMO_VAT_NUMBER;
  if (Object.keys(data).length) await prisma.organisation.update({ where: { id: organisationId }, data });
  const inOrg = { businessUnit: { organisationId } };
  await prisma.branch.updateMany({ where: { ...inOrg, name: OLD_NAMES.branch }, data: { name: 'Victoria Island Workshop' } });
  await prisma.branch.updateMany({ where: { ...inOrg, address: OLD_NAMES.address }, data: { address: DEMO_ADDRESS } });
  await prisma.branch.updateMany({ where: { ...inOrg, bankName: OLD_NAMES.bank }, data: { bankName: 'Example Bank' } });
  await prisma.branch.updateMany({ where: { ...inOrg, bankAccountName: OLD_NAMES.org }, data: { bankAccountName: DEMO_ORG_NAME } });
  return data.name ?? null;
}
