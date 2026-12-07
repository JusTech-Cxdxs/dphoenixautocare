/**
 * Which history entries a person may be told about in the news bar
 * ("Latest") and the activity list. Being on a job (a technician assigned
 * to it) shows its work, never its money: cost prices, selling prices,
 * Purchase Requests, profit, payments and credit stay with the people who
 * hold the matching permission. Pure, so the feed and the tests share it.
 */

export type ActivityTopic = 'profit' | 'purchase' | 'cost' | 'money';

/** What the person may see, from their permissions (checked on the server). */
export type ActivityMay = {
  /** finance.profit.view (the MD). */
  profit: boolean;
  /** Any Purchase Request right (procurement.epr.*). */
  purchase: boolean;
  /** workshop.cost.view: cost and selling prices. */
  cost: boolean;
  /** Payments, refunds, invoices, credit: recording payments, the owed list or the business figures. */
  money: boolean;
};

/** The money topic of an entry, or null for an ordinary work entry. */
export function activityTopic(action: string): ActivityTopic | null {
  const a = action.toLowerCase();
  if (/profit|reconcil|money_downloaded/.test(a)) return 'profit';
  if (/^(purchase_request|external_procurement)\./.test(a) || /(^|[._])epr([._]|$)/.test(a)) return 'purchase';
  if (/(^|[._])(cost|costs|price|prices|margin)([._]|$)|_cost_|_price_|line_cost|selling_price|target_margin|pricing/.test(a)) return 'cost';
  if (/payment|refund|credit|invoice|^receipt\.|deposit|discount|cash/.test(a)) return 'money';
  return null;
}

/** Leave this entry out for this person? */
export function activityHidden(action: string, may: ActivityMay): boolean {
  const t = activityTopic(action);
  return t !== null && !may[t];
}
