import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { BusinessRuleError, NotFoundError, ValidationError } from "@/lib/errors";
import { DuplicateCustomerError } from "@/modules/customers/customers.core";
import {
  createCustomerAddressSchema,
  createCustomerSchema,
  type CreateCustomerInput,
  customerDuplicatesQuerySchema,
  listCustomersQuerySchema,
  type ListCustomersQueryInput,
  updateCustomerAddressSchema,
  type UpdateCustomerAddressInput,
  updateCustomerSchema,
  type UpdateCustomerInput,
} from "@/modules/customers/customers.schemas";
import {
  addCustomerAddress,
  createCustomer,
  deleteCustomerAddress,
  findDuplicates,
  getCustomer,
  listCustomerOrders,
  listCustomers,
  updateCustomer,
  updateCustomerAddress,
} from "@/modules/customers/customers.service";

import { adminContext } from "../helpers/context";
import {
  addressInput,
  cancelPendingOrder,
  makeCustomerAt,
  markOrderReturned,
  recordTestPayment,
} from "../helpers/customers-fixtures";
import { makeOrder, makeProduct } from "../helpers/factories";

let ctx: ServiceContext;

beforeEach(async () => {
  ctx = await adminContext();
});

// Inputs go through the same Zod schemas the API handlers use.
const create = (input: CreateCustomerInput) => createCustomer(createCustomerSchema.parse(input), ctx);
const update = (id: string, input: UpdateCustomerInput) => updateCustomer(id, updateCustomerSchema.parse(input), ctx);
const list = (input: ListCustomersQueryInput = {}) => listCustomers(listCustomersQuerySchema.parse(input));
const addAddress = (customerId: string, overrides: Record<string, unknown> = {}) =>
  addCustomerAddress(customerId, createCustomerAddressSchema.parse(addressInput(overrides)), ctx);
const patchAddress = (customerId: string, addressId: string, input: UpdateCustomerAddressInput) =>
  updateCustomerAddress(customerId, addressId, updateCustomerAddressSchema.parse(input), ctx);

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => {
      throw new Error("Expected the operation to fail");
    },
    (error: unknown) => error,
  );
}

async function expectDuplicate(promise: Promise<unknown>): Promise<DuplicateCustomerError> {
  const error = await rejection(promise);
  expect(error).toBeInstanceOf(DuplicateCustomerError);
  const duplicate = error as DuplicateCustomerError;
  expect(duplicate.status).toBe(409);
  expect(duplicate.code).toBe("DUPLICATE_CUSTOMER");
  return duplicate;
}

/** Exactly one default (marker = customer id) whenever the customer has addresses. */
async function expectSingleDefault(customerId: string, expectedDefaultId?: string) {
  const rows = await db.customerAddress.findMany({
    where: { customerId },
    select: { id: true, isDefault: true, defaultForCustomerId: true },
  });
  const defaults = rows.filter((row) => row.isDefault);
  expect(defaults).toHaveLength(rows.length === 0 ? 0 : 1);
  for (const row of rows) expect(row.defaultForCustomerId).toBe(row.isDefault ? customerId : null);
  if (expectedDefaultId) expect(defaults[0]?.id).toBe(expectedDefaultId);
}

const idsOf = (rows: { id: string }[]) => rows.map((row) => row.id);

/** Opens pool connections up front so concurrent transactions really overlap (no connect delay). */
async function warmPool(connections: number) {
  await Promise.all(Array.from({ length: connections }, () => db.$queryRaw`SELECT 1::int AS ok FROM pg_sleep(0.05)`));
}

describe("createCustomer", () => {
  it("normalizes phone and email and returns the full customer", async () => {
    const customer = await create({
      name: " Priya Sharma ",
      phone: "098765 43210",
      email: " Priya@Example.COM ",
      notes: "Prefers Kanjivaram silk",
    });
    expect(customer).toMatchObject({
      name: "Priya Sharma",
      phone: "+919876543210",
      email: "priya@example.com",
      notes: "Prefers Kanjivaram silk",
      accountDeletedAt: null,
      addresses: [],
      recentOrders: [],
      stats: { orderCount: 0, deliveredCount: 0, totalSpent: 0, lastOrderAt: null },
    });
    expect(new Date(customer.createdAt).toISOString()).toBe(customer.createdAt);
    const row = await db.customer.findUniqueOrThrow({ where: { id: customer.id } });
    expect(row).toMatchObject({ phone: "+919876543210", email: "priya@example.com" });
  });

  it("stores the same Indian number identically whatever the input format", async () => {
    const formats = ["9876543210", "+91 98765 43210", "0091-98765-43210", "(+91) 98765.43210", "919876543210"];
    for (const [index, phone] of formats.entries()) {
      await create({ name: `Customer ${index}`, phone, allowDuplicate: true });
    }
    const rows = await db.customer.findMany({ select: { phone: true } });
    expect(rows).toHaveLength(formats.length);
    expect(new Set(rows.map((row) => row.phone))).toEqual(new Set(["+919876543210"]));
  });

  it("creates the optional first address as the default", async () => {
    const customer = await create({
      name: "Priya",
      phone: "9876543210",
      address: addressInput({ phone: "+91 91234 56789" }),
    });
    expect(customer.addresses).toHaveLength(1);
    expect(customer.addresses[0]).toMatchObject({
      label: "Home",
      name: "Priya Sharma",
      phone: "+919123456789",
      line1: "12 MG Road",
      line2: "Flat 4B",
      landmark: null,
      city: "Bengaluru",
      state: "Karnataka",
      pincode: "560001",
      country: "India",
      isDefault: true,
    });
    await expectSingleDefault(customer.id, customer.addresses[0]!.id);
  });

  it("rejects a duplicate phone number in any format with the matching customers", async () => {
    const first = await create({ name: "Priya", phone: "98765 43210", email: "priya@example.com" });
    const error = await expectDuplicate(create({ name: "Priya S", phone: "+91-98765-43210" }));
    expect(error.details).toEqual({
      matches: [
        { id: first.id, name: "Priya", phone: "+919876543210", email: "priya@example.com", matchedOn: ["phone"] },
      ],
    });
    expect(await db.customer.count()).toBe(1);
  });

  it("rejects a duplicate email case-insensitively", async () => {
    const first = await create({ name: "Priya", phone: "9876543210", email: "priya@example.com" });
    const error = await expectDuplicate(create({ name: "Someone", phone: "9123456789", email: "PRIYA@Example.com" }));
    expect(error.details).toEqual({ matches: [expect.objectContaining({ id: first.id, matchedOn: ["email"] })] });
  });

  it("reports every matching customer and what matched", async () => {
    const byPhone = await create({ name: "Phone Twin", phone: "9876543210" });
    const byEmail = await create({ name: "Email Twin", phone: "9123456789", email: "shared@example.com" });
    const both = await create({ name: "Both", phone: "9876543210", email: "shared@example.com", allowDuplicate: true });
    const error = await expectDuplicate(create({ name: "New", phone: "9876543210", email: "shared@example.com" }));
    const matches = (error.details as { matches: { id: string; matchedOn: string[] }[] }).matches;
    expect(matches.map((match) => [match.id, match.matchedOn])).toEqual([
      [byPhone.id, ["phone"]],
      [byEmail.id, ["email"]],
      [both.id, ["phone", "email"]],
    ]);
  });

  it("creates a confirmed duplicate with allowDuplicate and records that in the audit log", async () => {
    const first = await create({ name: "Priya", phone: "9876543210" });
    const second = await create({ name: "Priya (sister)", phone: "98765 43210", allowDuplicate: true });
    expect(second.id).not.toBe(first.id);
    expect(second.phone).toBe("+919876543210");
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: second.id } });
    expect(audit).toMatchObject({
      action: "customer.created",
      entityType: "customer",
      adminId: ctx.adminId,
      summary: "Customer created (possible duplicate confirmed)",
      changes: { possibleDuplicateIds: [first.id] },
    });
  });

  it("never lets concurrent requests create the same customer twice", async () => {
    const input = createCustomerSchema.parse({ name: "Priya", phone: "9876543210" });
    await warmPool(4);
    const results = await Promise.allSettled([1, 2, 3, 4].map(() => createCustomer(input, ctx)));
    const fulfilled = results.filter((result) => result.status === "fulfilled");
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(3);
    for (const failure of rejected) expect(failure.reason).toBeInstanceOf(DuplicateCustomerError);
    expect(await db.customer.count({ where: { phone: "+919876543210" } })).toBe(1);
  });

  it("serializes concurrent creations sharing an email", async () => {
    await warmPool(2);
    const results = await Promise.allSettled([
      createCustomer(createCustomerSchema.parse({ name: "A", phone: "9876543210", email: "family@example.com" }), ctx),
      createCustomer(createCustomerSchema.parse({ name: "B", phone: "9123456789", email: "FAMILY@example.com" }), ctx),
    ]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await db.customer.count({ where: { email: "family@example.com" } })).toBe(1);
  });
});

describe("findDuplicates", () => {
  it("finds potential duplicates by phone and email, excluding a given customer", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210", email: "priya@example.com" });
    const rahul = await create({ name: "Rahul", phone: "9123456789", email: "rahul@example.com" });
    const query = (input: Record<string, string>) => findDuplicates(customerDuplicatesQuerySchema.parse(input));

    expect(idsOf(await query({ phone: "098765 43210" }))).toEqual([priya.id]);
    expect(idsOf(await query({ email: "RAHUL@example.com" }))).toEqual([rahul.id]);
    expect(idsOf(await query({ phone: "9876543210", email: "rahul@example.com" }))).toEqual([priya.id, rahul.id]);
    expect(await query({ phone: "9876543210", excludeId: priya.id })).toEqual([]);
    expect(await query({ phone: "7000012345" })).toEqual([]);
    expect(await query({})).toEqual([]);
  });
});

describe("updateCustomer", () => {
  it("rejects a phone number that belongs to another customer", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210" });
    const rahul = await create({ name: "Rahul", phone: "9123456789" });
    const error = await expectDuplicate(update(priya.id, { phone: "+91 91234 56789" }));
    expect(error.details).toEqual({ matches: [expect.objectContaining({ id: rahul.id, matchedOn: ["phone"] })] });
    expect((await db.customer.findUniqueOrThrow({ where: { id: priya.id } })).phone).toBe("+919876543210");
  });

  it("rejects an email that belongs to another customer", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210" });
    const rahul = await create({ name: "Rahul", phone: "9123456789", email: "rahul@example.com" });
    const error = await expectDuplicate(update(priya.id, { email: "Rahul@Example.com" }));
    expect(error.details).toEqual({ matches: [expect.objectContaining({ id: rahul.id, matchedOn: ["email"] })] });
  });

  it("excludes the customer itself and treats re-formatted values as unchanged", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210", email: "priya@example.com" });
    const same = await update(priya.id, { phone: "+91 98765 43210", email: "PRIYA@example.com", name: "Priya" });
    expect(same.updatedAt).toBe(priya.updatedAt);
    expect(await db.auditLog.count({ where: { action: "customer.updated" } })).toBe(0);

    // Changing only the phone checks only the new phone (the unchanged email is not a conflict).
    await create({ name: "Other", phone: "7000012345", email: "other@example.com" });
    const updated = await update(priya.id, { phone: "91234 56789", email: "priya@example.com" });
    expect(updated).toMatchObject({ phone: "+919123456789", email: "priya@example.com" });
  });

  it("saves a confirmed duplicate with allowDuplicate", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210" });
    const rahul = await create({ name: "Rahul", phone: "9123456789" });
    const updated = await update(priya.id, { phone: "9123456789", allowDuplicate: true });
    expect(updated.phone).toBe("+919123456789");
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: priya.id, action: "customer.updated" } });
    expect(audit.changes).toEqual({ fields: ["phone"], possibleDuplicateIds: [rahul.id] });
    expect(audit.summary).toBe("Customer details updated (phone) (possible duplicate confirmed)");
  });

  it("updates name and notes, clears email and notes, and audits field names only", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210", email: "priya@example.com", notes: "VIP" });
    const renamed = await update(priya.id, { name: "Priya Sharma", notes: "Prefers silk" });
    expect(renamed).toMatchObject({ name: "Priya Sharma", notes: "Prefers silk", email: "priya@example.com" });
    const cleared = await update(priya.id, { email: null, notes: "" });
    expect(cleared).toMatchObject({ email: null, notes: null });

    const audits = await db.auditLog.findMany({
      where: { entityId: priya.id, action: "customer.updated" },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((audit) => [audit.summary, audit.changes])).toEqual([
      ["Customer details updated (name, notes)", { fields: ["name", "notes"] }],
      ["Customer details updated (email, notes)", { fields: ["email", "notes"] }],
    ]);
  });

  it("keeps existing order snapshots unchanged", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    const priya = await create({ name: "Priya", phone: "9876543210", email: "priya@example.com" });
    const order = await makeOrder({ customerId: priya.id, lines: [{ variantId: variant.id, quantity: 1 }] });
    await update(priya.id, { name: "Priya Sharma", phone: "9123456789", email: null });
    expect(await db.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      customerName: "Priya",
      customerPhone: "+919876543210",
      customerEmail: "priya@example.com",
    });
  });

  it("throws NotFoundError for an unknown customer", async () => {
    await expect(update("0195d3c4-5b6a-7c8d-9e0f-112233445566", { name: "Ghost" })).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });

  it("serializes a concurrent create and update that use the same phone number", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210" });
    await warmPool(2);
    const results = await Promise.allSettled([
      createCustomer(createCustomerSchema.parse({ name: "Rahul", phone: "9123456789" }), ctx),
      updateCustomer(priya.id, updateCustomerSchema.parse({ phone: "91234-56789" }), ctx),
    ]);
    const rejected = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.reason).toBeInstanceOf(DuplicateCustomerError);
    expect(await db.customer.count({ where: { phone: "+919123456789" } })).toBe(1);
  });
});

describe("listCustomers", () => {
  async function seedSearchCustomers() {
    const priya = await create({ name: "Priya Sharma", phone: "98765 43210", email: "priya.sharma@example.com" });
    const rahul = await create({ name: "Rahul Verma", phone: "91234 56789", email: "rahul@example.org" });
    const meera = await create({ name: "Meera_Iyer", phone: "70000 12345" });
    const shop = await create({ name: "Shop 100% Silk", phone: "+44 20 7946 0958", email: "orders@silkshop.co.uk" });
    return { priya, rahul, meera, shop };
  }

  const searchIds = async (search: string) => idsOf((await list({ search, pageSize: 100 })).data).sort();

  it("finds customers by phone fragments typed in any format", async () => {
    const { priya, rahul, meera, shop } = await seedSearchCustomers();
    for (const search of [
      "43210",
      "98765",
      "98765 43210",
      "98765-43210",
      "+91 98765",
      "098765 43210",
      "+919876543210",
      "919876543210",
      "0091 98765 43210",
    ]) {
      expect(await searchIds(search), search).toEqual([priya.id]);
    }
    expect(await searchIds("1234")).toEqual([rahul.id, meera.id].sort());
    expect(await searchIds("+44 20 7946")).toEqual([shop.id]);
    expect(await searchIds("55555")).toEqual([]);
  });

  it("finds customers by name and email, case-insensitively", async () => {
    const { priya, rahul, shop } = await seedSearchCustomers();
    expect(await searchIds("priya")).toEqual([priya.id]);
    expect(await searchIds("SHARMA")).toEqual([priya.id]);
    expect(await searchIds("ul ver")).toEqual([rahul.id]);
    expect(await searchIds("Example.")).toEqual([priya.id, rahul.id].sort());
    expect(await searchIds("silkshop.co")).toEqual([shop.id]);
    expect(await searchIds("nobody")).toEqual([]);
  });

  it("matches LIKE wildcards literally", async () => {
    const { meera, shop } = await seedSearchCustomers();
    expect(await searchIds("%")).toEqual([shop.id]);
    expect(await searchIds("100%")).toEqual([shop.id]);
    expect(await searchIds("_")).toEqual([meera.id]);
    expect(await searchIds("a_I")).toEqual([meera.id]);
  });

  it("paginates with stable metadata", async () => {
    await seedSearchCustomers();
    const first = await list({ pageSize: 3 });
    const second = await list({ pageSize: 3, page: 2 });
    const beyond = await list({ pageSize: 3, page: 5 });
    expect(first.meta).toEqual({ page: 1, pageSize: 3, total: 4, totalPages: 2 });
    expect(first.data).toHaveLength(3);
    expect(second.data).toHaveLength(1);
    expect(new Set([...idsOf(first.data), ...idsOf(second.data)]).size).toBe(4);
    expect(beyond).toEqual({ data: [], meta: { page: 5, pageSize: 3, total: 4, totalPages: 2 } });
    const filtered = await list({ search: "example", pageSize: 1 });
    expect(filtered.meta).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
  });

  it("computes order statistics per customer from orders and payments", async () => {
    const { variant } = await makeProduct({ stock: 20, sellingPrice: 100_000, mrp: 120_000 });
    const priya = await create({ name: "Priya", phone: "9876543210" });
    const rahul = await create({ name: "Rahul", phone: "9123456789" });
    const idle = await create({ name: "Idle", phone: "7000012345" });
    const line = [{ variantId: variant.id, quantity: 1 }];

    const delivered = await makeOrder({
      customerId: priya.id,
      lines: [{ variantId: variant.id, quantity: 2 }],
      status: "DELIVERED",
      placedAt: new Date("2026-01-10T10:00:00Z"),
    });
    await recordTestPayment(delivered.id, delivered.grandTotal, { refund: 10_000 });
    const pending = await makeOrder({ customerId: priya.id, lines: line, placedAt: new Date("2026-03-05T08:30:00Z") });
    await recordTestPayment(pending.id, 50_000);
    const cancelled = await makeOrder({
      customerId: priya.id,
      lines: line,
      placedAt: new Date("2026-02-01T00:00:00Z"),
    });
    await cancelPendingOrder(cancelled.id);
    const returned = await makeOrder({
      customerId: priya.id,
      lines: line,
      status: "DELIVERED",
      placedAt: new Date("2025-12-01T00:00:00Z"),
    });
    await recordTestPayment(returned.id, returned.grandTotal, { refund: returned.grandTotal });
    await markOrderReturned(returned.id);
    const shipped = await makeOrder({
      customerId: rahul.id,
      lines: line,
      status: "SHIPPED",
      placedAt: new Date("2026-04-01T00:00:00Z"),
    });
    await recordTestPayment(shipped.id, 20_000);

    expect(delivered.grandTotal).toBe(200_000);
    const priyaStats = {
      orderCount: 4,
      deliveredCount: 1,
      totalSpent: 200_000 - 10_000 + 50_000,
      lastOrderAt: "2026-03-05T08:30:00.000Z",
    };
    const result = await list({ sort: "name_asc" });
    expect(result.data.map((row) => row.name)).toEqual(["Idle", "Priya", "Rahul"]);
    const byId = new Map(result.data.map((row) => [row.id, row]));
    expect(byId.get(priya.id)).toMatchObject(priyaStats);
    expect(byId.get(rahul.id)).toMatchObject({
      orderCount: 1,
      deliveredCount: 0,
      totalSpent: 20_000,
      lastOrderAt: "2026-04-01T00:00:00.000Z",
    });
    expect(byId.get(idle.id)).toMatchObject({ orderCount: 0, deliveredCount: 0, totalSpent: 0, lastOrderAt: null });
    expect((await getCustomer(priya.id)).stats).toEqual(priyaStats);
  });

  it("sorts by last order across pages, customers without orders last", async () => {
    const { variant } = await makeProduct({ stock: 50 });
    const day = 86_400_000;
    const base = Date.parse("2026-01-01T00:00:00Z");
    const at = (days: number) => new Date(base + days * day);
    const noOrdersOld = await makeCustomerAt(at(1), { name: "No Orders Old" });
    const may = await makeCustomerAt(at(2), { name: "May Buyer" });
    const march = await makeCustomerAt(at(3), { name: "March Buyer" });
    const april = await makeCustomerAt(at(4), { name: "April Buyer" });
    const noOrdersNew = await makeCustomerAt(at(5), { name: "No Orders New" });
    const february = await makeCustomerAt(at(6), { name: "February Buyer" });
    const order = (customerId: string, placedAt: string) =>
      makeOrder({ customerId, lines: [{ variantId: variant.id, quantity: 1 }], placedAt: new Date(placedAt) });
    await order(may.id, "2026-01-15T00:00:00Z");
    await order(may.id, "2026-05-01T00:00:00Z");
    await order(march.id, "2026-03-01T00:00:00Z");
    await order(april.id, "2026-04-01T00:00:00Z");
    await order(february.id, "2026-02-01T00:00:00Z");

    const pages = [];
    for (let page = 1; page <= 3; page += 1) pages.push(await list({ sort: "last_order_desc", page, pageSize: 2 }));
    expect(pages.flatMap((page) => idsOf(page.data))).toEqual([
      may.id,
      april.id,
      march.id,
      february.id,
      noOrdersNew.id,
      noOrdersOld.id,
    ]);
    expect(pages[0]!.meta).toEqual({ page: 1, pageSize: 2, total: 6, totalPages: 3 });
    expect(pages[0]!.data[0]).toMatchObject({ orderCount: 2, lastOrderAt: "2026-05-01T00:00:00.000Z" });
    expect(pages[2]!.data.every((row) => row.lastOrderAt === null && row.orderCount === 0)).toBe(true);

    const buyers = await list({ sort: "last_order_desc", search: "buyer", pageSize: 3 });
    expect(buyers.meta.total).toBe(4);
    expect(idsOf(buyers.data)).toEqual([may.id, april.id, march.id]);

    expect(idsOf((await list({})).data)).toEqual([
      february.id,
      noOrdersNew.id,
      april.id,
      march.id,
      may.id,
      noOrdersOld.id,
    ]);
  });

  it("sorts by name case-insensitively", async () => {
    const t = Date.parse("2026-01-01T00:00:00Z");
    const bravo = await makeCustomerAt(new Date(t), { name: "bravo" });
    const upperAlpha = await makeCustomerAt(new Date(t + 1000), { name: "Alpha" });
    const charlie = await makeCustomerAt(new Date(t + 2000), { name: "Charlie" });
    const lowerAlpha = await makeCustomerAt(new Date(t + 3000), { name: "alpha" });
    expect(idsOf((await list({ sort: "name_asc" })).data)).toEqual([
      upperAlpha.id,
      lowerAlpha.id,
      bravo.id,
      charlie.id,
    ]);
  });
});

describe("getCustomer", () => {
  it("returns addresses (default first), stats and the five most recent orders", async () => {
    const { variant } = await makeProduct({ stock: 20 });
    const customer = await create({ name: "Priya", phone: "9876543210", address: addressInput({ label: "Home" }) });
    await addAddress(customer.id, { label: "Office", line1: "1 Residency Road" });
    const parents = await addAddress(customer.id, { label: "Parents", line1: "7 Temple Street", isDefault: true });
    const orders = [];
    for (const month of ["01", "02", "03", "04", "05", "06"]) {
      orders.push(
        await makeOrder({
          customerId: customer.id,
          lines: [{ variantId: variant.id, quantity: 1 }],
          placedAt: new Date(`2026-${month}-01T09:00:00Z`),
        }),
      );
    }

    const detail = await getCustomer(customer.id);
    expect(detail.addresses).toHaveLength(3);
    expect(detail.addresses[0]).toMatchObject({ id: parents.id, isDefault: true });
    const others = detail.addresses.slice(1);
    expect(others.every((address) => !address.isDefault)).toBe(true);
    expect(others.map((address) => address.updatedAt)).toEqual(
      others.map((address) => address.updatedAt).sort((a, b) => b.localeCompare(a)),
    );

    const newest = orders[5]!;
    expect(idsOf(detail.recentOrders)).toEqual(idsOf(orders.slice(1).reverse()));
    expect(detail.recentOrders[0]).toEqual({
      id: newest.id,
      orderNumber: newest.orderNumber,
      status: "PENDING",
      paymentStatus: "UNPAID",
      paymentMode: "PREPAID",
      shipmentStatus: null,
      grandTotal: newest.grandTotal,
      amountPaid: 0,
      amountRefunded: 0,
      placedAt: "2026-06-01T09:00:00.000Z",
    });
    expect(detail.stats).toEqual({
      orderCount: 6,
      deliveredCount: 0,
      totalSpent: 0,
      lastOrderAt: "2026-06-01T09:00:00.000Z",
    });
  });

  it("throws NotFoundError for an unknown customer", async () => {
    await expect(getCustomer("0195d3c4-5b6a-7c8d-9e0f-112233445566")).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("listCustomerOrders", () => {
  it("paginates the customer's own orders, newest first", async () => {
    const { variant } = await makeProduct({ stock: 20 });
    const priya = await create({ name: "Priya", phone: "9876543210" });
    const rahul = await create({ name: "Rahul", phone: "9123456789" });
    const line = [{ variantId: variant.id, quantity: 1 }];
    const january = await makeOrder({ customerId: priya.id, lines: line, placedAt: new Date("2026-01-01T00:00:00Z") });
    const march = await makeOrder({ customerId: priya.id, lines: line, placedAt: new Date("2026-03-01T00:00:00Z") });
    const february = await makeOrder({
      customerId: priya.id,
      lines: line,
      status: "DELIVERED",
      placedAt: new Date("2026-02-01T00:00:00Z"),
    });
    await makeOrder({ customerId: rahul.id, lines: line, placedAt: new Date("2026-04-01T00:00:00Z") });

    const first = await listCustomerOrders(priya.id, { page: 1, pageSize: 2 });
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: 3, totalPages: 2 });
    expect(idsOf(first.data)).toEqual([march.id, february.id]);
    expect(first.data[1]).toMatchObject({ status: "DELIVERED", placedAt: "2026-02-01T00:00:00.000Z" });
    const second = await listCustomerOrders(priya.id, { page: 2, pageSize: 2 });
    expect(idsOf(second.data)).toEqual([january.id]);

    const empty = await create({ name: "New", phone: "7000012345" });
    expect(await listCustomerOrders(empty.id, { page: 1, pageSize: 20 })).toEqual({
      data: [],
      meta: { page: 1, pageSize: 20, total: 0, totalPages: 1 },
    });
  });

  it("throws NotFoundError for an unknown customer", async () => {
    await expect(
      listCustomerOrders("0195d3c4-5b6a-7c8d-9e0f-112233445566", { page: 1, pageSize: 20 }),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("customer addresses", () => {
  it("makes the first address the default and keeps exactly one default", async () => {
    const customer = await create({ name: "Priya", phone: "9876543210" });
    const home = await addAddress(customer.id, { label: "Home" });
    expect(home.isDefault).toBe(true);
    await expectSingleDefault(customer.id, home.id);

    const office = await addAddress(customer.id, { label: "Office", line1: "1 Residency Road" });
    expect(office.isDefault).toBe(false);
    await expectSingleDefault(customer.id, home.id);

    const parents = await addAddress(customer.id, { label: "Parents", line1: "7 Temple Street", isDefault: true });
    expect(parents.isDefault).toBe(true);
    await expectSingleDefault(customer.id, parents.id);
  });

  it("switches the default address with isDefault", async () => {
    const customer = await create({ name: "Priya", phone: "9876543210", address: addressInput({ label: "Home" }) });
    const home = customer.addresses[0]!;
    const office = await addAddress(customer.id, { label: "Office" });

    const switched = await patchAddress(customer.id, office.id, { isDefault: true });
    expect(switched).toMatchObject({ id: office.id, isDefault: true });
    await expectSingleDefault(customer.id, office.id);
    expect((await getCustomer(customer.id)).addresses.map((address) => address.id)).toEqual([office.id, home.id]);

    // Marking the current default as default again is a no-op.
    const again = await patchAddress(customer.id, office.id, { isDefault: true });
    expect(again.updatedAt).toBe(switched.updatedAt);
    await expectSingleDefault(customer.id, office.id);

    const audit = await db.auditLog.findMany({ where: { entityId: customer.id }, orderBy: { createdAt: "asc" } });
    expect(audit.at(-1)).toMatchObject({
      summary: "Default address changed",
      changes: { addressId: office.id, fields: ["isDefault"] },
    });
  });

  it("refuses to unset the default address directly", async () => {
    const customer = await create({ name: "Priya", phone: "9876543210", address: addressInput() });
    const home = customer.addresses[0]!;
    await expect(patchAddress(customer.id, home.id, { isDefault: false, city: "Mysuru" })).rejects.toBeInstanceOf(
      BusinessRuleError,
    );
    const row = await db.customerAddress.findUniqueOrThrow({ where: { id: home.id } });
    expect(row).toMatchObject({ isDefault: true, city: "Bengaluru" });

    const office = await addAddress(customer.id, { label: "Office" });
    const unchanged = await patchAddress(customer.id, office.id, { isDefault: false });
    expect(unchanged).toMatchObject({ id: office.id, isDefault: false });
    await expectSingleDefault(customer.id, home.id);
  });

  it("updates fields after validating the merged address", async () => {
    const customer = await create({ name: "Priya", phone: "9876543210", address: addressInput() });
    const home = customer.addresses[0]!;

    const updated = await patchAddress(customer.id, home.id, {
      city: "Mysuru",
      pincode: "570001",
      line2: "",
      landmark: "Near the palace",
      phone: "091234 56789",
    });
    expect(updated).toMatchObject({
      city: "Mysuru",
      pincode: "570001",
      line2: null,
      landmark: "Near the palace",
      phone: "+919123456789",
      line1: "12 MG Road",
      state: "Karnataka",
      isDefault: true,
    });

    const badPin = await rejection(patchAddress(customer.id, home.id, { pincode: "12345" }));
    expect(badPin).toBeInstanceOf(ValidationError);
    expect((badPin as ValidationError).details).toEqual({ issues: [expect.objectContaining({ path: "pincode" })] });
    const badState = await rejection(patchAddress(customer.id, home.id, { state: "Atlantis" }));
    expect((badState as ValidationError).details).toEqual({ issues: [expect.objectContaining({ path: "state" })] });

    // Moving abroad: country, state and postal code are validated together.
    const abroad = await patchAddress(customer.id, home.id, {
      country: "United Kingdom",
      state: "England",
      city: "London",
      pincode: "SW1A 1AA",
    });
    expect(abroad).toMatchObject({ country: "United Kingdom", pincode: "SW1A 1AA" });

    const noop = await patchAddress(customer.id, home.id, { city: "London" });
    expect(noop.updatedAt).toBe(abroad.updatedAt);
  });

  it("only touches addresses of the given customer", async () => {
    const priya = await create({ name: "Priya", phone: "9876543210", address: addressInput() });
    const rahul = await create({ name: "Rahul", phone: "9123456789", address: addressInput({ name: "Rahul" }) });
    const rahulsAddress = rahul.addresses[0]!;
    await expect(patchAddress(priya.id, rahulsAddress.id, { city: "Pune" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(deleteCustomerAddress(priya.id, rahulsAddress.id, ctx)).rejects.toBeInstanceOf(NotFoundError);
    await expect(
      addCustomerAddress(
        "0195d3c4-5b6a-7c8d-9e0f-112233445566",
        createCustomerAddressSchema.parse(addressInput()),
        ctx,
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await db.customerAddress.findUniqueOrThrow({ where: { id: rahulsAddress.id } })).toMatchObject({
      city: "Bengaluru",
    });
  });

  it("promotes the most recently updated address when the default is deleted", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    const customer = await create({ name: "Priya", phone: "9876543210", address: addressInput({ label: "Home" }) });
    const home = customer.addresses[0]!;
    const office = await addAddress(customer.id, { label: "Office", line1: "1 Residency Road" });
    const parents = await addAddress(customer.id, { label: "Parents", line1: "7 Temple Street" });
    await patchAddress(customer.id, office.id, { landmark: "Opposite the metro station" });
    const order = await makeOrder({ customerId: customer.id, lines: [{ variantId: variant.id, quantity: 1 }] });

    expect(await deleteCustomerAddress(customer.id, home.id, ctx)).toEqual({
      deletedId: home.id,
      defaultAddressId: office.id,
    });
    await expectSingleDefault(customer.id, office.id);

    expect(await deleteCustomerAddress(customer.id, parents.id, ctx)).toEqual({
      deletedId: parents.id,
      defaultAddressId: office.id,
    });
    await expectSingleDefault(customer.id, office.id);

    expect(await deleteCustomerAddress(customer.id, office.id, ctx)).toEqual({
      deletedId: office.id,
      defaultAddressId: null,
    });
    expect(await db.customerAddress.count({ where: { customerId: customer.id } })).toBe(0);
    expect((await getCustomer(customer.id)).addresses).toEqual([]);

    // Orders keep their own address snapshot.
    const orderRow = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(orderRow.shippingAddress).toMatchObject({ line1: "12 MG Road", city: "Bengaluru" });

    // A new first address becomes the default again.
    const fresh = await addAddress(customer.id, { label: "New home" });
    expect(fresh.isDefault).toBe(true);

    const audits = await db.auditLog.findMany({
      where: { entityId: customer.id, summary: { contains: "deleted" } },
      orderBy: { createdAt: "asc" },
    });
    expect(audits.map((audit) => [audit.summary, audit.changes])).toEqual([
      [
        "Default address deleted; another address is now the default",
        { addressId: home.id, promotedAddressId: office.id },
      ],
      ["Address deleted", { addressId: parents.id }],
      ["Default address deleted", { addressId: office.id }],
    ]);
  });

  it("serializes concurrent additions so exactly one address becomes the default", async () => {
    const customer = await create({ name: "Priya", phone: "9876543210" });
    const inputs = ["A", "B", "C"].map((label) => createCustomerAddressSchema.parse(addressInput({ label })));
    await warmPool(3);
    const created = await Promise.all(inputs.map((input) => addCustomerAddress(customer.id, input, ctx)));
    expect(created.filter((address) => address.isDefault)).toHaveLength(1);
    expect(await db.customerAddress.count({ where: { customerId: customer.id } })).toBe(3);
    await expectSingleDefault(customer.id);
  });

  it("serializes concurrent default switches", async () => {
    const customer = await create({ name: "Priya", phone: "9876543210", address: addressInput({ label: "A" }) });
    const b = await addAddress(customer.id, { label: "B" });
    const c = await addAddress(customer.id, { label: "C" });
    await warmPool(2);
    await Promise.all([
      patchAddress(customer.id, b.id, { isDefault: true }),
      patchAddress(customer.id, c.id, { isDefault: true }),
    ]);
    await expectSingleDefault(customer.id);
  });
});

describe("audit trail", () => {
  it("never writes personal data into audit summaries or changes", async () => {
    const customer = await create({
      name: "Priya Sharma",
      phone: "98765 43210",
      email: "priya@example.com",
      notes: "Loyal VIP buyer",
      address: addressInput(),
    });
    await update(customer.id, {
      name: "Priya Kapoor",
      phone: "91234 56789",
      email: "kapoor@example.com",
      notes: "Moved",
    });
    await patchAddress(customer.id, customer.addresses[0]!.id, { line1: "99 Brigade Road", phone: "70000 12345" });
    const office = await addAddress(customer.id, { label: "Office", line1: "1 Residency Road" });
    await deleteCustomerAddress(customer.id, office.id, ctx);

    const logs = await db.auditLog.findMany({ where: { entityId: customer.id }, orderBy: { createdAt: "asc" } });
    expect(logs.map((log) => log.action)).toEqual([
      "customer.created",
      "customer.updated",
      "customer.updated",
      "customer.updated",
      "customer.updated",
    ]);
    expect(logs.every((log) => log.entityType === "customer" && log.adminId === ctx.adminId)).toBe(true);
    expect(logs[1]!.changes).toEqual({ fields: ["name", "phone", "email", "notes"] });
    const serialized = JSON.stringify(logs.map((log) => ({ summary: log.summary, changes: log.changes })));
    for (const personal of [
      "9876543210",
      "9123456789",
      "7000012345",
      "priya@",
      "kapoor@",
      "example.com",
      "Priya",
      "Sharma",
      "Kapoor",
      "MG Road",
      "Brigade",
      "Residency",
      "Bengaluru",
      "Loyal",
      "Moved",
    ]) {
      expect(serialized).not.toContain(personal);
    }
  });
});
