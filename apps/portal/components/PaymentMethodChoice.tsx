/**
 * How the money came in: Bank transfer (the usual way, chosen already) or
 * Cash. Two thumb-sized pills, so changing it is one tap, not a dropdown.
 */
export function PaymentMethodChoice() {
  const pill = 'relative flex min-h-11 flex-1 cursor-pointer items-center justify-center rounded-full border border-[var(--ejo-border)] px-3 text-sm font-medium text-[var(--ejo-text)] has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10 has-[:focus-visible]:outline has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-[var(--ejo-primary)]';
  const radio = 'absolute inset-0 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0';
  return (
    <fieldset className="col-span-full" data-testid="payment-method">
      <legend className="sr-only">Payment method</legend>
      <div className="flex gap-2">
        <label className={pill}><input type="radio" name="method" value="BANK_TRANSFER" defaultChecked className={radio} />Bank transfer</label>
        <label className={pill}><input type="radio" name="method" value="CASH" className={radio} />Cash</label>
      </div>
    </fieldset>
  );
}
