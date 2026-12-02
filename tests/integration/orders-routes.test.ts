import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import type {
  OrderDetailDto,
  OrderListRowDto,
  OrderQuoteDto,
  OrderReturnResultDto,
} from "@/modules/orders/orders.types";

import { createTestAdmin } from "../helpers/context";
import { ensureSettings, makeCustomer, makeProduct } from "../helpers/factories";

const session = vi.hoisted(() => ({ admin: null as { id: string; name: string; email: string } | null }));

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => session.admin,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

const ordersRoute = await import("@/app/api/v1/orders/route");
const quoteRoute = await import("@/app/api/v1/orders/quote/route");
const orderRoute = await import("@/app/api/v1/orders/[id]/route");
const statusRoute = await import("@/app/api/v1/orders/[id]/status/route");
const returnsRoute = await import("@/app/api/v1/orders/[id]/returns/route");
const receiveRoute = await import("@/app/api/v1/orders/[id]/returns/[returnId]/receive/route");
const cancelReturnRoute = await import("@/app/api/v1/orders/[id]/returns/[returnId]/cancel/route");

const ORIGIN = "http://localhost:3000";
const UNKNOWN_ID = "0195d3c4-5b6a-7c8d-9e0f-112233445566";

type RouteHandler = (request: NextRequest, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

interface ApiError {
  code: string;
  message: string;
  details?: { issues?: { path: string; message: string }[] } & Record<string, unknown>;
  requestId: string;
}

interface CallOptions {
  method?: "GET" | "POST" | "PATCH";
  body?: unknown;
  rawBody?: string;
  params?: Record<string, string>;
  key?: string;
  origin?: string;
}

/** Invokes a route handler the way Next.js does. */
async function call(handler: RouteHandler, path: string, options: CallOptions = {}) {
  const method = options.method ?? "GET";
  const headers: Record<string, string> = {};
  if (method !== "GET") headers.origin = options.origin ?? ORIGIN;
  if (options.body !== undefined || options.rawBody !== undefined) headers["content-type"] = "application/json";
  if (options.key) headers["idempotency-key"] = options.key;
  const request = new NextRequest(new URL(path, ORIGIN), {
    method,
    headers,
    body: options.rawBody ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const response = await handler(request, { params: Promise.resolve(options.params ?? {}) });
  const text = await response.text();
  const json = text ? (JSON.parse(text) as { data?: unknown; meta?: unknown; error?: ApiError }) : {};
  return { status: response.status, headers: response.headers, json };
}

function dataOf<T>(result: { json: { data?: unknown } }): T {
  return result.json.data as T;
}

function errorOf(result: { json: { error?: ApiError } }): ApiError {
  if (!result.json.error) throw new Error("Expected an error envelope");
  return result.json.error;
}

const address = {
  name: "Priya Sharma",
  phone: "9876543210",
  line1: "12 MG Road",
  city: "Bengaluru",
  state: "Karnataka",
  pincode: "560001",
};

async function orderPayload(stock = 5, quantity = 2) {
  const { variant } = await makeProduct({ sellingPrice: 100_000, stock });
  const customer = await makeCustomer();
  return {
    variant,
    payload: {
      customerId: customer.id,
      shippingAddress: address,
      items: [{ variantId: variant.id, quantity }],
      source: "WHATSAPP",
      paymentMode: "PREPAID",
    },
  };
}

async function createViaApi(payload: unknown, key: string) {
  const result = await call(ordersRoute.POST, "/api/v1/orders", { method: "POST", body: payload, key });
  expect(result.status).toBe(201);
  return dataOf<OrderDetailDto>(result);
}

beforeEach(async () => {
  await ensureSettings();
  const admin = await createTestAdmin();
  session.admin = { id: admin.id, name: admin.name, email: admin.email };
});

describe("orders API", () => {
  it("requires an authenticated admin", async () => {
    session.admin = null;
    const list = await call(ordersRoute.GET, "/api/v1/orders");
    expect(list.status).toBe(401);
    expect(errorOf(list).code).toBe("UNAUTHENTICATED");
    const { payload } = await orderPayload();
    const create = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: payload,
      key: "order-key-unauth",
    });
    expect(create.status).toBe(401);
    const detail = await call(orderRoute.GET, `/api/v1/orders/${UNKNOWN_ID}`, { params: { id: UNKNOWN_ID } });
    expect(detail.status).toBe(401);
    expect(await db.order.count()).toBe(0);
  });

  it("requires a valid Idempotency-Key for creating orders", async () => {
    const { payload } = await orderPayload();
    const missing = await call(ordersRoute.POST, "/api/v1/orders", { method: "POST", body: payload });
    expect(missing.status).toBe(400);
    expect(errorOf(missing)).toMatchObject({
      code: "IDEMPOTENCY_KEY_REQUIRED",
      message: "An Idempotency-Key header is required for this request.",
    });
    const malformed = await call(ordersRoute.POST, "/api/v1/orders", { method: "POST", body: payload, key: "short" });
    expect(malformed.status).toBe(400);
    expect(errorOf(malformed).code).toBe("VALIDATION_ERROR");
    expect(await db.order.count()).toBe(0);
  });

  it("returns the validation error envelope with field issues", async () => {
    const invalid = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: { shippingAddress: address, items: [], source: "WHATSAPP", paymentMode: "PREPAID" },
      key: "order-key-invalid",
    });
    expect(invalid.status).toBe(400);
    expect(invalid.headers.get("x-request-id")).toBeTruthy();
    const error = errorOf(invalid);
    expect(error).toMatchObject({ code: "VALIDATION_ERROR", message: "Invalid request body." });
    expect(error.requestId).toBe(invalid.headers.get("x-request-id"));
    expect(error.details?.issues).toEqual(
      expect.arrayContaining([
        { path: "items", message: "Add at least one item." },
        { path: "customerId", message: "Choose an existing customer or enter a new customer." },
      ]),
    );

    const malformedJson = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      rawBody: "{",
      key: "order-key-badjson",
    });
    expect(malformedJson.status).toBe(400);
    expect(errorOf(malformedJson)).toMatchObject({ code: "VALIDATION_ERROR", message: "Malformed JSON body." });

    const crossOrigin = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: {},
      key: "order-key-xorigin",
      origin: "https://evil.example",
    });
    expect(crossOrigin.status).toBe(403);
    expect(errorOf(crossOrigin).code).toBe("FORBIDDEN");
  });

  it("creates an order once and replays the same request", async () => {
    const { payload, variant } = await orderPayload();
    const first = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: { ...payload, confirm: true },
      key: "order-key-0001",
    });
    expect(first.status).toBe(201);
    expect(first.headers.get("idempotent-replayed")).toBeNull();
    const order = dataOf<OrderDetailDto>(first);
    expect(order).toMatchObject({ status: "CONFIRMED", grandTotal: 200_000 });

    const replay = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: { ...payload, confirm: true },
      key: "order-key-0001",
    });
    expect(replay.status).toBe(201);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");
    expect(dataOf<OrderDetailDto>(replay)).toEqual(order);

    const reused = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: payload,
      key: "order-key-0001",
    });
    expect(reused.status).toBe(422);
    expect(errorOf(reused).code).toBe("IDEMPOTENCY_KEY_REUSED");

    expect(await db.order.count()).toBe(1);
    expect(await db.inventory.findUniqueOrThrow({ where: { variantId: variant.id } })).toMatchObject({
      reservedQuantity: 2,
    });

    const duplicateCustomer = await call(ordersRoute.POST, "/api/v1/orders", {
      method: "POST",
      body: { ...payload, customerId: undefined, newCustomer: { name: "Copy", phone: order.customer.phone } },
      key: "order-key-dupe",
    });
    expect(duplicateCustomer.status).toBe(409);
    expect(errorOf(duplicateCustomer)).toMatchObject({
      code: "DUPLICATE_CUSTOMER",
      details: { matches: [{ id: order.customer.id }] },
    });
  });

  it("changes the order status through POST /orders/{id}/status", async () => {
    const { payload } = await orderPayload(3, 2);
    const order = await createViaApi(payload, "order-key-status");
    const path = `/api/v1/orders/${order.id}/status`;
    const params = { id: order.id };

    const missingKey = await call(statusRoute.POST, path, { method: "POST", body: { status: "CONFIRMED" }, params });
    expect(missingKey.status).toBe(400);
    expect(errorOf(missingKey).code).toBe("IDEMPOTENCY_KEY_REQUIRED");

    const confirmed = await call(statusRoute.POST, path, {
      method: "POST",
      body: { status: "CONFIRMED", note: "Paid" },
      params,
      key: "status-key-01",
    });
    expect(confirmed.status).toBe(200);
    expect(dataOf<OrderDetailDto>(confirmed)).toMatchObject({
      status: "CONFIRMED",
      allowedTransitions: ["PACKED", "SHIPPED", "DELIVERED", "CANCELLED"],
    });
    const replay = await call(statusRoute.POST, path, {
      method: "POST",
      body: { status: "CONFIRMED", note: "Paid" },
      params,
      key: "status-key-01",
    });
    expect(replay.status).toBe(200);
    expect(replay.headers.get("idempotent-replayed")).toBe("true");

    const again = await call(statusRoute.POST, path, {
      method: "POST",
      body: { status: "CONFIRMED" },
      params,
      key: "status-key-02",
    });
    expect(again.status).toBe(409);
    expect(errorOf(again)).toMatchObject({
      code: "INVALID_STATE_TRANSITION",
      message: `Order ${order.orderNumber} is already confirmed.`,
    });

    const returned = await call(statusRoute.POST, path, {
      method: "POST",
      body: { status: "RETURNED" },
      params,
      key: "status-key-03",
    });
    expect(returned.status).toBe(400);
    expect(errorOf(returned).details?.issues).toEqual([{ path: "status", message: "Choose a valid status." }]);

    const noReason = await call(statusRoute.POST, path, {
      method: "POST",
      body: { status: "CANCELLED" },
      params,
      key: "status-key-04",
    });
    expect(noReason.status).toBe(400);
    expect(errorOf(noReason).details?.issues).toEqual([
      { path: "reason", message: "Enter a cancellation reason (at least 3 characters)." },
    ]);

    // A second order competing for the remaining unit: 409 INSUFFICIENT_STOCK with the shortage.
    const second = await createViaApi(payload, "order-key-status-2");
    const short = await call(statusRoute.POST, `/api/v1/orders/${second.id}/status`, {
      method: "POST",
      body: { status: "CONFIRMED" },
      params: { id: second.id },
      key: "status-key-05",
    });
    expect(short.status).toBe(409);
    expect(errorOf(short)).toMatchObject({
      code: "INSUFFICIENT_STOCK",
      details: { shortages: [{ requested: 2, available: 1 }] },
    });

    const missing = await call(statusRoute.POST, `/api/v1/orders/${UNKNOWN_ID}/status`, {
      method: "POST",
      body: { status: "CONFIRMED" },
      params: { id: UNKNOWN_ID },
      key: "status-key-06",
    });
    expect(missing.status).toBe(404);
    expect(errorOf(missing)).toMatchObject({ code: "NOT_FOUND", message: "Order not found." });
  });

  it("quotes totals without an idempotency key and without writing", async () => {
    await db.businessSettings.update({ where: { id: 1 }, data: { defaultShippingCharge: 4_000 } });
    const { variant } = await makeProduct({ name: "Tussar Silk", sellingPrice: 120_000, stock: 1 });
    const quote = await call(quoteRoute.POST, "/api/v1/orders/quote", {
      method: "POST",
      body: { items: [{ variantId: variant.id, quantity: 2 }], orderDiscount: { type: "FIXED", value: 20_000 } },
    });
    expect(quote.status).toBe(200);
    expect(dataOf<OrderQuoteDto>(quote)).toMatchObject({
      itemsSubtotal: 240_000,
      orderDiscountAmount: 20_000,
      shippingCharge: 4_000,
      grandTotal: 224_000,
      warnings: [{ code: "INSUFFICIENT_STOCK", variantId: variant.id, requested: 2, available: 1 }],
    });

    const invalid = await call(quoteRoute.POST, "/api/v1/orders/quote", {
      method: "POST",
      body: { items: [{ variantId: variant.id, quantity: 0 }] },
    });
    expect(invalid.status).toBe(400);
    expect(errorOf(invalid).details?.issues?.[0]?.path).toBe("items.0.quantity");
    const unknown = await call(quoteRoute.POST, "/api/v1/orders/quote", {
      method: "POST",
      body: { items: [{ variantId: UNKNOWN_ID, quantity: 1 }] },
    });
    expect(unknown.status).toBe(400);
    expect(errorOf(unknown).details?.issues).toEqual([
      { path: "items.0.variantId", message: "This item no longer exists." },
    ]);
    expect(await db.order.count()).toBe(0);
  });

  it("lists, reads and edits orders", async () => {
    const { payload } = await orderPayload();
    const order = await createViaApi(payload, "order-key-list");

    const list = await call(
      ordersRoute.GET,
      `/api/v1/orders?status=PENDING&search=${encodeURIComponent(order.orderNumber)}&page=1&pageSize=10`,
    );
    expect(list.status).toBe(200);
    expect(list.json.meta).toEqual({ page: 1, pageSize: 10, total: 1, totalPages: 1 });
    expect(dataOf<OrderListRowDto[]>(list).map((row) => row.id)).toEqual([order.id]);
    const badFilter = await call(ordersRoute.GET, "/api/v1/orders?from=2026-11-30&to=2026-11-01");
    expect(badFilter.status).toBe(400);

    const detail = await call(orderRoute.GET, `/api/v1/orders/${order.id}`, { params: { id: order.id } });
    expect(detail.status).toBe(200);
    expect(dataOf<OrderDetailDto>(detail)).toEqual(order);
    expect((await call(orderRoute.GET, `/api/v1/orders/${UNKNOWN_ID}`, { params: { id: UNKNOWN_ID } })).status).toBe(
      404,
    );
    expect((await call(orderRoute.GET, "/api/v1/orders/abc", { params: { id: "abc" } })).status).toBe(400);

    const patched = await call(orderRoute.PATCH, `/api/v1/orders/${order.id}`, {
      method: "PATCH",
      body: { items: [{ variantId: payload.items[0]!.variantId, quantity: 3 }], internalNotes: "Upsold one more" },
      params: { id: order.id },
    });
    expect(patched.status).toBe(200);
    expect(dataOf<OrderDetailDto>(patched)).toMatchObject({ grandTotal: 300_000, internalNotes: "Upsold one more" });

    await call(statusRoute.POST, `/api/v1/orders/${order.id}/status`, {
      method: "POST",
      body: { status: "CONFIRMED" },
      params: { id: order.id },
      key: "status-key-edit",
    });
    const blocked = await call(orderRoute.PATCH, `/api/v1/orders/${order.id}`, {
      method: "PATCH",
      body: { items: [{ variantId: payload.items[0]!.variantId, quantity: 1 }] },
      params: { id: order.id },
    });
    expect(blocked.status).toBe(422);
    expect(errorOf(blocked)).toMatchObject({ code: "BUSINESS_RULE_VIOLATION", details: { fields: ["items"] } });
    const empty = await call(orderRoute.PATCH, `/api/v1/orders/${order.id}`, {
      method: "PATCH",
      body: {},
      params: { id: order.id },
    });
    expect(empty.status).toBe(400);
  });

  it("records, receives and cancels returns", async () => {
    const { payload } = await orderPayload(5, 2);
    const order = await createViaApi({ ...payload, confirm: true }, "order-key-returns");
    await call(statusRoute.POST, `/api/v1/orders/${order.id}/status`, {
      method: "POST",
      body: { status: "DELIVERED" },
      params: { id: order.id },
      key: "status-key-deliver",
    });
    const itemId = order.items[0]!.id;
    const returnsPath = `/api/v1/orders/${order.id}/returns`;
    const body = { type: "CUSTOMER_RETURN", reason: "Colour differs", items: [{ orderItemId: itemId, quantity: 1 }] };

    const noKey = await call(returnsRoute.POST, returnsPath, { method: "POST", body, params: { id: order.id } });
    expect(noKey.status).toBe(400);
    expect(errorOf(noKey).code).toBe("IDEMPOTENCY_KEY_REQUIRED");

    const created = await call(returnsRoute.POST, returnsPath, {
      method: "POST",
      body,
      params: { id: order.id },
      key: "return-key-01",
    });
    expect(created.status).toBe(201);
    const first = dataOf<OrderReturnResultDto>(created);
    expect(first).toMatchObject({ status: "REQUESTED", orderStatus: "DELIVERED" });
    const replayed = await call(returnsRoute.POST, returnsPath, {
      method: "POST",
      body,
      params: { id: order.id },
      key: "return-key-01",
    });
    expect(replayed.headers.get("idempotent-replayed")).toBe("true");

    const receivePath = `${returnsPath}/${first.id}/receive`;
    const receiveParams = { id: order.id, returnId: first.id };
    const received = await call(receiveRoute.POST, receivePath, {
      method: "POST",
      body: { items: [{ orderItemId: itemId, restockedQuantity: 1, damagedQuantity: 0 }] },
      params: receiveParams,
      key: "receive-key-01",
    });
    expect(received.status).toBe(200);
    expect(dataOf<OrderReturnResultDto>(received)).toMatchObject({ status: "RECEIVED", orderStatus: "DELIVERED" });
    const twice = await call(receiveRoute.POST, receivePath, {
      method: "POST",
      body: { items: [{ orderItemId: itemId, restockedQuantity: 1, damagedQuantity: 0 }] },
      params: receiveParams,
      key: "receive-key-02",
    });
    expect(twice.status).toBe(409);
    expect(errorOf(twice).code).toBe("INVALID_STATE_TRANSITION");

    const overReturn = await call(returnsRoute.POST, returnsPath, {
      method: "POST",
      body: { ...body, items: [{ orderItemId: itemId, quantity: 2 }] },
      params: { id: order.id },
      key: "return-key-02",
    });
    expect(overReturn.status).toBe(422);
    expect(errorOf(overReturn).code).toBe("BUSINESS_RULE_VIOLATION");

    const second = dataOf<OrderReturnResultDto>(
      await call(returnsRoute.POST, returnsPath, {
        method: "POST",
        body,
        params: { id: order.id },
        key: "return-key-03",
      }),
    );
    const cancelPath = `${returnsPath}/${second.id}/cancel`;
    const cancelled = await call(cancelReturnRoute.POST, cancelPath, {
      method: "POST",
      body: { reason: "Customer kept it" },
      params: { id: order.id, returnId: second.id },
    });
    expect(cancelled.status).toBe(200);
    expect(dataOf<OrderReturnResultDto>(cancelled)).toMatchObject({ status: "CANCELLED", orderStatus: "DELIVERED" });
    const noReason = await call(cancelReturnRoute.POST, cancelPath, {
      method: "POST",
      body: {},
      params: { id: order.id, returnId: second.id },
    });
    expect(noReason.status).toBe(400);
    const unknownReturn = await call(cancelReturnRoute.POST, `${returnsPath}/${UNKNOWN_ID}/cancel`, {
      method: "POST",
      body: { reason: "Not there" },
      params: { id: order.id, returnId: UNKNOWN_ID },
    });
    expect(unknownReturn.status).toBe(404);
  });
});
