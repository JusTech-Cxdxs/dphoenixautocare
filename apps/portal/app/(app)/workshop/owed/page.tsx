import { owedToCustomers } from '@/lib/customer-credit';
import Link from 'next/link';
import { layoutGuardRoute } from '@/lib/authz/layout-guard';
import { readPaging } from '@/lib/list-paging';
import { ListPager } from '@/components/ListPager';
import { LiveSearchInput } from '@/components/LiveSearchInput';
import { getOwedAndOverdue } from '@/lib/actions/receivables';
import { naira, type Tone } from '@/lib/crm';
import { reminderEmailable, reminderStageLabel } from '@/lib/money-rules';
import { formatDateOnly, formatDateTimeCompact } from '@/lib/utils/format-date';
import { pluralize } from '@/lib/utils/pluralize';
import { customerCanWhatsApp } from '@/lib/whatsapp-messages';
import { PageHeader } from '@/components/ui';
import { Chip, Empty, Kpi, Section } from '@/components/crm/ui';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { ReminderButtons } from '@/components/receivables/ReminderButtons';
import { CustomerLink } from '@/components/CustomerLink';
import { allows, myOrganisationId } from '@/lib/authz/server';

export const metadata = { title: 'Owed and overdue' };

const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]';
const td = 'px-3 py-2.5 align-top text-sm text-[var(--ejo-text)]';
const RELEASED: Record<string, string> = { CREDIT: 'Left on credit', CREDIT_OVER_LIMIT: 'Left over its credit limit (the MD)', MIN_PAID: 'Left part-paid', MD_OVERRIDE: 'Left on the MD’s say-so', FULL: 'Collected' };

function lateText(d: number | null, released = false): string {
  // No due date but the vehicle has gone: owed now (the release always gives the invoice a due date; this covers older rows).
  if (d === null) return released ? 'Due now (the vehicle has left)' : 'Pay before collection';
  if (d < 0) return `Due in ${-d} ${d === -1 ? 'day' : 'days'}`;
  if (d === 0) return 'Due today';
  return `${d} ${d === 1 ? 'day' : 'days'} overdue`;
}
function lateTone(d: number | null): Tone {
  if (d === null) return 'muted';
  if (d > 30) return 'error';
  if (d > 0) return 'error';
  if (d >= -3) return 'warning';
  return 'info';
}

/**
 * Stage 5: Owed and overdue, for the MD. By company (or person): what each
 * owes and how much is overdue; by invoice: the due date, days overdue, how
 * the vehicle left, every reminder sent (automatic email, the MD's email or
 * one-tap WhatsApp, with who and when), and buttons to remind now.
 */
export default async function OwedAndOverduePage({ searchParams }: { searchParams: Promise<{ view?: string; customer?: string; show?: string; q?: string; page?: string; size?: string }> }) {
  const refused = await layoutGuardRoute('/workshop/owed');
  if (refused) return refused;
  const sp = await searchParams;
  const customerId = sp.customer && /^[A-Za-z0-9_-]{1,64}$/.test(sp.customer) ? sp.customer : undefined;
  const view = sp.view === 'invoice' || customerId ? 'invoice' : 'company';
  const onlyOverdue = sp.show === 'overdue';
  const q = (sp.q ?? '').trim().slice(0, 80);
  // One page at a time (25 or 50), with the search and the view kept in the address.
  const data = await getOwedAndOverdue({ customerId, q, onlyOverdue, paging: readPaging(sp) });
  const t = data.totals;
  const rows = data.rows.items;
  const companies = data.companies.items;
  const who = customerId ? companies[0]?.name ?? null : null;
  const canSeeCustomers = await allows('crm.view');
  const orgId = await myOrganisationId();
  const owedToThem = orgId ? await owedToCustomers(orgId) : null;
  const params = { view: view === 'invoice' ? 'invoice' : undefined, customer: customerId, show: onlyOverdue ? 'overdue' : undefined, q: q || undefined };
  const tab = (on: boolean) => `inline-flex min-h-11 items-center rounded-full px-4 text-sm font-medium ${on ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'}`;

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <PageHeader
        icon="money"
        back={{ href: '/workshop', label: 'Back to Workshop' }}
        title={who ? `Owed and overdue: ${who}` : 'Owed and overdue'}
        description="What customers still owe on their invoices, how late it is, and every reminder sent. Reminders go by email automatically 3 days before the due date, on the day, 3 days after and then every week; send one now by email or WhatsApp from any invoice."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="owed-figures" data-owed={t.owed} data-overdue={t.overdue} data-invoices={t.invoices}>
        <Kpi icon="wallet" label="Owed now" value={t.owed} format="naira" hint={pluralize(t.invoices, 'invoice')} />
        <Kpi icon="alert" label="Overdue" value={t.overdue} format="naira" tone={t.overdue > 0 ? 'error' : undefined} hint={pluralize(t.overdueInvoices, 'invoice')} href="/workshop/owed?view=invoice&show=overdue" />
        <Kpi icon="clock" label="Due in the next 7 days" value={t.dueSoon} format="naira" tone={t.dueSoon > 0 ? 'warning' : undefined} />
        <Kpi icon="car" label="Still here, to pay before collection" value={t.beforeCollection} format="naira" />
      </div>
      {/* Row 18: what is owed TO customers (paid over a balance): the MD's figures, never sales or profit. */}
      {owedToThem && owedToThem.total > 0 ? <p className="mt-3 text-sm text-[var(--ejo-text)]" data-testid="owed-to-customers" data-amount={owedToThem.total} data-credit={owedToThem.credit} data-advances={owedToThem.advances}>Held for customers: <span className="font-semibold">{naira(owedToThem.total)}</span> — {naira(owedToThem.credit)} their credit (paid over a balance: used on their next job or refunded) and {naira(owedToThem.advances)} advances held for jobs whose estimates have not gone ahead. Not sales, not profit.</p> : null}

      <div className="mt-5 flex flex-wrap items-center gap-2" role="navigation" aria-label="How to list">
        <Link href="/workshop/owed" className={tab(view === 'company')} data-testid="owed-tab-company">By company</Link>
        <Link href="/workshop/owed?view=invoice" className={tab(view === 'invoice' && !onlyOverdue && !customerId)} data-testid="owed-tab-invoice">By invoice</Link>
        <Link href={`/workshop/owed?view=invoice&show=overdue${customerId ? `&customer=${customerId}` : ''}`} className={tab(onlyOverdue)} data-testid="owed-tab-overdue">Overdue only</Link>
        {customerId ? <Link href="/workshop/owed?view=invoice" className="inline-flex min-h-11 items-center text-sm text-[var(--ejo-primary)] hover:underline">Show every customer</Link> : null}
      </div>

      <form className="mt-4 flex flex-wrap gap-2" action="/workshop/owed" role="search" data-testid="owed-search">
        {view === 'invoice' ? <input type="hidden" name="view" value="invoice" /> : null}
        {onlyOverdue ? <input type="hidden" name="show" value="overdue" /> : null}
        {customerId ? <input type="hidden" name="customer" value={customerId} /> : null}
        <label htmlFor="owed-q" className="sr-only">Search what is owed</label>
        <LiveSearchInput id="owed-q" type="search" name="q" defaultValue={q} placeholder="Invoice or job card number, customer, company or plate…" className="min-h-11 w-full max-w-md rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] bg-[var(--ejo-bg)] px-3 py-2 text-sm text-[var(--ejo-text)]" />
        <button type="submit" className="min-h-11 rounded-[var(--ejo-radius-md)] border border-[var(--ejo-border)] px-4 text-sm font-medium text-[var(--ejo-text)] hover:bg-[var(--ejo-surface)]">Search</button>
      </form>

      <div className="mt-5 space-y-6">
        {view === 'company' ? (
          <Section icon="building" title="By company" subtitle="Companies and people with money owed, the most overdue first.">
            {companies.length === 0 ? <Empty icon="check" title={q ? 'Nothing matches the search' : 'Nothing is owed'} text={q ? 'Try another number or name.' : 'Every issued invoice is paid.'} /> : (
              <ResponsiveTable label="Owed by company" flush>
                <table className="w-full" data-testid="owed-by-company">
                  <thead><tr><th className={th}>Customer</th><th className={th}>Payment days</th><th className={th}>Invoices</th><th className={th}>Owed</th><th className={th}>Overdue</th><th className={th}>Oldest</th><th className={th}><span className="sr-only">Open</span></th></tr></thead>
                  <tbody>
                    {companies.map((c) => (
                      <tr key={c.customerId} className="border-t border-[var(--ejo-border)]" data-testid="owed-company-row">
                        <td className={td}><CustomerLink id={c.customerId} name={c.name} canView={canSeeCustomers} className="inline-flex min-h-11 items-center font-medium" />{c.organisation ? null : <span className="ml-1 text-xs text-[var(--ejo-text-muted)]">(individual)</span>}</td>
                        <td className={td} data-label="Payment days">{c.paymentTermsDays ? `${c.paymentTermsDays} ${c.paymentTermsDays === 1 ? 'day' : 'days'}` : 'Not on credit'}</td>
                        <td className={td} data-label="Invoices">{c.invoices}</td>
                        <td className={`${td} tabular-nums`} data-label="Owed">{naira(c.owed)}</td>
                        <td className={`${td} tabular-nums ${c.overdue > 0 ? 'font-semibold text-[var(--ejo-error)]' : ''}`} data-label="Overdue">{naira(c.overdue)}</td>
                        <td className={td} data-label="Oldest"><Chip tone={lateTone(c.oldestDays)}>{lateText(c.oldestDays)}</Chip></td>
                        <td className={td} data-actions><Link href={`/workshop/owed?customer=${c.customerId}`} className="inline-flex min-h-11 items-center text-sm font-medium text-[var(--ejo-primary)] hover:underline" data-testid="owed-company-open">See invoices</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResponsiveTable>
            )}
            <ListPager basePath="/workshop/owed" params={params} paging={data.companies.paging} total={data.companies.total} noun="customers" testId="owed-pager" />
          </Section>
        ) : (
          <Section icon="receipt" title={onlyOverdue ? 'Overdue invoices' : 'By invoice'} subtitle="Each invoice with a balance, the most overdue first, with the reminders sent.">
            {rows.length === 0 ? <Empty icon="check" title={q ? 'Nothing matches the search' : onlyOverdue ? 'Nothing is overdue' : 'Nothing is owed'} text={q ? 'Try another number or name.' : onlyOverdue ? 'Every invoice with a balance is still within its payment days.' : 'Every issued invoice is paid.'} /> : (
              <ul className="space-y-3" data-testid="owed-invoices">
                {rows.map((r) => (
                  <li key={r.invoiceId} className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4" data-testid="owed-invoice" data-invoice={r.invoiceNumber}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--ejo-text)]">
                          <a href={`/print/invoices/${r.invoiceId}`} target="_blank" rel="noopener" className="inline-flex min-h-11 items-center text-[var(--ejo-primary)] hover:underline">{r.invoiceNumber}</a>
                          {' · '}<Link href={`/workshop/job-cards/${r.jobCardId}`} prefetch={false} className="inline-flex min-h-11 items-center hover:underline">job card {r.jobNumber}</Link>
                        </p>
                        <p className="mt-0.5 text-sm text-[var(--ejo-text)]"><CustomerLink id={r.customerId} name={r.companyName ?? r.customerName} canView={canSeeCustomers} /> · {r.vehicle}{r.plate ? ` (${r.plate})` : ''}</p>
                        <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">
                          Invoiced {formatDateOnly(r.issuedAt)}{r.dueDate ? ` · due ${formatDateOnly(r.dueDate)}` : ''}{r.releasedAs ? ` · ${RELEASED[r.releasedAs] ?? r.releasedAs}` : ' · vehicle still here'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-lg font-bold tabular-nums text-[var(--ejo-text)]" data-testid="owed-balance">{naira(r.balance)}</p>
                        <Chip tone={lateTone(r.daysOverdue)}><span data-testid="owed-late">{lateText(r.daysOverdue, Boolean(r.releasedAs))}</span></Chip>
                        <p className="mt-1 text-[11px] text-[var(--ejo-text-muted)]">of {naira(r.total - r.credited)}{r.credited > 0 ? ' after credit notes' : ''}</p>
                      </div>
                    </div>
                    <div className="mt-3 border-t border-[var(--ejo-border)] pt-3">
                      <p className="text-xs font-semibold text-[var(--ejo-text-muted)]">Reminders sent</p>
                      {r.reminders.length === 0 ? <p className="mt-1 text-xs text-[var(--ejo-text-muted)]" data-testid="owed-no-reminders">None yet.{r.dueDate ? ' The first email goes 3 days before the due date.' : ''}</p> : (
                        <ul className="mt-1 space-y-0.5 text-xs text-[var(--ejo-text)]" data-testid="owed-reminders">
                          {r.reminders.map((m) => (
                            <li key={m.id} data-testid="owed-reminder">
                              {formatDateTimeCompact(m.sentAt)} · {m.channel === 'WHATSAPP' ? 'WhatsApp' : 'Email'} · {reminderStageLabel(m.stage)} · {m.sentBy ? `by ${m.sentBy}` : 'automatic'}{m.sentTo ? ` · to ${m.sentTo}` : ''}
                            </li>
                          ))}
                        </ul>
                      )}
                      {r.dueDate ? (
                        <div className="mt-3"><ReminderButtons invoiceId={r.invoiceId} canEmail={reminderEmailable(r.email)} canWhatsApp={customerCanWhatsApp({ phone: r.phone, altPhone: r.altPhone })} /></div>
                      ) : <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">The vehicle is still with us: this is paid before collection, so no reminder is sent.</p>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
            <ListPager basePath="/workshop/owed" params={params} paging={data.rows.paging} total={data.rows.total} noun="invoices" testId="owed-pager" />
          </Section>
        )}
      </div>
    </div>
  );
}
