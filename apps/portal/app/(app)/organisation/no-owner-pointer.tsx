import Link from 'next/link';
import { platformOwnerMissing } from '@/lib/actions/first-owner';

/**
 * The platform account's pointer while its organisation has no Owner / MD:
 * nobody can add people until one is appointed (Organisation → Owner / MD).
 * Renders nothing for anyone else, or once the MD exists.
 */
export async function NoOwnerPointer({ className = '' }: { className?: string }) {
  const missing = await platformOwnerMissing();
  if (!missing) return null;
  return (
    <div className={`rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-warning)]/40 bg-[var(--ejo-warning)]/10 p-4 text-left text-sm text-[var(--ejo-text)] ${className}`} data-testid="no-owner-pointer">
      <p className="font-semibold">{missing.organisationName} has no Owner / MD yet.</p>
      <p className="mt-1">
        Appoint one under <Link href="/organisation#owner-md" className="font-semibold text-[var(--ejo-primary)] underline underline-offset-2">Organisation → Owner / MD</Link>. Until then nobody can give logins or manage people.
      </p>
    </div>
  );
}
