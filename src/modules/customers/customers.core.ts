import "server-only";

import type { Db, Tx } from "@/lib/db";
import { AppError } from "@/lib/errors";
import type { RecipientAddress } from "@/lib/validation/address";

/**
 * Customer primitives shared by the customers and orders modules.
 * Phone numbers are already normalized to E.164 by the Zod schemas (lib/validation/phone).
 */

export interface DuplicateCustomerMatch {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  matchedOn: ("phone" | "email")[];
}

export class DuplicateCustomerError extends AppError {
  constructor(matches: DuplicateCustomerMatch[]) {
    super("DUPLICATE_CUSTOMER", 409, "A customer with the same phone number or email already exists.", {
      details: { matches },
    });
  }
}

/** Finds existing customers sharing the normalized phone number or email (case-insensitive). */
export async function findDuplicateCustomers(
  client: Db,
  input: { phone?: string | null; email?: string | null; excludeId?: string | null },
): Promise<DuplicateCustomerMatch[]> {
  const or: { phone?: string; email?: string }[] = [];
  if (input.phone) or.push({ phone: input.phone });
  if (input.email) or.push({ email: input.email.toLowerCase() });
  if (or.length === 0) return [];
  const rows = await client.customer.findMany({
    where: { OR: or, ...(input.excludeId ? { id: { not: input.excludeId } } : {}) },
    select: { id: true, name: true, phone: true, email: true },
    orderBy: { createdAt: "asc" },
    take: 10,
  });
  return rows.map((row) => ({
    ...row,
    matchedOn: [
      ...(input.phone && row.phone === input.phone ? (["phone"] as const) : []),
      ...(input.email && row.email === input.email.toLowerCase() ? (["email"] as const) : []),
    ],
  }));
}

export interface NewCustomerData {
  name: string;
  phone: string;
  email?: string | null;
  notes?: string | null;
}

/**
 * Creates a customer (optionally with a default address) after duplicate detection.
 * Throws DuplicateCustomerError unless `allowDuplicate` is true.
 */
export async function createCustomerRecord(
  tx: Tx,
  input: NewCustomerData & { allowDuplicate?: boolean; address?: (RecipientAddress & { label?: string }) | null },
): Promise<{ id: string; name: string; phone: string; email: string | null }> {
  if (!input.allowDuplicate) {
    const matches = await findDuplicateCustomers(tx, { phone: input.phone, email: input.email });
    if (matches.length > 0) throw new DuplicateCustomerError(matches);
  }
  const customer = await tx.customer.create({
    data: {
      name: input.name,
      phone: input.phone,
      email: input.email ? input.email.toLowerCase() : null,
      notes: input.notes ?? null,
    },
    select: { id: true, name: true, phone: true, email: true },
  });
  if (input.address) {
    await addCustomerAddressRecord(tx, customer.id, { ...input.address, isDefault: true });
  }
  return customer;
}

/** Adds an address; when `isDefault` (or it is the first address) it becomes the default. */
export async function addCustomerAddressRecord(
  tx: Tx,
  customerId: string,
  address: RecipientAddress & { label?: string | null; isDefault?: boolean },
): Promise<{ id: string }> {
  const existingCount = await tx.customerAddress.count({ where: { customerId } });
  const makeDefault = address.isDefault === true || existingCount === 0;
  if (makeDefault) {
    await tx.customerAddress.updateMany({
      where: { customerId, isDefault: true },
      data: { isDefault: false, defaultForCustomerId: null },
    });
  }
  return tx.customerAddress.create({
    data: {
      customerId,
      label: address.label ?? null,
      name: address.name,
      phone: address.phone,
      line1: address.line1,
      line2: address.line2 ?? null,
      landmark: address.landmark ?? null,
      city: address.city,
      state: address.state,
      pincode: address.pincode,
      country: address.country,
      isDefault: makeDefault,
      defaultForCustomerId: makeDefault ? customerId : null,
    },
    select: { id: true },
  });
}
