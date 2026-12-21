import 'server-only';
import { prisma, type Prisma } from '@ejo/database';
import { cleanName, cleanOptional, cleanOptionalEmail, cleanPhone, cleanPrimaryAddress, normaliseTags, CrmInputError } from '@/lib/crm';
import { cleanTitle, customerNameForStaffText } from '@ejo/utils/customer-name';
import { nextPrivateNumber, nextWorkshopNumber } from '@/lib/private-customers';
import { writeAuditLog } from '@/lib/workshop-core';

/**
 * Registering a customer and a vehicle (Phase 2): the one place the rules live, used by the
 * Customers form, the Workshop form and the quick check-in. Server-only and NOT a 'use server'
 * file: the callers check who may do it, then call these.
 *
 *   Individual or Fleet is chosen first. A fleet has the company name and a contact person
 *   (title, name, phone). The title is optional. The email is optional: with none there is no
 *   Client Portal account and no welcome email, and none is ever made up. The address is optional.
 *   A private (VIP) customer is numbered per organisation (P-0007) in the same transaction and gets
 *   no portal account and no welcome email. A vehicle with no plate (and every private customer's
 *   vehicle) is given the organisation's next workshop number.
 */

export type RegisterCustomerInput = {
  customerType: 'INDIVIDUAL' | 'ORGANIZATION';
  organisationId: string;
  /** The person's title; for a fleet the contact person's title goes in `contact`. */
  title?: string | null;
  /** The person's name, or the company's name for a fleet. */
  fullName: string;
  phone: string;
  altPhone?: string | null;
  email?: string | null;
  address?: string | null;
  tags?: string[];
  whatsappOptIn?: boolean;
  isPrivate?: boolean;
  /** A fleet's contact person. */
  contact?: { title?: string | null; name?: string | null; phone?: string | null } | null;
};

/** What happened about the Client Portal: the welcome email is only ever sent for 'welcome'. */
export type PortalOutcome = 'welcome' | 'no_email' | 'private' | 'existing';

export type RegisteredCustomer = {
  customer: Awaited<ReturnType<typeof prisma.customer.create>>;
  wasExisting: boolean;
  portal: PortalOutcome;
};

const digits = (s: string | null | undefined) => (s ?? '').replace(/\D/g, '');

/** Validates a registration and writes it. `actorId` is the colleague registering. */
export async function registerCustomerCore(actorId: string, input: RegisterCustomerInput): Promise<RegisteredCustomer> {
  const type = input.customerType === 'ORGANIZATION' ? 'ORGANIZATION' : 'INDIVIDUAL';
  const fleet = type === 'ORGANIZATION';
  const fullName = cleanName(input.fullName, fleet ? 'Company name' : 'Customer name');
  const title = cleanTitle(input.title);
  const email = cleanOptionalEmail(input.email);
  const phone = cleanPhone(input.phone, { required: true, label: 'Phone number' })!;
  const altPhone = cleanPhone(input.altPhone, { required: false, label: 'Second phone number' });
  const address = cleanPrimaryAddress(input.address);
  const tags = normaliseTags(input.tags ?? []);
  let contact: { title: string | null; name: string; phone: string | null } | null = null;
  if (fleet) {
    const contactName = cleanOptional(input.contact?.name, 120, 'Contact person');
    if (!contactName) throw new CrmInputError('A fleet needs a contact person: give their name and phone number.');
    contact = { title: cleanTitle(input.contact?.title), name: contactName, phone: cleanPhone(input.contact?.phone ?? input.phone, { required: true, label: 'Contact phone' }) };
  }

  // A returning customer never gets a second record: the same email, or (with no email) the same name and phone.
  const existing = email
    ? await prisma.customer.findUnique({ where: { email } })
    : await prisma.customer.findFirst({ where: { organisationId: input.organisationId, email: null, fullName: { equals: fullName, mode: 'insensitive' }, phone: { not: null } } }).then((c) => (c && digits(c.phone) === digits(phone) ? c : null));
  if (existing) {
    if (existing.organisationId !== input.organisationId) throw new CrmInputError('That email address is already registered on the platform — use a different email for this customer.');
    return { customer: existing, wasExisting: true, portal: 'existing' };
  }

  const isPrivate = input.isPrivate === true;
  const customer = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const privateNumber = isPrivate ? await nextPrivateNumber(tx, input.organisationId) : null;
    const created = await tx.customer.create({
      data: {
        organisationId: input.organisationId,
        customerType: type,
        title,
        fullName,
        address,
        email,
        phone,
        altPhone,
        tags,
        createdById: actorId,
        ...(isPrivate ? { isPrivate: true, privateNumber, privateSetAt: new Date(), privateSetById: actorId } : {}),
        // WhatsApp agreement, as the colleague recorded it on the form (off unless ticked).
        ...(input.whatsappOptIn === true ? { whatsappOptIn: true, whatsappOptInAt: new Date(), whatsappOptInById: actorId } : {}),
        ...(contact ? { contacts: { create: { title: contact.title, name: contact.name, phone: contact.phone, role: 'Fleet contact' } } } : {}),
      },
    });
    return created;
  });

  // Staff-facing history never carries a private customer's name, phone, email or address.
  await writeAuditLog({
    userId: actorId,
    organisationId: customer.organisationId,
    action: 'customer.created',
    entityType: 'Customer',
    entityId: customer.id,
    metadata: isPrivate
      ? { actor: 'staff', fullName: customerNameForStaffText(customer), customerType: customer.customerType, private: true }
      : { actor: 'staff', fullName: customer.fullName, title, email: customer.email, customerType: customer.customerType, phone, address, whatsappOptIn: input.whatsappOptIn === true, portal: email ? 'welcome' : 'no_email' },
  });

  return { customer, wasExisting: false, portal: isPrivate ? 'private' : email ? 'welcome' : 'no_email' };
}

export type RegisterVehicleInput = {
  customerId: string;
  make: string;
  model: string;
  vehicleType?: 'PASSENGER' | 'COMMERCIAL' | null;
  year?: number | null;
  plateNumber?: string | null;
  chassisNumber?: string | null;
  engineNumber?: string | null;
  engineType?: string | null;
  colour?: string | null;
  mileage?: number | null;
};

/** Nigerian plates are written like "LAG 123 AA". Stored uppercased with single spaces. */
export function normalizePlate(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, ' ');
}

/** VINs are 17 characters with no spaces. Stored uppercased for duplicate matching. */
export function normalizeChassis(value: string): string {
  return value.trim().toUpperCase().replace(/\s+/g, '');
}

/** What a vehicle needs to start: make and model. The plate, the VIN and the year are optional. */
export function checkVehicleFields(input: { make?: string | null; model?: string | null; chassisNumber?: string | null; year?: number | null }): { make: string; model: string; chassisNumber: string | null; year: number | null } {
  const make = (input.make ?? '').trim();
  const model = (input.model ?? '').trim();
  if (!make || !model) throw new CrmInputError('Give the vehicle’s make and model. The plate, the chassis number and the year can be added later.');
  const rawVin = (input.chassisNumber ?? '').trim();
  const chassisNumber = rawVin ? normalizeChassis(rawVin) : null;
  if (chassisNumber && chassisNumber.length !== 17) throw new CrmInputError('Chassis / VIN must be exactly 17 characters, or left empty.');
  const year = input.year ?? null;
  if (year !== null && (!Number.isInteger(year) || year < 1950 || year > new Date().getFullYear() + 1)) throw new CrmInputError('Enter the year as four digits, or leave it empty.');
  return { make, model, chassisNumber, year };
}

/**
 * Registers a vehicle for a customer. With no plate, or for a private customer's vehicle, the
 * organisation's next workshop number is given in the same transaction.
 */
export async function registerVehicleCore(actorId: string, input: RegisterVehicleInput, colour: string | null) {
  const owner = await prisma.customer.findUnique({ where: { id: input.customerId }, select: { id: true, organisationId: true, isPrivate: true } });
  if (!owner) throw new CrmInputError('That customer could not be found.');
  const { make, model, chassisNumber, year } = checkVehicleFields(input);
  const plateRaw = (input.plateNumber ?? '').trim();
  const plateNumber = plateRaw ? normalizePlate(plateRaw) : null;

  if (plateNumber && (await prisma.customerVehicle.findUnique({ where: { plateNumber }, select: { id: true } }))) throw new CrmInputError(`A vehicle with plate number "${plateNumber}" is already registered.`);
  if (chassisNumber && (await prisma.customerVehicle.findUnique({ where: { chassisNumber }, select: { id: true } }))) throw new CrmInputError(`A vehicle with chassis/VIN "${chassisNumber}" is already registered.`);

  const vehicle = await prisma.$transaction(async (tx: Prisma.TransactionClient) => {
    const number = !plateNumber || owner.isPrivate ? await nextWorkshopNumber(tx, owner.organisationId) : null;
    return tx.customerVehicle.create({
      data: {
        customerId: owner.id,
        make,
        model,
        vehicleType: input.vehicleType === 'COMMERCIAL' ? 'COMMERCIAL' : 'PASSENGER',
        year,
        plateNumber,
        chassisNumber,
        engineNumber: input.engineNumber?.trim() || null,
        engineType: input.engineType?.trim() || null,
        colour,
        mileage: input.mileage ?? null,
        createdById: actorId,
        isPrivate: owner.isPrivate,
        ...(number ?? {}),
      },
    });
  });

  // "Vehicle registered": the first entry on the vehicle's trail. A private customer's vehicle is named by its number only.
  await writeAuditLog({
    userId: actorId,
    organisationId: owner.organisationId,
    action: 'vehicle.created',
    entityType: 'CustomerVehicle',
    entityId: vehicle.id,
    metadata: vehicle.isPrivate
      ? { workshopNumber: vehicle.workshopNumber, make: vehicle.make, model: vehicle.model, private: true }
      : { plateNumber: vehicle.plateNumber, workshopNumber: vehicle.workshopNumber, chassisNumber: vehicle.chassisNumber, make: vehicle.make, model: vehicle.model, year: vehicle.year, colour: vehicle.colour, customerId: vehicle.customerId },
  });
  return vehicle;
}
