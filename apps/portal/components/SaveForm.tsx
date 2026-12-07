'use client';

import { useCallback, useState, type FormHTMLAttributes, type ReactNode } from 'react';
import { SavingContext, TAKING_LONG, useSave, type NoAnswer } from './useSave';

/**
 * A <form action={serverAction}> whose save follows the server's answer
 * (components/useSave), for the steps that must never look stuck: money,
 * approvals, releases and anything sent to a customer. Use it in place of
 * <form> with the same server action; SubmitButton, ConfirmDeleteButton and
 * FormPendingOverlay inside it show "on its way" until the server answers
 * (or, when it answers with a new page, until that page shows). An error
 * the server throws reaches the page's error screen, as with a plain form.
 * With no answer within the time limit, the form is usable again and says
 * so above its fields. Not for a form whose buttons carry their own formAction.
 */
export function SaveForm({ action, children, ...rest }: { action: (fd: FormData) => Promise<void>; children: ReactNode } & Omit<FormHTMLAttributes<HTMLFormElement>, 'action' | 'onSubmit' | 'children'>) {
  const [crash, setCrash] = useState<{ err: unknown } | null>(null);
  const save = useCallback((_prev: 'late' | null, fd: FormData) => action(fd).then(() => null), [action]);
  const failed = useCallback((why: NoAnswer, _fd: FormData, err?: unknown): 'late' | null => {
    if (why === 'late') return 'late';
    setCrash({ err });
    return null;
  }, []);
  const { state, pending, onSubmit } = useSave<'late' | null>(save, null, failed);
  if (crash) throw crash.err;
  return (
    <SavingContext.Provider value={pending}>
      <form action={action} onSubmit={onSubmit} {...rest}>
        {state === 'late' && !pending ? <p role="status" className="mb-2 w-full basis-full rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" data-testid="save-taking-long">{TAKING_LONG}</p> : null}
        {children}
      </form>
    </SavingContext.Provider>
  );
}
