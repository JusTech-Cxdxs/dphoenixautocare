import { renderEmailLayout, html, greeting, para, list, callout } from './layout';

type Common = { contactName: string; contactTitle?: string | null; organisation?: boolean; fleetName: string; companyName: string; branchName?: string | null; logoUrl: string; workshopPhone: string | null };

/** To a fleet contact: the vehicles due (or overdue) for service, one line each. No staff names. */
export function renderFleetReminderEmail(o: Common & { lines: string[]; overdue: number }): { subject: string; html: string } {
  const n = o.lines.length;
  const what = n === 1 ? 'One vehicle is' : `${n} vehicles are`;
  const bodyHtml = html`
    ${greeting(o.contactName, o.contactTitle, o.organisation)}
    ${para(`${what} due for service in the ${o.fleetName} fleet:`)}
    ${list(o.lines)}
    ${callout(`To book ${n === 1 ? 'it' : 'them'} in, ${o.workshopPhone ? `call ${o.workshopPhone}` : 'call us'} and tell us the days that suit you. We will keep the bays free.`, o.overdue > 0 ? 'warning' : 'info')}
    ${para('Service is due by date or by mileage, whichever comes first. If a vehicle has covered more distance than we have on record, it may be due sooner.', 'small')}`;
  return {
    subject: `${n === 1 ? '1 vehicle' : `${n} vehicles`} due for service: ${o.fleetName}`,
    html: renderEmailLayout({
      previewText: `${what} due for service.`,
      companyName: o.companyName,
      logoUrl: o.logoUrl,
      orgContext: [o.branchName],
      status: { label: o.overdue > 0 ? 'Service overdue' : 'Service due soon', tone: o.overdue > 0 ? 'warning' : 'info' },
      heading: 'Vehicles due for service',
      bodyHtml,
      audience: 'customer',
      reason: `You are receiving this because you look after the ${o.fleetName} vehicles serviced by ${o.companyName}.`,
    }),
  };
}

/** To a fleet contact: the fleet report for a period, attached as PDF and Excel. */
export function renderFleetReportEmail(o: Common & { periodLabel: string; figures: string[] }): { subject: string; html: string } {
  const bodyHtml = html`
    ${greeting(o.contactName, o.contactTitle, o.organisation)}
    ${para(`Please find attached the fleet report for ${o.fleetName}, for ${o.periodLabel}: a PDF to read and an Excel file with the same figures.`)}
    ${list(o.figures)}
    ${para(`If anything does not match your records, ${o.workshopPhone ? `call us on ${o.workshopPhone}` : 'please call us'}.`)}`;
  return {
    subject: `Fleet report: ${o.fleetName} (${o.periodLabel})`,
    html: renderEmailLayout({
      previewText: `Fleet report for ${o.periodLabel}, attached as PDF and Excel.`,
      companyName: o.companyName,
      logoUrl: o.logoUrl,
      orgContext: [o.branchName],
      status: { label: 'Fleet report', tone: 'info' },
      heading: `Fleet report: ${o.periodLabel}`,
      bodyHtml,
      audience: 'customer',
      reason: `You are receiving this because you look after the ${o.fleetName} vehicles serviced by ${o.companyName}.`,
    }),
  };
}
