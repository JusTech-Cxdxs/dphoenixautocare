import { layoutGuardAny } from '@/lib/authz/layout-guard';
import { getSecurityRoles, searchStaffOptions, loadStaffOptions } from '@/lib/actions/security';
import { requestContractorFormAction } from '@/lib/actions/security-form-handlers';
import { SecurityNav } from '@/components/SecurityNav';
import { ContractorForm } from '@/components/ContractorForm';
import { FormFeedbackBanner } from '@/components/FormFeedbackBanner';
import { PageHeader } from '@/components/ui';

export default async function NewContractorPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  // The list and new passes: the Security desk and the heads / manager who approve them.
  // A single pass stays open to its host and requester (see getContractorPass).
  const refused = await layoutGuardAny(['security.view', 'security.pass.approve'], '/security/contractors');
  if (refused) return refused;
  const { error } = await searchParams;
  const roles = await getSecurityRoles();
  return (
    <div className="p-4 sm:p-8">
      <PageHeader
        icon="hardhat"
        back={{ href: "/security/contractors", label: "Back to Contractors" }}
        title="Request a contractor pass"
      />
      <p className="mb-4 mt-1 max-w-2xl text-sm text-[var(--ejo-text-muted)]">The Manager approves it; Security then signs the team in and out at the gate on each working day it covers.</p>
      <SecurityNav active="/security/contractors" />
      {error ? <div className="mb-6 max-w-2xl"><FormFeedbackBanner kind="error" message={error} /></div> : null}
      <div className="max-w-2xl rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4 sm:p-6">
        <ContractorForm isFrontDesk={roles.isFrontDesk} action={requestContractorFormAction} search={searchStaffOptions} loadDefaultOptions={loadStaffOptions} />
      </div>
    </div>
  );
}
