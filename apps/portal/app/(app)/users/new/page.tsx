import { layoutGuard } from '@/lib/authz/layout-guard';
import { rolesForNewStaff, staffPlacementOptions } from '@/lib/actions/users-admin';
import { ROLE_DESCRIPTIONS } from '@/lib/authz/catalogue';
import { AddStaffForm } from '@/components/AddStaffForm';
import { Icon, PageHeader, SectionCard } from '@/components/ui';
import { featureOn } from '@/lib/modules';

export const metadata = { title: 'Add a staff member' };

/**
 * Adding a person has its own page: three clear steps on the left, and on the
 * right what happens when they are added — nothing squeezed above the list of
 * people, nothing drawn over it.
 */
export default async function AddStaffPage() {
  const refused = await layoutGuard('admin.users.manage', '/users');
  if (refused) return refused;
  const [roles, placement] = await Promise.all([rolesForNewStaff(), staffPlacementOptions()]);
  const branchName = new Map(placement.branches.map((b) => [b.id, b.name]));
  const next: { icon: 'badge' | 'mail' | 'key' | 'history'; title: string; text: string }[] = [
    { icon: 'badge', title: 'An employee ID is issued', text: 'Automatically, from the branch: organisation, branch and a number. Nobody types it.' },
    { icon: 'mail', title: 'With a login: an email, or a link on screen', text: 'Either a welcome email (employee ID, role, what they may do, the house rules and a link to set their own password, valid 72 hours), or a one-time link shown here to open on their phone: no email needed. Without a login: a staff record only, and no emails.' },
    { icon: 'key', title: 'They choose their own password', text: 'You never see it and it is never emailed. If the link runs out, use “Get a new set-password link” or “Send the welcome email again” on their card.' },
    { icon: 'history', title: 'It is all on record', text: 'Adding them, every role change and every switch-off is in the audit trail, and they are emailed whenever their access changes.' },
  ];
  return (
    <div className="w-full max-w-6xl p-4 sm:p-8">
      <PageHeader
        icon="user-plus"
        title="Add a staff member"
        description={!featureOn('multiBranch') ? 'Name, role, department, phone and employee ID. A login is optional.' : placement.branchLocked ? `To ${branchName.get(placement.branchLocked) ?? 'your branch'}. Administrator roles are given by headquarters.` : 'To any branch of the organisation.'}
        back={{ href: '/users', label: 'Back to Users' }}
      />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_320px]">
        <div id="add-staff">
          <AddStaffForm
            branchLocked={placement.branchLocked}
            multiBranch={featureOn('multiBranch')}
            lockedBranchName={placement.branchLocked ? branchName.get(placement.branchLocked) : undefined}
            branches={placement.branches.map((b) => ({ value: b.id, label: b.name }))}
            departments={placement.departments.map((d) => ({ value: d.id, label: d.name, branchId: d.branchId }))}
            roles={roles.filter((r) => !r.isPlatform).map((r) => ({ value: r.id, label: r.name, description: ROLE_DESCRIPTIONS[r.slug] }))}
          />
        </div>
        <aside className="space-y-4 ejo-side-panel-lg">
          <SectionCard icon="info" title="When you add them">
            <ol className="space-y-4">
              {next.map((s) => (
                <li key={s.title} className="flex gap-3">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--ejo-primary)]/10 text-[var(--ejo-primary)]" aria-hidden="true"><Icon name={s.icon} size={14} /></span>
                  <span className="min-w-0"><span className="block text-sm font-medium text-[var(--ejo-text)]">{s.title}</span><span className="block text-xs leading-relaxed text-[var(--ejo-text-muted)]">{s.text}</span></span>
                </li>
              ))}
            </ol>
          </SectionCard>
          <p className="rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] p-3 text-xs leading-relaxed text-[var(--ejo-text-muted)]">Someone leaving? Switch their account off from their card on Users: they are signed out everywhere at once and nothing they did is changed.</p>
        </aside>
      </div>
    </div>
  );
}
