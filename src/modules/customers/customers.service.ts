import "server-only";

import { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { pageMeta, pageToSkipTake, type Paginated } from "@/lib/api/pagination";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, NotFoundError } from "@/lib/errors";
import { parseOrThrow } from "@/lib/validation/zod-errors";
import { recordAudit } from "@/modules/audit/audit.service";

import {
  addCustomerAddressRecord,
  createCustomerRecord,
  DuplicateCustomerError,
  type DuplicateCustomerMatch,
  findDuplicateCustomers,
} from "./customers.core";
import {
  type AddressField,
  addressToInput,
  diffCustomerPatch,
  escapeLikePattern,
  mergeAddressPatch,
  parseCustomerSearch,
} from "./customers.rules";
import {
  customerAddressSchema,
  type CreateCustomer,
  type CreateCustomerAddress,
  type CustomerDuplicatesQuery,
  type CustomerOrdersQuery,
  type CustomerSort,
  type ListCustomersQuery,
  type UpdateCustomer,
  type UpdateCustomerAddress,
} from "./customers.schemas";
import type {
  CustomerAddressDto,
  CustomerDetailDto,
  CustomerListItemDto,
  CustomerOrderSummaryDto,
  CustomerStatsDto,
  DeletedCustomerAddressDto,
} from "./customers.types";

/**
 * Customer management (docs/api.md "Customers"): CRUD with duplicate detection, search, order
 * statistics and the address book (exactly one default address per customer with addresses).
 * Customers are never deleted (DB trigger); orders keep their own customer/address snapshots.
 */

const RECENT_ORDERS_LIMIT = 5;

const ADDRESS_SELECT = {
  id: true,
  label: true,
  name: true,
  phone: true,
  line1: true,
  line2: true,
  landmark: true,
  city: true,
  state: true,
  pincode: true,
  country: true,
  isDefault: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CustomerAddressSelect;

type AddressRow = Prisma.CustomerAddressGetPayload<{ select: typeof ADDRESS_SELECT }>;

/** Default address first, then the most recently updated. */
const ADDRESS_ORDER: Prisma.CustomerAddressOrderByWithRelationInput[] = [
  { isDefault: "desc" },
  { updatedAt: "desc" },
  { id: "desc" },
];

const ORDER_SUMMARY_SELECT = {
  id: true,
  orderNumber: true,
  status: true,
  paymentStatus: true,
  paymentMode: true,
  shipmentStatus: true,
  grandTotal: true,
  amountPaid: true,
  amountRefunded: true,
  placedAt: true,
} satisfies Prisma.OrderSelect;

type OrderSummaryRow = Prisma.OrderGetPayload<{ select: typeof ORDER_SUMMARY_SELECT }>;

const ORDER_HISTORY_ORDER: Prisma.OrderOrderByWithRelationInput[] = [{ placedAt: "desc" }, { id: "desc" }];

interface CustomerPageRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  created_at: Date;
}

interface CustomerStatsRow {
  customer_id: string;
  order_count: number;
  delivered_count: number;
  total_spent: bigint | number;
  last_order_at: Date | null;
}

interface LockedCustomerRow {
  id: string;
  name: string;
  phone: string;
  email: string | null;
  notes: string | null;
}

// ───────────── Mapping ─────────────

function emptyStats(): CustomerStatsDto {
  return { orderCount: 0, deliveredCount: 0, totalSpent: 0, lastOrderAt: null };
}

function toAddressDto(row: AddressRow): CustomerAddressDto {
  return {
    id: row.id,
    label: row.label,
    name: row.name,
    phone: row.phone,
    line1: row.line1,
    line2: row.line2,
    landmark: row.landmark,
    city: row.city,
    state: row.state,
    pincode: row.pincode,
    country: row.country,
    isDefault: row.isDefault,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toOrderSummaryDto(row: OrderSummaryRow): CustomerOrderSummaryDto {
  return {
    id: row.id,
    orderNumber: row.orderNumber,
    status: row.status,
    paymentStatus: row.paymentStatus,
    paymentMode: row.paymentMode,
    shipmentStatus: row.shipmentStatus,
    grandTotal: row.grandTotal,
    amountPaid: row.amountPaid,
    amountRefunded: row.amountRefunded,
    placedAt: row.placedAt.toISOString(),
  };
}

// ───────────── Shared queries ─────────────

/** Order statistics for the given customers with ONE grouped query (customers without orders are absent). */
async function loadCustomerStats(client: Db, customerIds: readonly string[]): Promise<Map<string, CustomerStatsDto>> {
  const ids = [...new Set(customerIds)];
  const stats = new Map<string, CustomerStatsDto>();
  if (ids.length === 0) return stats;
  const rows = await client.$queryRaw<CustomerStatsRow[]>`
    SELECT o.customer_id,
           count(*)::int AS order_count,
           (count(*) FILTER (WHERE o.status = 'DELIVERED'))::int AS delivered_count,
           COALESCE(sum(o.amount_paid - o.amount_refunded), 0)::bigint AS total_spent,
           max(o.placed_at) AS last_order_at
    FROM orders o
    WHERE o.customer_id IN (${Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`))})
    GROUP BY o.customer_id`;
  for (const row of rows) {
    stats.set(row.customer_id, {
      orderCount: Number(row.order_count),
      deliveredCount: Number(row.delivered_count),
      totalSpent: Number(row.total_spent),
      lastOrderAt: row.last_order_at ? row.last_order_at.toISOString() : null,
    });
  }
  return stats;
}

/** Full customer view: profile, addresses (default first), stats and the most recent orders. */
async function loadCustomerDetail(client: Db, id: string): Promise<CustomerDetailDto> {
  const customer = await client.customer.findUnique({
    where: { id },
    select: {
      id: true,
      name: true,
      phone: true,
      email: true,
      notes: true,
      createdAt: true,
      updatedAt: true,
      accountDeletedAt: true,
      addresses: { select: ADDRESS_SELECT, orderBy: ADDRESS_ORDER },
      orders: { select: ORDER_SUMMARY_SELECT, orderBy: ORDER_HISTORY_ORDER, take: RECENT_ORDERS_LIMIT },
    },
  });
  if (!customer) throw new NotFoundError("Customer");
  const stats = await loadCustomerStats(client, [id]);
  return {
    id: customer.id,
    name: customer.name,
    phone: customer.phone,
    email: customer.email,
    notes: customer.notes,
    createdAt: customer.createdAt.toISOString(),
    updatedAt: customer.updatedAt.toISOString(),
    accountDeletedAt: customer.accountDeletedAt?.toISOString() ?? null,
    addresses: customer.addresses.map(toAddressDto),
    stats: stats.get(id) ?? emptyStats(),
    recentOrders: customer.orders.map(toOrderSummaryDto),
  };
}

/**
 * Locks the customer row for the rest of the transaction. FOR NO KEY UPDATE serializes changes to the
 * customer and its address book without blocking concurrent order inserts (their FK check only takes
 * FOR KEY SHARE).
 */
async function lockCustomer(tx: Tx, id: string): Promise<LockedCustomerRow> {
  const rows = await tx.$queryRaw<LockedCustomerRow[]>`
    SELECT id, name, phone, email, notes FROM customers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError("Customer");
  return row;
}

/**
 * The same lock for address changes, reading the id alone (the shop app's database user may not read the
 * admin's notes). 404 when there is no such customer.
 */
async function lockCustomerRow(tx: Tx, id: string): Promise<void> {
  const rows = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM customers WHERE id = ${id}::uuid FOR NO KEY UPDATE`;
  if (!rows[0]) throw new NotFoundError("Customer");
}

/** A customer's saved addresses, the default first, then the most recently changed. */
export async function listCustomerAddresses(customerId: string): Promise<CustomerAddressDto[]> {
  const rows = await db.customerAddress.findMany({
    where: { customerId },
    orderBy: [{ isDefault: "desc" }, { updatedAt: "desc" }, { id: "desc" }],
    select: ADDRESS_SELECT,
  });
  return rows.map(toAddressDto);
}

/**
 * Serializes concurrent creations/updates that use the same phone number or email (transaction-scoped
 * advisory locks, always taken in the same order), so two requests cannot both pass duplicate
 * detection. Call inside the transaction before `findDuplicateCustomers`; released at commit/rollback.
 */
export async function lockCustomerContacts(
  tx: Tx,
  contacts: { phone?: string | null; email?: string | null },
): Promise<void> {
  const keys: string[] = [];
  if (contacts.phone) keys.push(`customers.contact:phone:${contacts.phone}`);
  if (contacts.email) keys.push(`customers.contact:email:${contacts.email.toLowerCase()}`);
  keys.sort();
  for (const key of keys) {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`;
  }
}

// ───────────── Listing & search ─────────────

/** WHERE condition (alias `c` = customers) for a free-text search on name, email and phone digits. */
function customerSearchCondition(search: string | undefined): Prisma.Sql {
  const terms = parseCustomerSearch(search);
  if (!terms) return Prisma.sql`TRUE`;
  const pattern = `%${escapeLikePattern(terms.text)}%`;
  const conditions: Prisma.Sql[] = [Prisma.sql`c.name ILIKE ${pattern}`, Prisma.sql`c.email ILIKE ${pattern}`];
  if (terms.phoneDigits) conditions.push(Prisma.sql`c.phone LIKE ${`%${terms.phoneDigits}%`}`);
  if (terms.phoneExact) conditions.push(Prisma.sql`c.phone = ${terms.phoneExact}`);
  return Prisma.sql`(${Prisma.join(conditions, " OR ")})`;
}

/** One page of customers in the requested order (deterministic tie-breakers keep pages stable). */
function customerPageQuery(where: Prisma.Sql, sort: CustomerSort, take: number, skip: number): Prisma.Sql {
  if (sort === "last_order_desc") {
    return Prisma.sql`
      SELECT c.id, c.name, c.phone, c.email, c.created_at
      FROM customers c
      LEFT JOIN (
        SELECT o.customer_id, max(o.placed_at) AS last_order_at
        FROM orders o
        GROUP BY o.customer_id
      ) lo ON lo.customer_id = c.id
      WHERE ${where}
      ORDER BY lo.last_order_at DESC NULLS LAST, c.created_at DESC, c.id DESC
      LIMIT ${take} OFFSET ${skip}`;
  }
  const orderBy =
    sort === "name_asc"
      ? Prisma.sql`lower(c.name) ASC, c.name ASC, c.id ASC`
      : Prisma.sql`c.created_at DESC, c.id DESC`;
  return Prisma.sql`
    SELECT c.id, c.name, c.phone, c.email, c.created_at
    FROM customers c
    WHERE ${where}
    ORDER BY ${orderBy}
    LIMIT ${take} OFFSET ${skip}`;
}

/**
 * GET /customers: search (name/email ILIKE, phone digits), sort and paginate. Each row carries the
 * customer's order stats, computed with one grouped query for the page.
 */
export async function listCustomers(query: ListCustomersQuery): Promise<Paginated<CustomerListItemDto>> {
  const where = customerSearchCondition(query.search);
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const [countRows, rows] = await Promise.all([
    db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM customers c WHERE ${where}`,
    db.$queryRaw<CustomerPageRow[]>(customerPageQuery(where, query.sort, take, skip)),
  ]);
  const stats = await loadCustomerStats(
    db,
    rows.map((row) => row.id),
  );
  const data = rows.map((row): CustomerListItemDto => ({
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    createdAt: row.created_at.toISOString(),
    ...(stats.get(row.id) ?? emptyStats()),
  }));
  return { data, meta: pageMeta(query.page, query.pageSize, Number(countRows[0]?.total ?? 0)) };
}

/** GET /customers/duplicates: customers sharing the (normalized) phone number or email. */
export async function findDuplicates(query: CustomerDuplicatesQuery): Promise<DuplicateCustomerMatch[]> {
  if (!query.phone && !query.email) return [];
  return findDuplicateCustomers(db, { phone: query.phone, email: query.email, excludeId: query.excludeId });
}

/** GET /customers/{id}: customer, addresses (default first), stats and the 5 most recent orders. */
export async function getCustomer(id: string): Promise<CustomerDetailDto> {
  return loadCustomerDetail(db, id);
}

/** GET /customers/{id}/orders: the customer's orders, newest first. */
export async function listCustomerOrders(
  customerId: string,
  query: CustomerOrdersQuery,
): Promise<Paginated<CustomerOrderSummaryDto>> {
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const [customer, total, rows] = await Promise.all([
    db.customer.findUnique({ where: { id: customerId }, select: { id: true } }),
    db.order.count({ where: { customerId } }),
    db.order.findMany({
      where: { customerId },
      select: ORDER_SUMMARY_SELECT,
      orderBy: ORDER_HISTORY_ORDER,
      skip,
      take,
    }),
  ]);
  if (!customer) throw new NotFoundError("Customer");
  return { data: rows.map(toOrderSummaryDto), meta: pageMeta(query.page, query.pageSize, total) };
}

// ───────────── Create & update ─────────────

/**
 * POST /customers: creates a customer (optionally with its first address, which becomes the default).
 * Throws DuplicateCustomerError (409 DUPLICATE_CUSTOMER, `details.matches`) when another customer has
 * the same phone number or email, unless `allowDuplicate` is set.
 */
export async function createCustomer(input: CreateCustomer, ctx: ServiceContext): Promise<CustomerDetailDto> {
  return withTransaction(async (tx) => {
    const allowDuplicate = input.allowDuplicate === true;
    let confirmedDuplicates: DuplicateCustomerMatch[] = [];
    if (allowDuplicate) {
      confirmedDuplicates = await findDuplicateCustomers(tx, { phone: input.phone, email: input.email });
    } else {
      await lockCustomerContacts(tx, { phone: input.phone, email: input.email });
    }

    const customer = await createCustomerRecord(tx, {
      name: input.name,
      phone: input.phone,
      email: input.email ?? null,
      notes: input.notes ?? null,
      allowDuplicate,
      address: input.address ?? null,
    });

    const duplicateNote = confirmedDuplicates.length > 0 ? " (possible duplicate confirmed)" : "";
    await recordAudit(tx, ctx, {
      action: "customer.created",
      entityType: "customer",
      entityId: customer.id,
      summary: `${input.address ? "Customer created with an address" : "Customer created"}${duplicateNote}`,
      changes:
        confirmedDuplicates.length > 0 ? { possibleDuplicateIds: confirmedDuplicates.map((match) => match.id) } : null,
    });
    return loadCustomerDetail(tx, customer.id);
  });
}

/**
 * PATCH /customers/{id}: updates name, phone, email (null clears) and notes. A new phone number or email
 * that belongs to another customer is rejected with DUPLICATE_CUSTOMER unless `allowDuplicate` is set.
 * Existing orders keep their snapshots.
 */
export async function updateCustomer(
  id: string,
  input: UpdateCustomer,
  ctx: ServiceContext,
): Promise<CustomerDetailDto> {
  return withTransaction(async (tx) => {
    const current = await lockCustomer(tx, id);
    const { changed, data } = diffCustomerPatch(current, input);
    if (changed.length === 0) return loadCustomerDetail(tx, id);

    const contacts = {
      phone: changed.includes("phone") ? data.phone : undefined,
      email: changed.includes("email") ? data.email : undefined,
    };
    let confirmedDuplicates: DuplicateCustomerMatch[] = [];
    if (contacts.phone || contacts.email) {
      if (!input.allowDuplicate) await lockCustomerContacts(tx, contacts);
      const matches = await findDuplicateCustomers(tx, { ...contacts, excludeId: id });
      if (matches.length > 0 && !input.allowDuplicate) throw new DuplicateCustomerError(matches);
      confirmedDuplicates = matches;
    }

    await tx.customer.update({ where: { id }, data, select: { id: true } });
    const duplicateNote = confirmedDuplicates.length > 0 ? " (possible duplicate confirmed)" : "";
    await recordAudit(tx, ctx, {
      action: "customer.updated",
      entityType: "customer",
      entityId: id,
      summary: `Customer details updated (${changed.join(", ")})${duplicateNote}`,
      changes: {
        fields: changed,
        ...(confirmedDuplicates.length > 0 && { possibleDuplicateIds: confirmedDuplicates.map((match) => match.id) }),
      },
    });
    return loadCustomerDetail(tx, id);
  });
}

// ───────────── Address book ─────────────

/** POST /customers/{id}/addresses: the first address (or `isDefault: true`) becomes the default. */
export async function addCustomerAddress(
  customerId: string,
  input: CreateCustomerAddress,
  ctx: ServiceContext,
  options: { maxAddresses?: number } = {},
): Promise<CustomerAddressDto> {
  return withTransaction(async (tx) => {
    await lockCustomerRow(tx, customerId);
    // Counted under the customer's lock: two requests at once cannot both slip past the limit.
    if (options.maxAddresses !== undefined) {
      const saved = await tx.customerAddress.count({ where: { customerId } });
      if (saved >= options.maxAddresses) {
        throw new BusinessRuleError(
          `You can save up to ${options.maxAddresses} addresses. Please remove one you no longer use first.`,
          { details: { reason: "TOO_MANY_ADDRESSES" } },
        );
      }
    }
    const { id } = await addCustomerAddressRecord(tx, customerId, {
      ...input,
      label: input.label ?? null,
      isDefault: input.isDefault === true,
    });
    const row = await tx.customerAddress.findUniqueOrThrow({ where: { id }, select: ADDRESS_SELECT });
    await recordAudit(tx, ctx, {
      action: "customer.updated",
      entityType: "customer",
      entityId: customerId,
      summary: row.isDefault ? "Default address added" : "Address added",
      changes: { addressId: id, isDefault: row.isDefault },
    });
    return toAddressDto(row);
  });
}

/**
 * PATCH /customers/{id}/addresses/{addressId}: partial update (the merged address is re-validated).
 * `isDefault: true` moves the default marker to this address (the previous default is cleared first);
 * the current default cannot be unset directly — another address must be made the default instead.
 */
export async function updateCustomerAddress(
  customerId: string,
  addressId: string,
  input: UpdateCustomerAddress,
  ctx: ServiceContext,
): Promise<CustomerAddressDto> {
  return withTransaction(async (tx) => {
    await lockCustomerRow(tx, customerId);
    const current = await tx.customerAddress.findFirst({
      where: { id: addressId, customerId },
      select: ADDRESS_SELECT,
    });
    if (!current) throw new NotFoundError("Address");

    const { isDefault, ...patch } = input;
    const { merged, changed } = mergeAddressPatch(current, patch);
    const data: Prisma.CustomerAddressUpdateInput = {};
    if (changed.length > 0) {
      const valid = parseOrThrow(customerAddressSchema, addressToInput(merged), "The address is not valid.");
      const values: Record<AddressField, string | null> = {
        label: valid.label ?? null,
        name: valid.name,
        phone: valid.phone,
        line1: valid.line1,
        line2: valid.line2 ?? null,
        landmark: valid.landmark ?? null,
        city: valid.city,
        state: valid.state,
        pincode: valid.pincode,
        country: valid.country,
      };
      for (const field of changed) Object.assign(data, { [field]: values[field] });
    }

    const makeDefault = isDefault === true && !current.isDefault;
    if (isDefault === false && current.isDefault) {
      throw new BusinessRuleError("This is the default address. Make another address the default instead.");
    }
    if (changed.length === 0 && !makeDefault) return toAddressDto(current);

    if (makeDefault) {
      await tx.customerAddress.updateMany({
        where: { customerId, isDefault: true },
        data: { isDefault: false, defaultForCustomerId: null },
      });
      data.isDefault = true;
      data.defaultForCustomerId = customerId;
    }
    const row = await tx.customerAddress.update({ where: { id: addressId }, data, select: ADDRESS_SELECT });

    const fields: string[] = [...changed, ...(makeDefault ? ["isDefault"] : [])];
    await recordAudit(tx, ctx, {
      action: "customer.updated",
      entityType: "customer",
      entityId: customerId,
      summary:
        changed.length === 0
          ? "Default address changed"
          : `Address updated (${changed.join(", ")})${makeDefault ? " and made the default" : ""}`,
      changes: { addressId, fields },
    });
    return toAddressDto(row);
  });
}

/**
 * DELETE /customers/{id}/addresses/{addressId}. When the default address is deleted, the most recently
 * updated remaining address becomes the default. Orders keep their own address snapshots.
 */
export async function deleteCustomerAddress(
  customerId: string,
  addressId: string,
  ctx: ServiceContext,
): Promise<DeletedCustomerAddressDto> {
  return withTransaction(async (tx) => {
    await lockCustomerRow(tx, customerId);
    const current = await tx.customerAddress.findFirst({
      where: { id: addressId, customerId },
      select: { id: true, isDefault: true },
    });
    if (!current) throw new NotFoundError("Address");
    await tx.customerAddress.delete({ where: { id: addressId } });

    let defaultAddressId: string | null = null;
    let promotedAddressId: string | null = null;
    const existingDefault = await tx.customerAddress.findFirst({
      where: { customerId, isDefault: true },
      select: { id: true },
    });
    if (existingDefault) {
      defaultAddressId = existingDefault.id;
    } else {
      const next = await tx.customerAddress.findFirst({
        where: { customerId },
        orderBy: [{ updatedAt: "desc" }, { createdAt: "desc" }, { id: "desc" }],
        select: { id: true },
      });
      if (next) {
        await tx.customerAddress.update({
          where: { id: next.id },
          data: { isDefault: true, defaultForCustomerId: customerId },
        });
        defaultAddressId = next.id;
        promotedAddressId = next.id;
      }
    }

    await recordAudit(tx, ctx, {
      action: "customer.updated",
      entityType: "customer",
      entityId: customerId,
      summary: current.isDefault
        ? promotedAddressId
          ? "Default address deleted; another address is now the default"
          : "Default address deleted"
        : "Address deleted",
      changes: { addressId, ...(promotedAddressId ? { promotedAddressId } : {}) },
    });
    return { deletedId: addressId, defaultAddressId };
  });
}
