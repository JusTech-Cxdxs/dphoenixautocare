import Link from 'next/link';
import { guardPage } from '@/lib/authz/server';
import { getOwedAndOverdue } from '@/lib/actions/receivables';
import { naira, type Tone } from '@/lib/crm';
import { reminderStageLabel } from '@/lib/money-rules';
import { formatDateOnly, formatDateTimeCompact } from '@/lib/utils/format-date';
import { pluralize } from '@/lib/utils/pluralize';
import { customerCanWhatsApp } from '@/lib/whatsapp-messages';
import { hasEmail } from '@/lib/customer-email';
import { PageHeader } from '@/components/ui';
import { Chip, Empty, Kpi, Section } from '@/components/crm/ui';
import { ResponsiveTable } from '@/components/ui/ResponsiveTable';
import { ReminderButtons } from '@/components/receivables/ReminderButtons';

export const metadata = { title: 'Owed and overdue' };

const th = 'px-3 py-2 text-left text-[11px] font-semibold uppercase tracking-wide text-[var(--ejo-text-muted)]';
const td = 'px-3 py-2.5 align-top text-sm text-[var(--ejo-text)]';
const RELEASED: Record<string, string> = { CREDIT: 'Left on credit', MIN_PAID: 'Left part-paid', MD_OVERRIDE: 'Left on the MD’s say-so', FULL: 'Collected' };

function lateText(d: number | null): string {
  if (d === null) return 'Pay before collection';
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
export default async function OwedAndOverduePage({ searchParams }: { searchParams: Promise<{ view?: string; customer?: string; show?: string }> }) {
  await guardPage('finance.receivables.view', '/workshop/owed');
  const sp = await searchParams;
  const customerId = sp.customer && /^[A-Za-z0-9_-]{1,64}$/.test(sp.customer) ? sp.customer : undefined;
  const view = sp.view === 'invoice' || customerId ? 'invoice' : 'company';
  const onlyOverdue = sp.show === 'overdue';
  const data = await getOwedAndOverdue({ customerId });
  const t = data.totals;
  const rows = onlyOverdue ? data.rows.filter((r) => r.overdue) : data.rows;
  const who = customerId ? data.companies[0]?.name ?? null : null;
  const tab = (on: boolean) => `inline-flex min-h-10 items-center rounded-full px-4 text-sm font-medium ${on ? 'bg-[var(--ejo-primary)] text-white' : 'border border-[var(--ejo-border)] text-[var(--ejo-text)] hover:border-[var(--ejo-primary)]'}`;

  return (
    <div className="w-full max-w-7xl p-4 sm:p-8">
      <PageHeader
        icon="money"
        back={{ href: '/workshop', label: 'Back to Workshop' }}
        title={who ? `Owed and overdue: ${who}` : 'Owed and overdue'}
        description="What customers still owe on their invoices, how late it is, and every reminder sent. Reminders go by email automatically 3 days before the due date, on the day, 3 days after and then every week; send one now by email or WhatsApp from any invoice."
      />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="owed-figures">
        <Kpi icon="wallet" label="Owed now" value={t.owed} format="naira" hint={pluralize(t.invoices, 'invoice')} />
        <Kpi icon="alert" label="Overdue" value={t.overdue} format="naira" tone={t.overdue > 0 ? 'error' : undefined} hint={pluralize(t.overdueInvoices, 'invoice')} href="/workshop/owed?view=invoice&show=overdue" />
        <Kpi icon="clock" label="Due in the next 7 days" value={t.dueSoon} format="naira" tone={t.dueSoon > 0 ? 'warning' : undefined} />
        <Kpi icon="car" label="Still here, to pay before collection" value={t.beforeCollection} format="naira" />
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-2" role="navigation" aria-label="How to list">
        <Link href="/workshop/owed" className={tab(view === 'company')} data-testid="owed-tab-company">By company</Link>
        <Link href="/workshop/owed?view=invoice" className={tab(view === 'invoice' && !onlyOverdue && !customerId)} data-testid="owed-tab-invoice">By invoice</Link>
        <Link href={`/workshop/owed?view=invoice&show=overdue${customerId ? `&customer=${customerId}` : ''}`} className={tab(onlyOverdue)} data-testid="owed-tab-overdue">Overdue only</Link>
        {customerId ? <Link href="/workshop/owed?view=invoice" className="text-sm text-[var(--ejo-primary)] hover:underline">Show every customer</Link> : null}
      </div>

      <div className="mt-5 space-y-6">
        {view === 'company' ? (
          <Section icon="building" title="By company" subtitle="Companies and people with money owed, the most overdue first.">
            {data.companies.length === 0 ? <Empty icon="check" title="Nothing is owed" text="Every issued invoice is paid." /> : (
              <ResponsiveTable label="Owed by company" flush>
                <table className="w-full" data-testid="owed-by-company">
                  <thead><tr><th className={th}>Customer</th><th className={th}>Payment days</th><th className={th}>Invoices</th><th className={th}>Owed</th><th className={th}>Overdue</th><th className={th}>Oldest</th><th className={th}><span className="sr-only">Open</span></th></tr></thead>
                  <tbody>
                    {data.companies.map((c) => (
                      <tr key={c.customerId} className="border-t border-[var(--ejo-border)]" data-testid="owed-company-row">
                        <td className={td}><Link href={`/crm/customers/${c.customerId}`} prefetch={false} className="font-medium text-[var(--ejo-primary)] hover:underline">{c.name}</Link>{c.organisation ? null : <span className="ml-1 text-xs text-[var(--ejo-text-muted)]">(individual)</span>}</td>
                        <td className={td} data-label="Payment days">{c.paymentTermsDays ? `${c.paymentTermsDays} ${c.paymentTermsDays === 1 ? 'day' : 'days'}` : 'Not on credit'}</td>
                        <td className={td} data-label="Invoices">{c.invoices}</td>
                        <td className={`${td} tabular-nums`} data-label="Owed">{naira(c.owed)}</td>
                        <td className={`${td} tabular-nums ${c.overdue > 0 ? 'font-semibold text-[var(--ejo-error)]' : ''}`} data-label="Overdue">{naira(c.overdue)}</td>
                        <td className={td} data-label="Oldest"><Chip tone={lateTone(c.oldestDays)}>{lateText(c.oldestDays)}</Chip></td>
                        <td className={td} data-actions><Link href={`/workshop/owed?customer=${c.customerId}`} className="text-sm font-medium text-[var(--ejo-primary)] hover:underline" data-testid="owed-company-open">See invoices</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </ResponsiveTable>
            )}
          </Section>
        ) : (
          <Section icon="receipt" title={onlyOverdue ? 'Overdue invoices' : 'By invoice'} subtitle="Each invoice with a balance, the most overdue first, with the reminders sent.">
            {rows.length === 0 ? <Empty icon="check" title={onlyOverdue ? 'Nothing is overdue' : 'Nothing is owed'} text={onlyOverdue ? 'Every invoice with a balance is still within its payment days.' : 'Every issued invoice is paid.'} /> : (
              <ul className="space-y-3" data-testid="owed-invoices">
                {rows.map((r) => (
                  <li key={r.invoiceId} className="rounded-[var(--ejo-radius-lg)] border border-[var(--ejo-border)] bg-[var(--ejo-surface)] p-4" data-testid="owed-invoice" data-invoice={r.invoiceNumber}>
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-[var(--ejo-text)]">
                          <a href={`/print/invoices/${r.invoiceId}`} target="_blank" rel="noopener" className="text-[var(--ejo-primary)] hover:underline">{r.invoiceNumber}</a>
                          {' · '}<Link href={`/workshop/job-cards/${r.jobCardId}`} prefetch={false} className="hover:underline">job card {r.jobNumber}</Link>
                        </p>
                        <p className="mt-0.5 text-sm text-[var(--ejo-text)]"><Link href={`/crm/customers/${r.customerId}`} prefetch={false} className="hover:underline">{r.companyName ?? r.customerName}</Link> · {r.vehicle}{r.plate ? ` (${r.plate})` : ''}</p>
                        <p className="mt-0.5 text-xs text-[var(--ejo-text-muted)]">
                          Invoiced {formatDateOnly(r.issuedAt)}{r.dueDate ? ` · due ${formatDateOnly(r.dueDate)}` : ''}{r.releasedAs ? ` · ${RELEASED[r.releasedAs] ?? r.releasedAs}` : ' · vehicle still here'}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="text-lg font-bold tabular-nums text-[var(--ejo-text)]" data-testid="owed-balance">{naira(r.balance)}</p>
                        <Chip tone={lateTone(r.daysOverdue)}><span data-testid="owed-late">{lateText(r.daysOverdue)}</span></Chip>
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
                        <div className="mt-3"><ReminderButtons invoiceId={r.invoiceId} canEmail={hasEmail(r.email)} canWhatsApp={customerCanWhatsApp({ phone: r.phone, altPhone: r.altPhone })} /></div>
                      ) : <p className="mt-2 text-xs text-[var(--ejo-text-muted)]">The vehicle is still with us: this is paid before collection, so no reminder is sent.</p>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        )}
      </div>
    </div>
  );
}
