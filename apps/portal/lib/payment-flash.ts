import 'server-only';
import { cookies } from 'next/headers';

/**
 * Why a payment was refused, handed from the form's action to the Job Card page
 * in a short-lived cookie of this browser, never in the address: a crafted link
 * can only show the person their own last message (or the fixed fallback).
 */
const COOKIE = 'dpa_payment_error';
export const PAYMENT_ERROR_FALLBACK = 'The payment was not recorded. Check the amount and try again.';

export async function flashPaymentError(jobCardId: string, message: string): Promise<void> {
  try {
    (await cookies()).set(COOKIE, JSON.stringify({ j: jobCardId, m: message.slice(0, 300) }), { path: '/workshop', maxAge: 120, httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production' });
  } catch {
    // No cookie: the page shows the fixed wording.
  }
}

/** The refusal to show on this Job Card's page (`?paymentError=1` in the address), else null. */
export async function readPaymentError(jobCardId: string, flagged: string | undefined): Promise<string | null> {
  if (!flagged) return null;
  try {
    const raw = (await cookies()).get(COOKIE)?.value;
    const v = raw ? (JSON.parse(raw) as { j?: unknown; m?: unknown }) : null;
    if (v && v.j === jobCardId && typeof v.m === 'string' && v.m.trim()) return v.m;
  } catch {
    // Fall through to the fixed wording.
  }
  return PAYMENT_ERROR_FALLBACK;
}
