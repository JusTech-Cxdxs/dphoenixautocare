import { LoadingLink } from '@/components/LoadingLink';
import { Icon, type IconName } from './Icon';

/**
 * A module's own tabs (Security, Scheduling…): icons, the current one in
 * green; on a narrow screen the tabs wrap onto a second line (nothing ever
 * scrolls sideways).
 */
export function SubNav({ tabs, active, label }: { tabs: { href: string; label: string; icon: IconName }[]; active: string; label: string }) {
  return (
    <nav aria-label={label} className="mb-6">
      <div className="flex flex-wrap gap-1 rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-1">
        {tabs.map((t) => {
          const on = active === t.href;
          return (
            <LoadingLink
              key={t.href}
              href={t.href}
              aria-current={on ? 'page' : undefined}
              className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-3.5 py-1.5 text-sm font-medium transition-colors ${on ? 'bg-[var(--ejo-primary)] text-white shadow-sm shadow-[var(--ejo-primary)]/25' : 'text-[var(--ejo-text-muted)] hover:bg-[var(--ejo-bg)] hover:text-[var(--ejo-text)]'}`}
            >
              <Icon name={t.icon} size={15} />
              {t.label}
            </LoadingLink>
          );
        })}
      </div>
    </nav>
  );
}
