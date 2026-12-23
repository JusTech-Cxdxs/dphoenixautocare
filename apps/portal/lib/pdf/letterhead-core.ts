/**
 * The letterhead's one block (pure, shared by the printed pages and the PDFs):
 * "Registered business", the registered company's details, beside
 * "Workshop", this workshop's own address and contacts. A detail the
 * workshop shares with the registered business (the same address, phone or
 * email) is printed once, under the registered business, never twice.
 */
export type LetterheadOrg = { name: string; legalName: string | null; hqAddress: string | null; poBox: string | null; rcNumber: string | null; hotlines: string[]; website: string | null; email: string | null };
export type LetterheadBranch = { name: string; address: string | null; hotlines: string[]; email: string | null };
export type LetterheadBlock = { eyebrow: string; name: string; lines: string[] };

const same = (a: string | null | undefined, b: string | null | undefined) => Boolean(a && b && a.replace(/\s+/g, ' ').trim().toLowerCase() === b.replace(/\s+/g, ' ').trim().toLowerCase());
const digits = (s: string) => s.replace(/\D/g, '').replace(/^234/, '0');

export function letterheadBlocks(org: LetterheadOrg, branch: LetterheadBranch, extra: { taxId?: string | null } = {}): { registered: LetterheadBlock; workshop: LetterheadBlock | null } {
  const registration = [org.poBox ? `P.O. Box ${org.poBox}` : null, org.rcNumber ? `RC Number: ${org.rcNumber}` : null].filter(Boolean).join('  ·  ');
  const registered: LetterheadBlock = {
    eyebrow: 'REGISTERED BUSINESS',
    name: org.legalName || org.name,
    lines: [
      org.hqAddress,
      registration || null,
      org.hotlines.length ? `Phone: ${org.hotlines.join('  |  ')}` : null,
      org.website ? `Website: ${org.website}` : null,
      org.email ? `Email: ${org.email}` : null,
      extra.taxId ? `Tax ID (TIN): ${extra.taxId}` : null,
    ].filter((l): l is string => Boolean(l)),
  };
  const orgPhones = new Set(org.hotlines.map(digits));
  const phones = branch.hotlines.filter((h) => !orgPhones.has(digits(h)));
  const lines = [
    same(branch.address, org.hqAddress) ? null : branch.address,
    phones.length ? `Phone: ${phones.join('  |  ')}` : null,
    same(branch.email, org.email) ? null : branch.email ? `Email: ${branch.email}` : null,
  ].filter((l): l is string => Boolean(l));
  // A workshop that is the registered business itself, with nothing of its own to add, is not printed again.
  const workshop = !lines.length && (same(branch.name, registered.name) || same(branch.name, org.name)) ? null : { eyebrow: 'WORKSHOP', name: branch.name, lines };
  return { registered, workshop };
}
