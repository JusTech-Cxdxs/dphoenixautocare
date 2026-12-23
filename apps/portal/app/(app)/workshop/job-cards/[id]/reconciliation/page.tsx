import Link from 'next/link';
import { notFound } from 'next/navigation';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { getJobReconciliation } from '@/lib/actions/purchase-requests';
import { CUSTOMER_GROUP_LABEL, type CustomerGroup } from '@/lib/estimate-line-types';
import { lineTypeWord } from '@/lib/estimate-line-types';
import { BackLink, PageTitle } from '@/components/ui';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { card, Figure, money, ProfitText, td, th } from '@/components/purchase-requests/ui';
import { marginText } from '@/lib/purchase-requests/rules';
import { nairaText } from '@/lib/whatsapp-messages';

export const metadata = { title: 'Reconciliation and profit' };

const SOURCE: Record<string, string> = { PURCHASE: 'From the purchase', ENTERED: 'Entered', CASH_GIVEN: 'Cash given (not yet retired)', NONE: 'Cost not entered' };

/**
 * The reconciliation on one job, for the MD alone: for each line what the
 * customer is charged, the cash given, what was actually spent, the change
 * brought back and the profit; then the profit by Parts & services, Labour
 * and Sundry, less the discount and credit notes. VAT is left out.
 */
export default async function ReconciliationPage({ params }: { params: Promise<{ id: string }> }) {
  const refused = await layoutGuardRoute('/workshop/job-cards/[id]/reconciliation');
  if (refused) return refused;
  const { id } = await params;
  const data = await getJobReconciliation(id).catch(() => null);
  if (!data) notFound();
  const p = data.profit;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-8">
      <BackLink href={`/workshop/job-cards/${id}`} label={<>Back to Job Card {data.jobNumber}</>} className="mb-4" />
      <PageTitle icon="file">Reconciliation and profit</PageTitle>
      <p className="mb-5 mt-1 text-sm text-[var(--ejo-text-muted)]">Job Card {data.jobNumber} · the MD only. {data.invoiced ? 'Invoiced.' : 'Not invoiced yet: the figures are the approved estimate’s.'} VAT is left out.</p>

      <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="recon-figures">
        <Figure label="Charged" value={nairaText(p.charged)} hint={p.deductions ? `after ${nairaText(p.deductions)} discount and credit` : undefined} testId="recon-charged" />
        <Figure label="Cost" value={nairaText(p.cost)} testId="recon-cost" />
        <Figure label="Profit" value={nairaText(p.profit)} tone={p.profit < 0 ? 'error' : 'success'} testId="recon-profit" />
        <Figure label="Margin" value={marginText(p.margin)} testId="recon-margin" />
      </div>
      {p.missingCost || p.provisional ? (
        <p className="mb-4 text-sm text-[var(--ejo-text-muted)]" data-testid="recon-notes">
          {p.missingCost ? `${p.missingCost} line${p.missingCost === 1 ? ' has' : 's have'} no cost price (counted as ₦0.00). ` : ''}
          {p.provisional ? `${p.provisional} purchase${p.provisional === 1 ? ' is' : 's are'} not retired yet: the cash given counts as the cost for now. ` : ''}
          <Link href={`/workshop/job-cards/${id}/purchases`} className="text-[var(--ejo-primary)] hover:underline">Enter cost prices</Link>
        </p>
      ) : null}

      <section className={`${card} mb-5`}>
        <h2 className="mb-2 text-base font-semibold text-[var(--ejo-text)]">Line by line</h2>
        <ResponsiveTable label="Reconciliation line by line" flush>
          <table className="w-full" data-testid="recon-table">
            <thead><tr><th className={th}>Line</th><th className={th}>Customer price</th><th className={th}>Cash given</th><th className={th}>Actual cost</th><th className={th}>Change returned</th><th className={th}>Cost</th><th className={th}>Profit</th></tr></thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.lineId} className="border-t border-[var(--ejo-border)]" data-testid="recon-row" data-line={r.description}>
                  <td className={td}>{r.description}<span className="block text-xs text-[var(--ejo-text-muted)]">{lineTypeWord(r.type)} · {SOURCE[r.costSource]}</span></td>
                  <td className={`${td} tabular-nums`} data-label="Customer price">{money(r.customerPrice)}</td>
                  <td className={`${td} tabular-nums`} data-label="Cash given">{money(r.cashGiven)}</td>
                  <td className={`${td} tabular-nums`} data-label="Actual cost">{money(r.actualCost)}</td>
                  <td className={`${td} tabular-nums`} data-label="Change returned">{money(r.changeReturned)}</td>
                  <td className={`${td} tabular-nums`} data-label="Cost">{money(r.cost)}</td>
                  <td className={td} data-label="Profit"><ProfitText profit={r.profit} margin={r.margin} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </ResponsiveTable>
      </section>

      <section className={card}>
        <h2 className="mb-2 text-base font-semibold text-[var(--ejo-text)]">By group</h2>
        <ResponsiveTable label="Profit by group" flush>
          <table className="w-full" data-testid="recon-groups">
            <thead><tr><th className={th}>Group</th><th className={th}>Charged</th><th className={th}>Cost</th><th className={th}>Profit</th></tr></thead>
            <tbody>
              {(['services', 'labour', 'sundry'] as CustomerGroup[]).map((g) => (
                <tr key={g} className="border-t border-[var(--ejo-border)]">
                  <td className={td}>{CUSTOMER_GROUP_LABEL[g]}</td>
                  <td className={`${td} tabular-nums`} data-label="Charged">{money(p.groups[g].charged)}</td>
                  <td className={`${td} tabular-nums`} data-label="Cost">{money(p.groups[g].cost)}</td>
                  <td className={td} data-label="Profit"><ProfitText profit={p.groups[g].profit} margin={p.groups[g].margin} /></td>
                </tr>
              ))}
              {p.deductions ? (
                <tr className="border-t border-[var(--ejo-border)]"><td className={td}>Discount and credit notes</td><td className={`${td} tabular-nums`} data-label="Charged">-{money(p.deductions)}</td><td className={td} /><td className={td} /></tr>
              ) : null}
              <tr className="border-t-2 border-[var(--ejo-text)] font-semibold">
                <td className={td}>Total</td>
                <td className={`${td} tabular-nums`} data-label="Charged">{money(p.charged)}</td>
                <td className={`${td} tabular-nums`} data-label="Cost">{money(p.cost)}</td>
                <td className={td} data-label="Profit"><ProfitText profit={p.profit} margin={p.margin} testId="recon-total-profit" /></td>
              </tr>
            </tbody>
          </table>
        </ResponsiveTable>
      </section>
    </div>
  );
}
