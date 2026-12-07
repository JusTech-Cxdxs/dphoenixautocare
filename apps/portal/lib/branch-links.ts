import { featureOn } from './modules';

/**
 * Where a branch's printed details (address, hotlines, email and the bank
 * account customers pay into) are changed. With several branches that is the
 * branch's own page under Branches; in the one-workshop edition (multiBranch
 * off) Branches is switched off, so it is Organisation → Workshop details.
 * Both save through the same guarded action (lib/actions/branches updateBranch).
 */
export function branchDetailsPath(branchId: string, o: { edit?: boolean; multiBranch?: boolean } = {}): string {
  const multi = o.multiBranch ?? featureOn('multiBranch');
  if (!multi) return `/organisation/workshop/${branchId}`;
  return o.edit ? `/branches/${branchId}?edit=true` : `/branches/${branchId}`;
}
