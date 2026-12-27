import { EstimateAnswerForm } from '@/components/EstimateAnswerForm';
import { naira } from '@/lib/customer-portal/format';
import { shownKobo } from '@ejo/utils/billing';
import type { RevisionView } from '@/lib/estimate-revision-core';

/**
 * Extra work found, for the customer to approve: what was found, the new
 * items only (in the three customer groups), anything taken off, and
 * Approve / Decline. What they approved before is not affected.
 */
export function RevisionToApprove({ view, token, revisionId }: { view: RevisionView; token?: string; revisionId?: string }) {
  return (
    <div data-testid="revision-to-approve">
      <p className="text-sm text-slate-700">While working on your vehicle we found something else that needs attention: <strong>{view.reason.trim().replace(/[.!\s]+$/, '')}</strong>.</p>
      <p className="mt-1 text-sm text-slate-600">{view.removals.length ? 'You are approving the new items and the lines taken off below. The rest of the work you approved before is not affected.' : 'You are only approving the new items below. The work you approved before is not affected.'}</p>
      <table className="mt-4 w-full text-sm">
        <thead>
          <tr className="border-b border-slate-200 text-left text-xs uppercase tracking-wide text-slate-500">
            <th className="py-2 pr-2 font-semibold">New item</th>
            <th className="py-2 pr-2 text-right font-semibold">Quantity</th>
            <th className="py-2 text-right font-semibold">Amount</th>
          </tr>
        </thead>
        <tbody>
          {view.lines.map((l) => (
            <tr key={l.id} className="border-b border-slate-100 align-top" data-testid="revision-item">
              <td className="py-2 pr-2 text-slate-900">{l.description}<span className="block text-xs text-slate-500">{l.group}</span></td>
              <td className="py-2 pr-2 text-right tabular-nums text-slate-700">{l.quantity}{l.unitOfMeasure ? ` ${l.unitOfMeasure}` : ''}</td>
              <td className="py-2 text-right tabular-nums text-slate-900">{naira(l.amount)}</td>
            </tr>
          ))}
          {view.removals.map((r) => (
            <tr key={r.id} className="border-b border-slate-100 align-top">
              <td className="py-2 pr-2 text-slate-900">Taken off: {r.description}<span className="block text-xs text-slate-500">{r.reason}</span></td>
              <td />
              <td className="py-2 text-right tabular-nums text-slate-900">−{naira(r.amount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <dl className="mt-3 space-y-1 text-sm">
        <div className="flex justify-between gap-3 font-bold"><dt className="text-slate-900">Extra work</dt><dd className="tabular-nums text-slate-900" data-testid="revision-added">{naira(view.added)}</dd></div>
        {view.removed > 0 ? <div className="flex justify-between gap-3"><dt className="text-slate-600">Taken off</dt><dd className="tabular-nums text-slate-900">−{naira(view.removed)}</dd></div> : null}
        {/* Stage 5: what it does to the total (VAT and any discount included), and the total after it: what Approve agrees to. */}
        <div className="flex justify-between gap-3 border-t border-slate-200 pt-1"><dt className="text-slate-600">Change to your total</dt><dd className="tabular-nums text-slate-900" data-testid="revision-change">{view.change < 0 ? '−' : '+'}{naira(Math.abs(view.change))}</dd></div>
        <div className="flex justify-between gap-3 font-bold"><dt className="text-slate-900">Your new total</dt><dd className="tabular-nums text-slate-900" data-testid="revision-new-total">{naira(view.newTotal)}</dd></div>
        <p className="text-xs text-slate-500">VAT and any discount apply as on your estimate, and are included in the new total.</p>
      </dl>
      <div className="mt-6">
        <EstimateAnswerForm token={token} revisionId={revisionId} approveLabel="Approve the extra work" declineLabel="Decline the extra work" shown={{ changeKobo: shownKobo(view.change), newTotalKobo: shownKobo(view.newTotal) }} />
      </div>
    </div>
  );
}
