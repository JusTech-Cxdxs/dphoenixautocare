import type { StepWarning, WarningDraft } from '@/lib/skips-core';

/**
 * The one shared warning (flexible but documented): one line and one button, "Continue". Put it inside the form
 * whose press it answers: Continue sends the same form again with confirm=<kind>, and the kinds already continued
 * past are carried along, so nothing is asked twice. No pop-up.
 */
export function OneTapWarning({ warning, confirmed = [] }: { warning: StepWarning; confirmed?: readonly string[] }) {
  return (
    <div role="alert" data-testid="one-tap-warning" data-kind={warning.kind} className="flex flex-wrap items-center gap-3 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-warning)]/50 bg-[var(--ejo-warning)]/[0.08] px-3 py-2 text-sm text-[var(--ejo-text)] sm:col-span-2 lg:col-span-3">
      {confirmed.map((k) => <input key={k} type="hidden" name="confirm" value={k} />)}
      <p className="min-w-0 flex-1 basis-56">{warning.message}</p>
      <button type="submit" name="confirm" value={warning.kind} data-testid="one-tap-continue" className="min-h-11 rounded-[var(--ejo-radius-md)] bg-[var(--ejo-primary)] px-4 text-sm font-semibold text-white hover:opacity-90">
        Continue
      </button>
    </div>
  );
}

/** The warning for a page whose form redirected: the same fields sent again, with one "Continue". */
export function OneTapResend({ action, draft, children }: { action: (f: FormData) => Promise<void>; draft: WarningDraft; children?: React.ReactNode }) {
  return (
    <form action={action} className="mt-3 grid gap-2" data-testid="one-tap-resend">
      {draft.entries.map(([k, v], i) => <input key={`${k}-${i}`} type="hidden" name={k} value={v} />)}
      <OneTapWarning warning={draft.warning} confirmed={draft.confirmed} />
      {children}
    </form>
  );
}
