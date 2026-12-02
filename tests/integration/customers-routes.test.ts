import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";

import { createTestAdmin } from "../helpers/context";
import { addressInput } from "../helpers/customers-fixtures";
import { makeOrder, makeProduct } from "../helpers/factories";

const session = vi.hoisted(() => ({ admin: null as { id: string; name: string; email: string } | null }));

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => session.admin,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

const customersRoute = await import("@/app/api/v1/customers/route");
const duplicatesRoute = await import("@/app/api/v1/customers/duplicates/route");
const customerRoute = await import("@/app/api/v1/customers/[id]/route");
const customerOrdersRoute = await import("@/app/api/v1/customers/[id]/orders/route");
const addressesRoute = await import("@/app/api/v1/customers/[id]/addresses/route");
const addressRoute = await import("@/app/api/v1/customers/[id]/addresses/[addressId]/route");

const ORIGIN = "http://localhost:3000";
const UNKNOWN_ID = "0195d3c4-5b6a-7c8d-9e0f-112233445566";

type RouteHandler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

interface CallOptions {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  body?: unknown;
  params?: Record<string, string>;
  origin?: string;
}

/** Parsed JSON envelope; tests read arbitrary nested fields and assert their shape. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- dynamic JSON in assertions
type ApiBody = Record<string, any>;

/** Invokes a route handler like Next.js does and returns status + parsed JSON body. */
async function call(handler: RouteHandler, path: string, options: CallOptions = {}) {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (method !== "GET") headers.origin = options.origin ?? ORIGIN;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  const request = new NextRequest(new URL(path, ORIGIN), {
    method,
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
  });
  const response = await handler(request, { params: Promise.resolve(options.params ?? {}) });
  const text = await response.text();
  return { status: response.status, body: text ? (JSON.parse(text) as ApiBody) : null };
}

beforeEach(async () => {
  const admin = await createTestAdmin();
  session.admin = { id: admin.id, name: admin.name, email: admin.email };
});

describe("customers API", () => {
  it("requires an authenticated admin", async () => {
    session.admin = null;
    const response = await call(customersRoute.GET, "/api/v1/customers");
    expect(response.status).toBe(401);
    expect(response.body?.error.code).toBe("UNAUTHENTICATED");
  });

  it("rejects cross-origin writes", async () => {
    const response = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya", phone: "9876543210" },
      origin: "https://evil.example",
    });
    expect(response.status).toBe(403);
    expect(await db.customer.count()).toBe(0);
  });

  it("creates customers, rejecting duplicates and invalid input", async () => {
    const created = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya Sharma", phone: "098765 43210", email: "Priya@Example.com", address: addressInput() },
    });
    expect(created.status).toBe(201);
    expect(created.body?.data).toMatchObject({
      name: "Priya Sharma",
      phone: "+919876543210",
      email: "priya@example.com",
      addresses: [expect.objectContaining({ isDefault: true, phone: "+919876543210" })],
      stats: { orderCount: 0, deliveredCount: 0, totalSpent: 0, lastOrderAt: null },
    });

    const duplicate = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya S", phone: "+91 98765 43210" },
    });
    expect(duplicate.status).toBe(409);
    expect(duplicate.body?.error).toMatchObject({
      code: "DUPLICATE_CUSTOMER",
      details: { matches: [expect.objectContaining({ id: created.body?.data.id, matchedOn: ["phone"] })] },
    });

    const confirmed = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya S", phone: "+91 98765 43210", allowDuplicate: true },
    });
    expect(confirmed.status).toBe(201);

    const invalid = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "", phone: "12345", email: "nope" },
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body?.error.code).toBe("VALIDATION_ERROR");
    expect(invalid.body?.error.details.issues.map((issue: { path: string }) => issue.path).sort()).toEqual([
      "email",
      "name",
      "phone",
    ]);
  });

  it("lists and searches customers with pagination metadata", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    const priya = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya", phone: "9876543210" },
    });
    await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Rahul", phone: "9123456789" },
    });
    await makeOrder({
      customerId: priya.body?.data.id,
      lines: [{ variantId: variant.id, quantity: 1 }],
      status: "DELIVERED",
    });

    const all = await call(customersRoute.GET, "/api/v1/customers?sort=last_order_desc&pageSize=1");
    expect(all.status).toBe(200);
    expect(all.body?.meta).toEqual({ page: 1, pageSize: 1, total: 2, totalPages: 2 });
    expect(all.body?.data).toEqual([
      expect.objectContaining({ id: priya.body?.data.id, orderCount: 1, deliveredCount: 1, totalSpent: 0 }),
    ]);

    const search = await call(customersRoute.GET, `/api/v1/customers?search=${encodeURIComponent("98765 43210")}`);
    expect(search.body?.data.map((row: { name: string }) => row.name)).toEqual(["Priya"]);

    const badSort = await call(customersRoute.GET, "/api/v1/customers?sort=price_desc");
    expect(badSort.status).toBe(400);
  });

  it("checks potential duplicates", async () => {
    const priya = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya", phone: "9876543210", email: "priya@example.com" },
    });
    const id = priya.body?.data.id as string;

    const byPhone = await call(duplicatesRoute.GET, "/api/v1/customers/duplicates?phone=098765%2043210&excludeId=");
    expect(byPhone.status).toBe(200);
    expect(byPhone.body?.data).toEqual([
      { id, name: "Priya", phone: "+919876543210", email: "priya@example.com", matchedOn: ["phone"] },
    ]);
    const excluded = await call(
      duplicatesRoute.GET,
      `/api/v1/customers/duplicates?email=PRIYA%40example.com&excludeId=${id}`,
    );
    expect(excluded.body?.data).toEqual([]);
    const invalid = await call(duplicatesRoute.GET, "/api/v1/customers/duplicates?phone=123");
    expect(invalid.status).toBe(400);
  });

  it("reads and updates a customer by id", async () => {
    const created = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya", phone: "9876543210", email: "priya@example.com" },
    });
    const id = created.body?.data.id as string;
    await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Rahul", phone: "9123456789" },
    });

    const read = await call(customerRoute.GET, `/api/v1/customers/${id}`, { params: { id } });
    expect(read.status).toBe(200);
    expect(read.body?.data).toMatchObject({ id, name: "Priya", addresses: [], recentOrders: [] });

    const updated = await call(customerRoute.PATCH, `/api/v1/customers/${id}`, {
      method: "PATCH",
      params: { id },
      body: { name: "Priya Sharma", email: null, notes: "Prefers silk" },
    });
    expect(updated.status).toBe(200);
    expect(updated.body?.data).toMatchObject({ name: "Priya Sharma", email: null, notes: "Prefers silk" });

    const conflict = await call(customerRoute.PATCH, `/api/v1/customers/${id}`, {
      method: "PATCH",
      params: { id },
      body: { phone: "91234 56789" },
    });
    expect(conflict.status).toBe(409);
    expect(conflict.body?.error.code).toBe("DUPLICATE_CUSTOMER");

    expect(
      (await call(customerRoute.GET, "/api/v1/customers/not-a-uuid", { params: { id: "not-a-uuid" } })).status,
    ).toBe(400);
    const missing = await call(customerRoute.GET, `/api/v1/customers/${UNKNOWN_ID}`, { params: { id: UNKNOWN_ID } });
    expect(missing.status).toBe(404);
    expect(missing.body?.error).toMatchObject({ code: "NOT_FOUND", message: "Customer not found." });
  });

  it("lists a customer's orders", async () => {
    const { variant } = await makeProduct({ stock: 5 });
    const created = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya", phone: "9876543210" },
    });
    const id = created.body?.data.id as string;
    const older = await makeOrder({
      customerId: id,
      lines: [{ variantId: variant.id, quantity: 1 }],
      placedAt: new Date("2026-01-01T00:00:00Z"),
    });
    const newer = await makeOrder({
      customerId: id,
      lines: [{ variantId: variant.id, quantity: 1 }],
      placedAt: new Date("2026-02-01T00:00:00Z"),
    });

    const page = await call(customerOrdersRoute.GET, `/api/v1/customers/${id}/orders?pageSize=1&page=2`, {
      params: { id },
    });
    expect(page.status).toBe(200);
    expect(page.body?.meta).toEqual({ page: 2, pageSize: 1, total: 2, totalPages: 2 });
    expect(page.body?.data.map((order: { id: string }) => order.id)).toEqual([older.id]);
    const first = await call(customerOrdersRoute.GET, `/api/v1/customers/${id}/orders`, { params: { id } });
    expect(first.body?.data.map((order: { id: string }) => order.id)).toEqual([newer.id, older.id]);
    const missing = await call(customerOrdersRoute.GET, `/api/v1/customers/${UNKNOWN_ID}/orders`, {
      params: { id: UNKNOWN_ID },
    });
    expect(missing.status).toBe(404);
  });

  it("manages the address book", async () => {
    const created = await call(customersRoute.POST, "/api/v1/customers", {
      method: "POST",
      body: { name: "Priya", phone: "9876543210", address: addressInput({ label: "Home" }) },
    });
    const id = created.body?.data.id as string;
    const homeId = created.body?.data.addresses[0].id as string;

    const added = await call(addressesRoute.POST, `/api/v1/customers/${id}/addresses`, {
      method: "POST",
      params: { id },
      body: addressInput({ label: "Office", line1: "1 Residency Road", isDefault: true }),
    });
    expect(added.status).toBe(201);
    expect(added.body?.data).toMatchObject({ label: "Office", isDefault: true });
    const officeId = added.body?.data.id as string;

    const invalid = await call(addressesRoute.POST, `/api/v1/customers/${id}/addresses`, {
      method: "POST",
      params: { id },
      body: addressInput({ pincode: "12" }),
    });
    expect(invalid.status).toBe(400);

    const patched = await call(addressRoute.PATCH, `/api/v1/customers/${id}/addresses/${homeId}`, {
      method: "PATCH",
      params: { id, addressId: homeId },
      body: { city: "Mysuru", pincode: "570001", isDefault: true },
    });
    expect(patched.status).toBe(200);
    expect(patched.body?.data).toMatchObject({ id: homeId, city: "Mysuru", isDefault: true });

    const refused = await call(addressRoute.PATCH, `/api/v1/customers/${id}/addresses/${homeId}`, {
      method: "PATCH",
      params: { id, addressId: homeId },
      body: { isDefault: false },
    });
    expect(refused.status).toBe(422);
    expect(refused.body?.error.code).toBe("BUSINESS_RULE_VIOLATION");

    const deleted = await call(addressRoute.DELETE, `/api/v1/customers/${id}/addresses/${homeId}`, {
      method: "DELETE",
      params: { id, addressId: homeId },
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body?.data).toEqual({ deletedId: homeId, defaultAddressId: officeId });

    const gone = await call(addressRoute.DELETE, `/api/v1/customers/${id}/addresses/${homeId}`, {
      method: "DELETE",
      params: { id, addressId: homeId },
    });
    expect(gone.status).toBe(404);
    expect(gone.body?.error.message).toBe("Address not found.");

    const detail = await call(customerRoute.GET, `/api/v1/customers/${id}`, { params: { id } });
    expect(detail.body?.data.addresses).toEqual([expect.objectContaining({ id: officeId, isDefault: true })]);
  });
});
