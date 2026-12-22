import { prisma } from '@ejo/database';
import { cleanTitle } from '@ejo/utils/customer-name';

/**
 * Who a message to a customer is written to. An individual: themselves, by title and name. A company (a fleet):
 * its contact person when it has one, by the contact's title and name ("Dear Engr Lawal,"); the company's own
 * name when it has none. The contact is the one whose role says fleet, transport or logistics, else the first one added.
 * The result is what the message templates take as customerName, customerTitle and customerOrganisation.
 */
export type Addressee = { customerName: string; customerTitle: string | null; customerOrganisation: boolean };

type Who = { id?: string; fullName: string; title: string | null; customerType: unknown };

/** `customerId`: when the customer object was selected without its id, the record's own customerId. */
export async function addressee(c: Who, customerId?: string | null): Promise<Addressee> {
  const id = c.id ?? customerId ?? null;
  if (String(c.customerType) !== 'ORGANIZATION' || !id) return { customerName: c.fullName, customerTitle: c.title, customerOrganisation: String(c.customerType) === 'ORGANIZATION' };
  const contacts = await prisma.customerContact.findMany({ where: { customerId: id }, orderBy: { createdAt: 'asc' }, select: { title: true, name: true, role: true }, take: 20 });
  const named = contacts.filter((x) => x.name.trim());
  const pick = named.find((x) => /fleet|transport|logistic/i.test(x.role ?? '')) ?? named[0];
  if (!pick) return { customerName: c.fullName, customerTitle: c.title, customerOrganisation: true };
  return { customerName: pick.name.trim(), customerTitle: cleanTitle(pick.title), customerOrganisation: false };
}
