import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { vehicleTag } from '@ejo/utils/vehicle-ref';
import { canRevealPrivate } from '@/lib/private-customers';
import { customerName } from '@ejo/utils/customer-name';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { allows } from '@/lib/authz/server';
import { notFound } from 'next/navigation';
import { getExternalProcurementRequest, getExternalProcurementRequestAuditTrail } from '@/lib/actions/sourcing';
import { listEligibleManagersForBranch, listEligibleFinanceOfficersForBranch, currentUserIsMasterAdmin, currentUserId } from '@/lib/actions/workshop';
import {
  approveExternalProcurementRequestFormAction,
  disburseExternalProcurementRequestFormAction,
  rejectExternalProcurementRequestFormAction,
  addExternalProcurementSupplementaryLineFormAction,
  sendExternalProcurementToManagerFormAction,
} from '@/lib/actions/sourcing-form-handlers';
import { LoadingLink } from '@/components/LoadingLink';
import { PrintMenu } from '@/components/print/PrintMenu';
import { SubmitButton } from '@/components/SubmitButton';
import { FormPendingOverlay } from '@/components/FormPendingOverlay';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { SupplementaryLineRow } from '@/components/SupplementaryLineRow';
import { pluralizeWord } from '@/lib/utils/pluralize';
import { formatDateTime } from '@/lib/utils/format-date';
import { BackLink, PageTitle } from '@/components/ui';
import { CustomerLink } from '@/components/CustomerLink';
import { RefineTextButton } from '@/components/enyo/RefineTextButton';

const STATUS_LABEL: Record<string, string> = {
  PENDING_FINANCE_REVIEW: 'Awaiting Finance review',
  PENDING_MANAGER_APPROVAL: 'Awaiting Manager approval',
  APPROVED: 'Approved — awaiting disbursement',
  DISBURSED: 'Disbursed',
  REJECTED: 'Rejected',
};

const TYPE_LABEL: Record<string, string> = {
  EXTERNAL_PART: 'External Part',
  EXTERNAL_JOB: 'External Job',
};

function formatNaira(amount: number): string {
  return `₦${amount.toLocaleString('en-NG')}`;
}

export default async function ExternalProcurementDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ error?: string; status?: string }>;
}) {
  const refused = await layoutGuardRoute('/workshop/external-procurement/[id]');
  if (refused) return refused;
  const reveal = await canRevealPrivate();
  const { id } = await params;
  const { error, status } = await searchParams;
  const request = await getExternalProcurementRequest(id);
  if (!request) notFound();
  // Customer names link to their Customers (CRM) page for those who may open it.
  const canSeeCustomers = await allows('crm.view');

  const [isMasterAdmin, viewerId, eligibleManagers, eligibleFinance, auditTrail] = await Promise.all([
    currentUserIsMasterAdmin(),
    currentUserId(),
    listEligibleManagersForBranch(request.branchId),
    listEligibleFinanceOfficersForBranch(request.branchId),
    getExternalProcurementRequestAuditTrail(id),
  ]);
  const isEligibleManager = isMasterAdmin || eligibleManagers.supervisors.some((m: { id: string }) => m.id === viewerId);
  const isEligibleFinance = isMasterAdmin || eligibleFinance.supervisors.some((m: { id: string }) => m.id === viewerId);
  // Separation of duties (the server enforces it too): nobody reviews,
  // approves or pays out a request they raised or already approved.
  // The master administrator may sign a second step (audited), so a new installation is never stuck.
  const reviewBlocked = !isMasterAdmin && viewerId === request.requestedById;
  const approveBlocked = !isMasterAdmin && (viewerId === request.requestedById || viewerId === request.financeReviewedById);
  const payBlocked = !isMasterAdmin && (viewerId === request.requestedById || viewerId === request.managerApprovedById);
  // Finance's changes to supplementary lines go on the timeline, so a
  // removed line still has a record.
  const supplementaryLineEvents = auditTrail.filter((e: (typeof auditTrail)[number]) => e.action.startsWith('external_procurement.supplementary_line_'));

  // Running total during review (original figure plus Finance's lines).
  // The figure is fixed only at Manager approval (request.approvedTotal).
  const supplementaryTotal = request.supplementaryLines.reduce(
    (sum: number, line: (typeof request.supplementaryLines)[number]) => sum + Number(line.amount),
    0,
  );
  const runningTotal = Number(request.estimatedAmount) + supplementaryTotal;

  return (
    <div className="p-8">
      <BackLink href="/workshop/external-procurement" label="Back to External Procurement" className="mb-4" />
      <div className="mb-2 flex items-center gap-2">
        <PageTitle icon="cart">External Procurement Request</PageTitle>
      </div>
      <p className="mb-6 text-sm text-[var(--ejo-text-muted)]">{request.referenceNumber}</p>

      {error ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="error" message={error} />
        </div>
      ) : null}
      {status === 'line_added' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Line added." />
        </div>
      ) : null}
      {status === 'line_removed' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Line removed." />
        </div>
      ) : null}
      {status === 'sent_to_manager' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Sent to the Manager for approval." />
        </div>
      ) : null}
      {status === 'approved' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Approved — now awaiting Finance disbursement." />
        </div>
      ) : null}
      {status === 'disbursed' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Disbursed." />
        </div>
      ) : null}
      {status === 'rejected' ? (
        <div className="mb-6 max-w-xl">
          <FormFeedbackBanner kind="success" message="Rejected." />
        </div>
      ) : null}

      <div className="max-w-4xl overflow-hidden rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)]">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-[var(--ejo-border)] p-6">
          <div>
            <h2 className="text-sm font-semibold text-[var(--ejo-text)]">{request.referenceNumber}</h2>
          </div>
          <span className="rounded-full bg-[var(--ejo-info)]/15 px-3 py-1 text-xs font-medium text-[var(--ejo-info)]">
            {request.status === 'PENDING_MANAGER_APPROVAL' && isEligibleManager && !approveBlocked ? 'Waiting for you (Manager)'
              : request.status === 'PENDING_FINANCE_REVIEW' && isEligibleFinance && !reviewBlocked ? 'Waiting for you (Finance)'
              : request.status === 'APPROVED' && isEligibleFinance && !payBlocked ? 'Waiting for you to pay out (Finance)'
              : STATUS_LABEL[request.status] ?? request.status}
          </span>
        </div>

        <div className="grid gap-4 border-b border-[var(--ejo-border)] p-6 sm:grid-cols-2">
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Job Card</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">
              <LoadingLink href={`/workshop/job-cards/${request.jobCard.id}`} className="text-[var(--ejo-primary)] hover:underline">
                {request.jobCard.jobNumber}
              </LoadingLink>
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Customer</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]"><CustomerLink id={request.jobCard.customer.id} name={customerName(request.jobCard.customer, reveal)} canView={canSeeCustomers} /></dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Vehicle</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">
              {[request.jobCard.vehicle.year, request.jobCard.vehicle.make, request.jobCard.vehicle.model, request.jobCard.vehicle.engineType].filter(Boolean).join(' ') || 'No vehicle details on file'}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Plate No.</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">{vehicleTag(request.jobCard.vehicle, reveal) ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">VIN / Chassis</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">{request.jobCard.vehicle.chassisNumber ?? '—'}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Date of Request</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">{formatDateTime(new Date(request.createdAt))}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Requested By</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">{request.requestedBy.fullName}</dd>
          </div>
          <div>
            <dt className="text-xs text-[var(--ejo-text-muted)]">Technician in Charge</dt>
            <dd className="text-sm font-medium text-[var(--ejo-text)]">{request.jobCard.assignedTechnician?.fullName ?? '—'}</dd>
          </div>
        </div>

        <ResponsiveTable flush className="p-4 sm:p-6">
          {request.lines.length > 0 ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-[var(--ejo-border)] text-left text-xs text-[var(--ejo-text-muted)]">
                  <th className="px-3 py-2">S/N</th>
                  <th className="px-3 py-2">Description</th>
                  <th className="px-3 py-2">Type</th>
                  <th className="px-3 py-2 text-right">Quantity</th>
                  <th className="px-3 py-2 text-right">Amount</th>
                </tr>
              </thead>
              <tbody>
                {request.lines.map((line: (typeof request.lines)[number], i: number) => (
                  <tr key={line.id} className="border-b border-[var(--ejo-border)] last:border-0">
                    <td data-hide-stacked className="px-3 py-2 text-[var(--ejo-text-muted)]">{i + 1}</td>
                    <td data-wide data-label="Description" className="px-3 py-2 font-medium text-[var(--ejo-text)]">{line.description}</td>
                    <td data-label="Type" className="px-3 py-2 text-[var(--ejo-text-muted)]">{line.estimateLineItem?.type ? (TYPE_LABEL[line.estimateLineItem.type] ?? line.estimateLineItem.type) : '—'}</td>
                    <td data-label="Quantity" className="px-3 py-2 text-right text-[var(--ejo-text)]">
                      {Number(line.quantity)} {line.unitOfMeasure ? pluralizeWord(Number(line.quantity), line.unitOfMeasure) : ''}
                    </td>
                    <td data-label="Amount" className="px-3 py-2 text-right text-[var(--ejo-text)]">{formatNaira(Number(line.amount))}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-[var(--ejo-border)] font-medium text-[var(--ejo-text)]">
                  <td className="px-3 py-2" colSpan={3}>
                    {request.lines.length} {request.lines.length === 1 ? 'Item' : 'Items'} total
                  </td>
                  <td />
                  <td className="px-3 py-2 text-right">{formatNaira(Number(request.estimatedAmount))}</td>
                </tr>
              </tfoot>
            </table>
          ) : (
            // Older single-line request.
            <div>
              <p className="text-sm text-[var(--ejo-text)]">{request.description}</p>
              {request.estimateLineItem ? <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">From estimate: {request.estimateLineItem.description}</p> : null}
              <p className="mt-3 text-sm text-[var(--ejo-text)]">
                Technician&apos;s original figure — locked, never edited: <span className="font-medium">{formatNaira(Number(request.estimatedAmount))}</span>
              </p>
            </div>
          )}

          {request.supplementaryLines.length > 0 ? (
            <div className="mt-4 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] p-3">
              <p className="mb-2 text-xs font-medium text-[var(--ejo-text-muted)]">Finance&apos;s supplementary lines</p>
              <div className="space-y-1.5">
                {request.supplementaryLines.map((line: (typeof request.supplementaryLines)[number]) => (
                  <SupplementaryLineRow
                    key={`${line.id}-${line.description}-${line.amount.toString()}`}
                    requestId={request.id}
                    lineId={line.id}
                    description={line.description}
                    amount={Number(line.amount)}
                    addedByName={line.addedBy.fullName}
                    canEdit={request.status === 'PENDING_FINANCE_REVIEW' && isEligibleFinance}
                  />
                ))}
              </div>
            </div>
          ) : null}

          <p className="mt-3 border-t border-[var(--ejo-border)] pt-3 text-sm text-[var(--ejo-text)]">
            {request.approvedTotal !== null ? (
              <>
                Approved total — locked at Manager approval: <span className="font-medium">{formatNaira(Number(request.approvedTotal))}</span>
              </>
            ) : (
              <>
                Running total so far: <span className="font-medium">{formatNaira(runningTotal)}</span>
              </>
            )}
            {request.disbursedAmount !== null ? (
              <>
                {' '}
                · Disbursed: <span className="font-medium">{formatNaira(Number(request.disbursedAmount))}</span>
              </>
            ) : null}
          </p>
        </ResponsiveTable>
      </div>

      <div className="mt-6 grid max-w-4xl gap-6 xl:grid-cols-[minmax(0,1fr)_360px]">
        <div className="space-y-6">
          {request.status === 'DISBURSED' ? (
            <PrintMenu orgHref={`/print/external-procurement/${request.id}`} clientHref={`/print/external-procurement/${request.id}?variant=client`} clientLabel="Requester Copy" />
          ) : null}
          {request.status === 'PENDING_FINANCE_REVIEW' && isEligibleFinance && reviewBlocked ? (<p className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm text-[var(--ejo-text-muted)]" data-testid="sod-note">You raised this request, so another Finance colleague reviews it.</p>) : request.status === 'PENDING_FINANCE_REVIEW' && isEligibleFinance ? (
            <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-info)]/30 bg-[var(--ejo-info)]/5 p-6">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Finance Review</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Add any extra costs (transport, logistics). The technician&apos;s figure above can&apos;t be changed, only added to.
              </p>
              <form action={addExternalProcurementSupplementaryLineFormAction} className="mt-3 flex flex-wrap items-end gap-2">
                <FormPendingOverlay />
                <input type="hidden" name="requestId" value={request.id} />
                <div className="flex-1" style={{ minWidth: '160px' }}>
                  <label htmlFor="workshop-external-procurement-description" className="mb-1 block text-xs text-[var(--ejo-text-muted)]">Description</label>
                  <input id="workshop-external-procurement-description"
                    name="description"
                    required
                    placeholder="e.g. Transport, Logistics"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  />
                </div>
                <div className="w-32">
                  <label htmlFor="workshop-external-procurement-amount" className="mb-1 block text-xs text-[var(--ejo-text-muted)]">Amount</label>
                  <input id="workshop-external-procurement-amount"
                    name="amount"
                    type="number"
                    step="0.01"
                    min="0.01"
                    required
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  />
                </div>
                <SubmitButton label="Add Line" pendingLabel="Adding…" className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-bg)]" />
              </form>

              <div className="mt-4 grid gap-3 border-t border-[var(--ejo-border)] pt-4 sm:grid-cols-2">
                <form action={sendExternalProcurementToManagerFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="requestId" value={request.id} />
                  <input type="hidden" name="jobCardId" value={request.jobCard.id} />
                  <SubmitButton
                    label="Send to Manager"
                    pendingLabel="Sending…"
                    className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-3 py-2 text-xs font-medium text-white hover:opacity-90"
                  />
                </form>
                <form action={rejectExternalProcurementRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="requestId" value={request.id} />
                  <input type="hidden" name="jobCardId" value={request.jobCard.id} />
                  <textarea id="workshop-external-procurement-id-text-1" name="reason" required rows={1} placeholder="Reason for rejection" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text)]" />
                  <RefineTextButton targetId="workshop-external-procurement-id-text-1" />
                  <SubmitButton label="Reject" pendingLabel="Rejecting…" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)] px-3 py-2 text-xs font-medium text-[var(--ejo-error)] hover:bg-[var(--ejo-error)]/5" />
                </form>
              </div>
            </div>
          ) : null}

          {request.status === 'PENDING_MANAGER_APPROVAL' && isEligibleManager && approveBlocked ? (<p className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm text-[var(--ejo-text-muted)]" data-testid="sod-note">You already took part in this request (raised or reviewed it), so another manager approves it.</p>) : request.status === 'PENDING_MANAGER_APPROVAL' && isEligibleManager ? (
            <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-warning)]/30 bg-[var(--ejo-warning)]/5 p-6">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Manager Approval</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Approving the full combined total of {formatNaira(runningTotal)} — the technician&apos;s own {formatNaira(Number(request.estimatedAmount))} plus Finance&apos;s {formatNaira(supplementaryTotal)} in supplementary costs.
              </p>
              <div className="mt-3 grid gap-3 sm:grid-cols-2">
                <form action={approveExternalProcurementRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="requestId" value={request.id} />
                  <input type="hidden" name="jobCardId" value={request.jobCard.id} />
                  <textarea id="workshop-external-procurement-id-text-2" name="notes" rows={2} placeholder="Notes (optional)" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text)]" />
                  <RefineTextButton targetId="workshop-external-procurement-id-text-2" />
                  <SubmitButton label="Approve" pendingLabel="Approving…" className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-3 py-2 text-xs font-medium text-white hover:opacity-90" />
                </form>
                <form action={rejectExternalProcurementRequestFormAction} className="space-y-2">
                  <FormPendingOverlay />
                  <input type="hidden" name="requestId" value={request.id} />
                  <input type="hidden" name="jobCardId" value={request.jobCard.id} />
                  <textarea id="workshop-external-procurement-id-text-3" name="reason" required rows={2} placeholder="Reason for rejection" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-xs text-[var(--ejo-text)]" />
                  <RefineTextButton targetId="workshop-external-procurement-id-text-3" />
                  <SubmitButton label="Reject" pendingLabel="Rejecting…" className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-error)] px-3 py-2 text-xs font-medium text-[var(--ejo-error)] hover:bg-[var(--ejo-error)]/5" />
                </form>
              </div>
            </div>
          ) : null}

          {request.status === 'APPROVED' && isEligibleFinance && payBlocked ? (<p className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-4 text-sm text-[var(--ejo-text-muted)]" data-testid="sod-note">You already took part in this request (raised or approved it), so another Finance colleague pays it out.</p>) : request.status === 'APPROVED' && isEligibleFinance ? (
            <div className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-info)]/30 bg-[var(--ejo-info)]/5 p-6">
              <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Finance Disbursement</h2>
              <p className="mt-1 text-xs text-[var(--ejo-text-muted)]">
                Disbursing the approved {formatNaira(Number(request.approvedTotal ?? 0))} — locked at approval, not editable here. Only how it was paid gets recorded now.
              </p>
              <form action={disburseExternalProcurementRequestFormAction} className="mt-3 space-y-3">
                <FormPendingOverlay />
                <input type="hidden" name="requestId" value={request.id} />
                <input type="hidden" name="jobCardId" value={request.jobCard.id} />
                <div>
                  <label htmlFor="workshop-external-procurement-paymentMethod" className="mb-1 block text-xs text-[var(--ejo-text-muted)]">Payment Method</label>
                  <input id="workshop-external-procurement-paymentMethod"
                    name="paymentMethod"
                    required
                    list="payment-method-suggestions"
                    placeholder="e.g. Cash, Transfer"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  />
                  <datalist id="payment-method-suggestions">
                    <option value="Cash" />
                    <option value="Transfer" />
                    <option value="Cheque" />
                  </datalist>
                </div>
                <div>
                  <label htmlFor="workshop-external-procurement-paymentReference" className="mb-1 block text-xs text-[var(--ejo-text-muted)]">Payment Reference (optional — bank/transaction ref for a transfer)</label>
                  <input id="workshop-external-procurement-paymentReference"
                    name="paymentReference"
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  />
                </div>
                <div>
                  <label htmlFor="workshop-external-procurement-id-text-4" className="mb-1 block text-xs text-[var(--ejo-text-muted)]">Notes (optional)</label>
                  <textarea id="workshop-external-procurement-id-text-4"
                    name="disbursementNotes"
                    rows={2}
                    className="w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]"
                  />
                  <RefineTextButton targetId="workshop-external-procurement-id-text-4" />
                </div>
                <SubmitButton label="Disburse" pendingLabel="Disbursing…" className="w-full rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 py-2 text-sm font-medium text-white hover:opacity-90" />
              </form>
            </div>
          ) : null}
        </div>

        <div className="h-fit rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-5 ejo-side-panel">
          <h2 className="text-sm font-semibold text-[var(--ejo-text)]">Timeline</h2>
          <dl className="mt-3 space-y-3 text-sm">
            <div>
              <dt className="text-xs text-[var(--ejo-text-muted)]">Requested</dt>
              <dd className="text-[var(--ejo-text)]">{request.requestedBy.fullName} · {formatDateTime(new Date(request.createdAt))}</dd>
            </div>
            {supplementaryLineEvents
              .slice()
              .reverse()
              .map((event: (typeof supplementaryLineEvents)[number]) => {
                const meta = event.metadata as { description?: string; amount?: number; from?: { description: string; amount: number }; to?: { description: string; amount: number } } | null;
                const label =
                  event.action === 'external_procurement.supplementary_line_added'
                    ? 'Supplementary line added'
                    : event.action === 'external_procurement.supplementary_line_edited'
                      ? 'Supplementary line edited'
                      : 'Supplementary line removed';
                return (
                  <div key={event.id}>
                    <dt className="text-xs text-[var(--ejo-text-muted)]">{label}</dt>
                    <dd className="text-[var(--ejo-text)]">
                      {event.userName} · {formatDateTime(new Date(event.createdAt))}
                      {meta?.description ? <><br />{meta.description} — ₦{meta.amount?.toLocaleString('en-NG')}</> : null}
                      {meta?.to ? <><br />{meta.to.description} — ₦{meta.to.amount.toLocaleString('en-NG')} (was {meta.from?.description} — ₦{meta.from?.amount.toLocaleString('en-NG')})</> : null}
                    </dd>
                  </div>
                );
              })}
            {request.financeReviewedBy ? (
              <div>
                <dt className="text-xs text-[var(--ejo-text-muted)]">Sent to Manager by Finance</dt>
                <dd className="text-[var(--ejo-text)]">{request.financeReviewedBy.fullName} · {request.financeReviewedAt ? formatDateTime(new Date(request.financeReviewedAt)) : ''}</dd>
              </div>
            ) : null}
            {request.managerApprovedBy ? (
              <div>
                <dt className="text-xs text-[var(--ejo-text-muted)]">Manager Approved</dt>
                <dd className="text-[var(--ejo-text)]">{request.managerApprovedBy.fullName} · {request.managerApprovedAt ? formatDateTime(new Date(request.managerApprovedAt)) : ''}</dd>
              </div>
            ) : null}
            {request.disbursedBy ? (
              <div>
                <dt className="text-xs text-[var(--ejo-text-muted)]">Disbursed</dt>
                <dd className="text-[var(--ejo-text)]">
                  {request.disbursedBy.fullName} · {request.disbursedAt ? formatDateTime(new Date(request.disbursedAt)) : ''}
                  {request.paymentMethod ? <><br />via {request.paymentMethod}{request.paymentReference ? ` — ${request.paymentReference}` : ''}</> : null}
                </dd>
              </div>
            ) : null}
            {request.rejectedBy ? (
              <div>
                <dt className="text-xs text-[var(--ejo-error)]">Rejected ({request.rejectionStage === 'FINANCE_REVIEW' ? 'Finance Review' : 'Manager Approval'})</dt>
                <dd className="text-[var(--ejo-text)]">{request.rejectedBy.fullName} · {request.rejectedAt ? formatDateTime(new Date(request.rejectedAt)) : ''}</dd>
                <dd className="mt-1 text-xs text-[var(--ejo-text-muted)]">{request.rejectionReason}</dd>
              </div>
            ) : null}
          </dl>
        </div>
      </div>
    </div>
  );
}
