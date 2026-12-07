import 'server-only';
import { allows } from '@/lib/authz/server';
import { PURCHASE_REQUEST_KEYS, type PermissionKey } from '@/lib/authz/catalogue';
import type { ActivityMay } from '@/lib/activity-visibility';

/**
 * The money topics of the workshop's history this person may be told about,
 * from the same permissions as the pages that show them (checked on the
 * server): profit (the MD), Purchase Requests, cost prices, and payments and
 * credit (recording payments, the owed list or the business figures).
 */
export async function activityMayFor(isMaster = false): Promise<ActivityMay> {
  if (isMaster) return { profit: true, purchase: true, cost: true, money: true };
  const yes = (k: PermissionKey) => allows(k).catch(() => false);
  const [profit, cost, purchase, pay, owed, figures] = await Promise.all([
    yes('finance.profit.view'), yes('workshop.cost.view'),
    Promise.all(PURCHASE_REQUEST_KEYS.map(yes)).then((a) => a.some(Boolean)),
    yes('workshop.payment.record'), yes('finance.receivables.view'), yes('analytics.business.view'),
  ]);
  return { profit, cost, purchase, money: pay || owed || figures || profit };
}
