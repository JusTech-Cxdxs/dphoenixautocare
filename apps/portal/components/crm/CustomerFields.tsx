'use client';

import { useId, useState } from 'react';
import { CUSTOMER_TITLES } from '@ejo/utils/customer-name';
import { WhatsAppConsentField } from '@/components/WhatsAppConsentField';

const field = 'w-full rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)] focus:border-[var(--ejo-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--ejo-primary)]/20';
const labelCls = 'mb-1 block text-xs font-medium text-[var(--ejo-text-muted)]';
const req = <span className="text-[var(--ejo-error)]">*</span>;
const PHONE_PATTERN = '\\+?[0-9 ]{7,20}';
const PILL = 'relative flex min-h-11 cursor-pointer items-center justify-center gap-2 rounded-full border border-[var(--ejo-border)] px-4 text-sm font-medium has-[:checked]:border-[var(--ejo-primary)] has-[:checked]:bg-[var(--ejo-primary)]/10';

export type CustomerFieldValues = Partial<Record<'customerType' | 'title' | 'fullName' | 'phone' | 'altPhone' | 'email' | 'address' | 'tags' | 'contactTitle' | 'contactName' | 'contactPhone' | 'isPrivate' | 'whatsappOptIn', string>>;

/** The title box: suggestions in a list, and anything else can be typed. */
export function TitleInput({ id, name = 'title', defaultValue, label = 'Title' }: { id: string; name?: string; defaultValue?: string; label?: string }) {
  const listId = `${id}-list`;
  return (
    <div>
      <label className={labelCls} htmlFor={id}>{label}</label>
      <input id={id} name={name} list={listId} maxLength={20} defaultValue={defaultValue ?? ''} autoComplete="off" placeholder="Mr, Chief, Dr…" className={field} />
      <datalist id={listId}>{CUSTOMER_TITLES.map((t) => <option key={t} value={t} />)}</datalist>
    </div>
  );
}

/**
 * The customer fields, shared by the Customers form, the Workshop form and the quick check-in.
 * Individual or Fleet comes first. Only the name (a fleet: the company name) is compulsory; for a private
 * customer it may be a short name or a code. The phone and a fleet's contact person are optional, and what is
 * missing shows on the customer as "details missing". Email is optional (none means no
 * Client Portal account), the address is optional (under "More details"). The private tick shows
 * only to people who may see private customers.
 */
export function CustomerFields({ idPrefix = 'cf', values = {}, canPrivate = false, layout = 'grid' }: { idPrefix?: string; values?: CustomerFieldValues; canPrivate?: boolean; layout?: 'grid' | 'stack' }) {
  const group = useId();
  const wide = layout === 'stack' ? '' : 'sm:col-span-2 lg:col-span-3';
  const v = values;
  const [kind, setKind] = useState<'INDIVIDUAL' | 'ORGANIZATION'>(v.customerType === 'ORGANIZATION' ? 'ORGANIZATION' : 'INDIVIDUAL');
  const [address, setAddress] = useState(v.address ?? '');
  const fleet = kind === 'ORGANIZATION';
  return (
    <>
      <fieldset className={`${wide}`}>
        <legend className={labelCls}>Who is the customer? {req}</legend>
        <div className="grid grid-cols-2 gap-2">
          <label className={PILL}>
            <input type="radio" name="customerType" value="INDIVIDUAL" checked={!fleet} onChange={() => setKind('INDIVIDUAL')} data-testid="customer-kind-individual" className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0" aria-describedby={`${group}-kind`} />
            Individual
          </label>
          <label className={PILL}>
            <input type="radio" name="customerType" value="ORGANIZATION" checked={fleet} onChange={() => setKind('ORGANIZATION')} data-testid="customer-kind-fleet" className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0" aria-describedby={`${group}-kind`} />
            Fleet (company)
          </label>
        </div>
        <p id={`${group}-kind`} className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">{fleet ? 'A fleet is a company with its own vehicles: give the company name and a contact person.' : 'A person who brings their own vehicle.'}</p>
      </fieldset>

      {fleet ? (
        <>
          <div className={`${wide}`}>
            <label className={labelCls} htmlFor={`${idPrefix}-name`}>Company name {req}</label>
            <input id={`${idPrefix}-name`} name="fullName" required maxLength={120} defaultValue={v.fullName ?? ''} placeholder="e.g. Dangote Transport Ltd" className={field} />
          </div>
          <TitleInput id={`${idPrefix}-contact-title`} name="contactTitle" label="Contact person’s title" defaultValue={v.contactTitle} />
          <div>
            <label className={labelCls} htmlFor={`${idPrefix}-contact-name`}>Contact person <span className="font-normal">(optional)</span></label>
            <input id={`${idPrefix}-contact-name`} name="contactName" maxLength={120} defaultValue={v.contactName ?? ''} placeholder="First and last name" className={field} />
          </div>
          <div>
            <label className={labelCls} htmlFor={`${idPrefix}-phone`}>Contact phone <span className="font-normal">(optional)</span></label>
            <input id={`${idPrefix}-phone`} name="phone" type="tel" minLength={7} maxLength={20} pattern={PHONE_PATTERN} title="Digits, spaces and a leading + (7–20 characters)" defaultValue={v.phone ?? ''} placeholder="0803 123 4567" className={field} />
          </div>
        </>
      ) : (
        <>
          <TitleInput id={`${idPrefix}-title`} defaultValue={v.title} />
          <div>
            <label className={labelCls} htmlFor={`${idPrefix}-name`}>Full name {req}</label>
            <input id={`${idPrefix}-name`} name="fullName" required maxLength={120} defaultValue={v.fullName ?? ''} placeholder="A name, or a short name or code" className={field} />
          </div>
          <div>
            <label className={labelCls} htmlFor={`${idPrefix}-phone`}>Phone <span className="font-normal">(optional)</span></label>
            <input id={`${idPrefix}-phone`} name="phone" type="tel" minLength={7} maxLength={20} pattern={PHONE_PATTERN} title="Digits, spaces and a leading + (7–20 characters)" defaultValue={v.phone ?? ''} placeholder="0803 123 4567" className={field} />
          </div>
        </>
      )}

      <div className={`${wide}`}>
        <label className={labelCls} htmlFor={`${idPrefix}-email`}>Email <span className="font-normal">(optional)</span></label>
        <input id={`${idPrefix}-email`} name="email" type="email" maxLength={200} defaultValue={v.email ?? ''} placeholder="Leave empty if they have none" className={field} />
        <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">Without an email there is no Client Portal account and no welcome email; their updates go by WhatsApp or by hand. No email is ever made up.</p>
      </div>

      {canPrivate ? (
        <div className={`flex items-start gap-2 text-sm text-[var(--ejo-text)] ${wide}`}>
          <input id={`${idPrefix}-private`} type="checkbox" name="isPrivate" value="yes" defaultChecked={v.isPrivate === 'yes'} data-testid="private-customer" className="mt-0.5 h-4 w-4" aria-describedby={`${idPrefix}-private-hint`} />
          <div>
            <label htmlFor={`${idPrefix}-private`}>Private customer: keep this customer’s details out of view</label>
            <p id={`${idPrefix}-private-hint`} className="text-xs text-[var(--ejo-text-muted)]">Only the MD and the Administrator see the name, phone and vehicle. Everyone else sees “Private client” and a number. Their Client Portal works as for anyone with an email; they are left out of broadcasts.</p>
          </div>
        </div>
      ) : null}

      <details className={`${wide} rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-3 py-2`} open={Boolean(v.address || v.altPhone || v.tags)}>
        <summary className="cursor-pointer text-sm font-medium text-[var(--ejo-text)]">More details <span className="font-normal text-[var(--ejo-text-muted)]">(optional)</span></summary>
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <div>
            <label className={labelCls} htmlFor={`${idPrefix}-alt`}>Second phone</label>
            <input id={`${idPrefix}-alt`} name="altPhone" type="tel" maxLength={20} pattern={PHONE_PATTERN} title="Digits, spaces and a leading + (7–20 characters)" defaultValue={v.altPhone ?? ''} className={field} />
          </div>
          <div>
            <label className={labelCls} htmlFor={`${idPrefix}-tags`}>Tags</label>
            <input id={`${idPrefix}-tags`} name="tags" maxLength={300} defaultValue={v.tags ?? ''} placeholder="e.g. Fleet, Regular" className={field} />
          </div>
          <div className="sm:col-span-2">
            <label className={labelCls} htmlFor={`${idPrefix}-address`}>Address</label>
            <input id={`${idPrefix}-address`} name="address" maxLength={80} defaultValue={v.address ?? ''} onChange={(e) => setAddress(e.target.value)} placeholder="e.g. Plot 3, Cheesebrough, Lagos" className={field} />
            <p className="mt-1 flex justify-between gap-3 text-[11px] text-[var(--ejo-text-muted)]"><span>One short line, printed on Job Cards.</span><span className="tabular-nums">{address.length}/80</span></p>
          </div>
        </div>
      </details>

      <div className={`${wide}`}>
        <WhatsAppConsentField key={`w-${v.whatsappOptIn ?? ''}`} initial={v.whatsappOptIn !== undefined ? v.whatsappOptIn === 'yes' : undefined} />
      </div>
    </>
  );
}
