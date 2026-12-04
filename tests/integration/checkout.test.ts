import { randomUUID } from "node:crypto";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as payRoute } from "@/app/api/customer/orders/[id]/pay/route";
import { POST as verifyRoute } from "@/app/api/customer/orders/[id]/pay/verify/route";
import { GET as orderRoute } from "@/app/api/customer/orders/[id]/route";
import { POST as placeRoute } from "@/app/api/customer/orders/route";
import { POST as webhookRoute } from "@/app/api/webhooks/razorpay/route";
import { resetEnvCache } from "@/config/env";
import { resetCustomerAuthForTesting } from "@/modules/customer-accounts/customer-auth";
import { db } from "@/lib/db";
import { type EmailTransport, setEmailTransportForTesting } from "@/lib/email/mailer";
import {
  expireUnpaidOrders,
  PaymentNotCapturedYetError,
  settleCheckoutPayments,
} from "@/modules/checkout/checkout-payments.service";
import {
  fileOrderRequest,
  processDueOrderRequests,
  waitForOrderRequest,
} from "@/modules/checkout/order-requests.service";
import { listOrdersQuerySchema } from "@/modules/orders/orders.schemas";
import { getOrder, listOrders, markPhoneChecked, transitionOrder } from "@/modules/orders/orders.service";
import { CHECKOUT_VERIFIED_EVENT } from "@/modules/razorpay/razorpay.rules";
import { processDueWebhookEvents, storeWebhookEvent } from "@/modules/webhooks/webhook-events.service";

import { adminContext, idempotency } from "../helpers/context";
import {
  customerRequest,
  idParams,
  nextClientIp,
  noParams,
  type SignedInCustomer,
  signedInCustomer,
} from "../helpers/customer-session";
import { ensureSettings, makeProduct } from "../helpers/factories";
import { type FakeRazorpay, signWebhook, startFakeRazorpay, webhookBody } from "../helpers/fake-razorpay";
import { statusChange } from "../helpers/orders-helpers";

/**
 * Website checkout (storefront step 6) through the real routes: the shop app files the order, the
 * admin app's code (run in this process, as with one app for both) places it; online payments go
 * through a fake Razorpay (orders, payments, signatures, refunds).
 */

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => null,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

const KEYS = { keyId: "rzp_test_CheckoutKey123456", keySecret: "checkout-key-secret-for-tests" };
const WEBHOOK_SECRET = "checkout-webhook-secret-".repeat(2);
let fake: FakeRazorpay;
let counter = 0;

const transport: EmailTransport = {
  send: async () => ({ messageId: `<checkout-${randomUUID()}@example.test>` }),
  describe: () => ({ from: "Silk Corner <shop@example.test>", host: "smtp.example.test" }),
};

function useRazorpay(on: boolean) {
  Object.assign(process.env, {
    RAZORPAY_KEY_ID: on ? KEYS.keyId : "",
    RAZORPAY_KEY_SECRET: on ? KEYS.keySecret : "",
    RAZORPAY_WEBHOOK_SECRET: on ? WEBHOOK_SECRET : "",
    RAZORPAY_API_URL: fake.url,
    RAZORPAY_HTTP_TIMEOUT_MS: "3000",
  });
  resetEnvCache();
}

beforeAll(async () => {
  fake = await startFakeRazorpay(KEYS);
  useRazorpay(true);
});

afterAll(async () => {
  useRazorpay(false);
  delete process.env.RAZORPAY_API_URL;
  delete process.env.RAZORPAY_HTTP_TIMEOUT_MS;
  resetEnvCache();
  await fake.close();
});

beforeEach(async () => {
  await ensureSettings({ shopName: "Silk Corner", codEnabled: true, codFee: 3_900, defaultShippingCharge: 10_000 });
  setEmailTransportForTesting(transport);
  fake.reset();
  nextClientIp();
});

afterEach(() => {
  setEmailTransportForTesting(null);
  process.env.APP_SURFACE = "all";
  resetEnvCache();
});

// ───────────── Helpers ─────────────

async function customer(): Promise<SignedInCustomer> {
  counter += 1;
  return signedInCustomer(`buyer${counter}-${randomUUID().slice(0, 6)}@example.test`);
}

/** A saree on the website: ₹1,500 (MRP ₹2,000) with `stock` pieces. */
async function saree(stock = 5, options: { status?: "ACTIVE" | "INACTIVE" } = {}) {
  const { variant } = await makeProduct({ stock, sellingPrice: 150_000, mrp: 200_000, costPrice: 60_000, ...options });
  return variant.id;
}

interface PlaceBody {
  items: { variantId: string; quantity: number }[];
  paymentMode?: "COD" | "PREPAID";
  addressId?: string;
  customerNotes?: string;
}

async function place(
  who: SignedInCustomer,
  body: PlaceBody,
  key: string = randomUUID(),
  headers: Record<string, string> = {},
) {
  const response = await placeRoute(
    customerRequest("POST", "/api/customer/orders", {
      cookie: who.cookie,
      headers: { "idempotency-key": key, ...headers },
      body: { addressId: who.addressId, paymentMode: "COD", ...body },
    }),
    noParams,
  );
  const json = (await response.json()) as {
    data?: {
      order: {
        id: string;
        orderNumber: string;
        status: string;
        totals: Record<string, number>;
        paymentDueAt: string | null;
      };
      payment: { razorpayOrderId: string; keyId: string; amount: number; dueAt: string } | null;
    };
    error?: { code: string; message: string; details?: { items?: { problem: string }[]; reason?: string } };
  };
  return { response, json };
}

async function reserved(variantId: string) {
  const row = await db.inventory.findUniqueOrThrow({ where: { variantId }, select: { reservedQuantity: true } });
  return row.reservedQuantity;
}

async function emailTypes(orderId: string) {
  const rows = await db.emailMessage.findMany({
    where: { orderId },
    select: { type: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.type);
}

async function verify(who: SignedInCustomer, orderId: string, body: Record<string, string>) {
  return verifyRoute(
    customerRequest("POST", `/api/customer/orders/${orderId}/pay/verify`, { cookie: who.cookie, body }),
    idParams(orderId),
  );
}

async function sendWebhook(event: string, entities: Parameters<typeof webhookBody>[1]) {
  const body = webhookBody(event, entities);
  const response = await webhookRoute(
    customerRequest("POST", "/api/webhooks/razorpay", {
      body: JSON.parse(body),
      headers: {
        "x-razorpay-signature": signWebhook(body, WEBHOOK_SECRET),
        "x-razorpay-event-id": `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      },
    }),
    noParams,
  );
  expect(response.status).toBe(200);
  await processDueWebhookEvents();
}

const defaultList = () => listOrdersQuerySchema.parse({});

// ───────────── Cash on delivery ─────────────

describe("cash on delivery", () => {
  it("is confirmed at once, holds the stock, and waits for the owner's phone check before packing", async () => {
    const who = await customer();
    const variantId = await saree(5);
    const { response, json } = await place(who, { items: [{ variantId, quantity: 2 }] });
    expect(response.status).toBe(201);
    const order = json.data!.order;
    expect(order.status).toBe("CONFIRMED");
    expect(json.data!.payment).toBeNull();
    expect(order.totals).toMatchObject({ items: 300_000, delivery: 10_000, codFee: 3_900, total: 313_900 });
    expect(await reserved(variantId)).toBe(2);
    expect(await emailTypes(order.id)).toEqual(["ORDER_CONFIRMED"]);
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: order.id, action: "order.placed_online" } });
    expect(audit).toMatchObject({ customerId: who.customerId, adminId: null });

    const ctx = await adminContext();
    expect((await getOrder(order.id)).phoneCheck).toEqual({ checkedAt: null });
    // Until the call, the order page offers only cancelling.
    expect((await getOrder(order.id)).allowedTransitions).toEqual(["CANCELLED"]);
    expect((await listOrders(defaultList())).data.find((row) => row.id === order.id)?.phoneCheckPending).toBe(true);
    await expect(
      transitionOrder(order.id, statusChange("PACKED"), ctx, { idempotency: idempotency("orders.status") }),
    ).rejects.toThrow(/Call Asha Rao on \+919876543210/);

    const checked = await markPhoneChecked(order.id, ctx);
    expect(checked.phoneCheck?.checkedAt).not.toBeNull();
    expect(checked.allowedTransitions).toEqual(["PACKED", "SHIPPED", "DELIVERED", "CANCELLED"]);
    const packed = await transitionOrder(order.id, statusChange("PACKED"), ctx, {
      idempotency: idempotency("orders.status"),
    });
    expect(packed.data.status).toBe("PACKED");
  });

  it("follows the shop rules: switched off, over the total, or too many open COD orders", async () => {
    const who = await customer();
    const variantId = await saree(9);
    await db.businessSettings.update({ where: { id: 1 }, data: { codEnabled: false } });
    const off = await place(who, { items: [{ variantId, quantity: 1 }] });
    expect(off.response.status).toBe(422);
    expect(off.json.error?.message).toMatch(/not offered/);

    await db.businessSettings.update({ where: { id: 1 }, data: { codEnabled: true, codMaxOrderTotal: 200_000 } });
    const over = await place(who, { items: [{ variantId, quantity: 2 }] });
    expect(over.json.error?.message).toMatch(/orders up to ₹2,000/);

    await db.businessSettings.update({ where: { id: 1 }, data: { codMaxOrderTotal: 1_000_000, codMaxOpenOrders: 1 } });
    expect((await place(who, { items: [{ variantId, quantity: 1 }] })).response.status).toBe(201);
    const second = await place(who, { items: [{ variantId, quantity: 1 }] });
    expect(second.response.status).toBe(422);
    expect(second.json.error?.details?.reason).toBe("COD_NOT_AVAILABLE");
    expect(await db.order.count()).toBe(1);
  });

  it("answers the same order for the same key, and refuses the key with another order", async () => {
    const who = await customer();
    const variantId = await saree(5);
    const key = randomUUID();
    const first = await place(who, { items: [{ variantId, quantity: 1 }] }, key);
    const again = await place(who, { items: [{ variantId, quantity: 1 }] }, key);
    expect(again.response.status).toBe(201);
    expect(again.response.headers.get("idempotent-replayed")).toBe("true");
    expect(again.json.data!.order.id).toBe(first.json.data!.order.id);
    expect(await db.order.count()).toBe(1);
    expect(await reserved(variantId)).toBe(1);

    const other = await place(who, { items: [{ variantId, quantity: 2 }] }, key);
    expect(other.response.status).toBe(422);
    expect(other.json.error?.code).toBe("IDEMPOTENCY_KEY_REUSED");
  });

  it("never orders what the website does not sell, and says which items without counts", async () => {
    const who = await customer();
    const hidden = await saree(5, { status: "INACTIVE" });
    const soldOut = await saree(0);
    const short = await saree(1);
    const { response, json } = await place(who, {
      items: [
        { variantId: hidden, quantity: 1 },
        { variantId: soldOut, quantity: 1 },
        { variantId: short, quantity: 2 },
      ],
    });
    expect(response.status).toBe(422);
    expect(json.error?.details?.items?.map((item) => item.problem)).toEqual([
      "UNAVAILABLE",
      "SOLD_OUT",
      "NOT_ENOUGH_STOCK",
    ]);
    expect(JSON.stringify(json.error)).not.toMatch(/available \d|only \d|\d+ left/i);
    expect(await db.order.count()).toBe(0);
    expect(await reserved(short)).toBe(0);

    const stranger = await customer();
    const foreign = await place(who, { items: [{ variantId: short, quantity: 1 }], addressId: stranger.addressId });
    expect(foreign.response.status).toBe(422);
    expect(foreign.json.error?.message).toMatch(/saved addresses/);
  });

  it("says when nothing was ordered for certain, so the page asks again under a new key", async () => {
    const who = await customer();
    const paused = await saree(5, { status: "INACTIVE" });
    const key = randomUUID();
    const refused = await place(who, { items: [{ variantId: paused, quantity: 1 }] }, key);
    expect(refused.response.status).toBe(422);
    expect(refused.json.error?.details).toMatchObject({ orderPlaced: false });
    expect(refused.json.error?.details?.items?.[0]?.problem).toBe("UNAVAILABLE");

    // Back on sale: the same key only brings back the stored answer; a new key places the order.
    const { productId } = await db.productVariant.findUniqueOrThrow({
      where: { id: paused },
      select: { productId: true },
    });
    await db.product.update({ where: { id: productId }, data: { status: "ACTIVE" } });
    const sameKey = await place(who, { items: [{ variantId: paused, quantity: 1 }] }, key);
    expect(sameKey.response.status).toBe(422);
    const newKey = await place(who, { items: [{ variantId: paused, quantity: 1 }] });
    expect(newKey.response.status).toBe(201);
    expect(await db.order.count()).toBe(1);
  });
});

describe("the bot check", () => {
  it("is asked for before every website order when it is on (each one holds stock)", async () => {
    const who = await customer();
    const variantId = await saree(5);
    const realFetch = globalThis.fetch;
    const siteverify = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://challenges.cloudflare.com/")) {
        const form = new URLSearchParams(String(init?.body ?? ""));
        return Response.json({ success: form.get("response") === "solved-token" });
      }
      return realFetch(input, init);
    });
    process.env.TURNSTILE_SECRET_KEY = "turnstile-secret-for-tests";
    process.env.TURNSTILE_SITE_KEY = "turnstile-site-key-for-tests";
    resetEnvCache();
    try {
      const missing = await place(who, { items: [{ variantId, quantity: 1 }] });
      expect(missing.response.status).toBe(400);
      expect(missing.json.error?.message).toMatch(/confirm you are a person/);
      const wrong = await place(who, { items: [{ variantId, quantity: 1 }] }, randomUUID(), {
        "x-captcha-response": "guessed",
      });
      expect(wrong.response.status).toBe(400);
      const solved = await place(who, { items: [{ variantId, quantity: 1 }] }, randomUUID(), {
        "x-captcha-response": "solved-token",
      });
      expect(solved.response.status).toBe(201);
      const unchecked = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" });
      expect(unchecked.response.status).toBe(400);
      const online = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" }, randomUUID(), {
        "x-captcha-response": "solved-token",
      });
      expect(online.response.status).toBe(201);
      expect(await db.order.count()).toBe(2);
    } finally {
      siteverify.mockRestore();
      process.env.TURNSTILE_SECRET_KEY = "";
      process.env.TURNSTILE_SITE_KEY = "";
      resetEnvCache();
      resetCustomerAuthForTesting();
    }
  });
});

// ───────────── Online payment ─────────────

describe("online payment", () => {
  it("holds the stock while the customer pays, and confirms the order once the payment is verified", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const { response, json } = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" });
    expect(response.status).toBe(201);
    const { order, payment } = json.data!;
    expect(order.status).toBe("AWAITING_PAYMENT");
    expect(order.totals.total).toBe(160_000);
    expect(payment).toMatchObject({ keyId: KEYS.keyId, amount: 160_000 });
    const remote = fake.orders.get(payment!.razorpayOrderId)!;
    expect(remote).toMatchObject({ amount: 160_000, receipt: order.orderNumber, currency: "INR" });
    expect(new Date(payment!.dueAt).getTime() - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(await reserved(variantId)).toBe(1);
    expect(await emailTypes(order.id)).toEqual([]);
    // Not an order to work on yet: hidden from the admin's list unless asked for.
    expect((await listOrders(defaultList())).data.map((row) => row.id)).not.toContain(order.id);
    const awaiting = await listOrders(listOrdersQuerySchema.parse({ status: "AWAITING_PAYMENT" }));
    expect(awaiting.data.map((row) => row.id)).toContain(order.id);

    const paid = fake.payOrder(payment!.razorpayOrderId);
    const verified = await verify(who, order.id, {
      razorpayOrderId: payment!.razorpayOrderId,
      razorpayPaymentId: paid.payment.id,
      razorpaySignature: paid.signature,
    });
    expect(verified.status).toBe(200);
    expect(((await verified.json()) as { data: { status: string; paymentStatus: string } }).data).toMatchObject({
      status: "CONFIRMED",
      paymentStatus: "PAID",
    });
    const recorded = await db.payment.findFirstOrThrow({ where: { orderId: order.id } });
    expect(recorded).toMatchObject({
      method: "RAZORPAY",
      transactionReference: paid.payment.id,
      gatewayOrderId: payment!.razorpayOrderId,
      paymentLinkId: null,
    });
    expect(await emailTypes(order.id)).toEqual(["ORDER_CONFIRMED", "PAYMENT_RECEIVED"]);
    expect(await reserved(variantId)).toBe(1);

    // The same success data again changes nothing.
    await verify(who, order.id, {
      razorpayOrderId: payment!.razorpayOrderId,
      razorpayPaymentId: paid.payment.id,
      razorpaySignature: paid.signature,
    });
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);
  });

  it("refuses a wrong signature, another order's payment, and another customer", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    const paid = fake.payOrder(placed.payment!.razorpayOrderId);
    const base = { razorpayOrderId: placed.payment!.razorpayOrderId, razorpayPaymentId: paid.payment.id };
    expect((await verify(who, placed.order.id, { ...base, razorpaySignature: "0".repeat(64) })).status).toBe(400);
    expect(
      (
        await verify(who, placed.order.id, {
          ...base,
          razorpayOrderId: "order_SomeoneElse1",
          razorpaySignature: paid.signature,
        })
      ).status,
    ).toBe(400);
    const stranger = await customer();
    expect((await verify(stranger, placed.order.id, { ...base, razorpaySignature: paid.signature })).status).toBe(404);
    expect(
      (
        await orderRoute(
          customerRequest("GET", `/api/customer/orders/${placed.order.id}`, { cookie: stranger.cookie }),
          idParams(placed.order.id),
        )
      ).status,
    ).toBe(404);
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("AWAITING_PAYMENT");
  });

  it("is checked by the admin app's worker too: no Razorpay call for a payment without its signature", async () => {
    // What the shop app stores (it has no key secret, so the signature is checked here, in the admin app).
    const who = await customer();
    const variantId = await saree(3);
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    const razorpayOrderId = placed.payment!.razorpayOrderId;
    const paid = fake.payOrder(razorpayOrderId);
    const report = async (signature: string | undefined, tag: string) => {
      await storeWebhookEvent({
        provider: "RAZORPAY",
        eventId: `checkout-${paid.payment.id}-${tag}`,
        eventType: CHECKOUT_VERIFIED_EVENT,
        payload: { orderId: razorpayOrderId, paymentId: paid.payment.id, ...(signature ? { signature } : {}) },
      });
      await processDueWebhookEvents();
    };
    const before = fake.requests.length;
    await report("0".repeat(64), "wrong");
    await report(undefined, "none");
    expect(fake.requests).toHaveLength(before);
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("AWAITING_PAYMENT");
    await report(paid.signature, "right");
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("CONFIRMED");
  });

  it("is confirmed by Razorpay's webhook alone", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    const paid = fake.payOrder(placed.payment!.razorpayOrderId);
    await sendWebhook("order.paid", { order: fake.orders.get(placed.payment!.razorpayOrderId), payment: paid.payment });
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("CONFIRMED");
  });

  it("waits while Razorpay has only authorized the payment, then confirms it once captured", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    const razorpayOrderId = placed.payment!.razorpayOrderId;
    const paid = fake.payOrder(razorpayOrderId, { status: "authorized" });
    await expect(settleCheckoutPayments(razorpayOrderId)).rejects.toBeInstanceOf(PaymentNotCapturedYetError);
    // Past its time but authorized: kept a little longer.
    const later = new Date(Date.now() + 31 * 60_000);
    expect(await expireUnpaidOrders(later)).toMatchObject({ expired: 0, waiting: 1 });
    fake.capture(paid.payment.id);
    expect(await settleCheckoutPayments(razorpayOrderId)).toBe("PROCESSED");
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("CONFIRMED");
  });

  it("cancels an unpaid order without an email, releases the stock, and refunds a payment that comes too late", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    const razorpayOrderId = placed.payment!.razorpayOrderId;

    expect(await expireUnpaidOrders(new Date(Date.now() + 31 * 60_000))).toMatchObject({ expired: 1 });
    const expired = await db.order.findUniqueOrThrow({ where: { id: placed.order.id } });
    expect(expired).toMatchObject({ status: "CANCELLED", cancellationReason: "Not paid within 30 minutes" });
    expect(expired.paymentExpiredAt).not.toBeNull();
    expect(await reserved(variantId)).toBe(0);
    expect(await emailTypes(placed.order.id)).toEqual([]);
    expect((await listOrders(defaultList())).data.map((row) => row.id)).not.toContain(placed.order.id);
    const pay = await payRoute(
      customerRequest("POST", `/api/customer/orders/${placed.order.id}/pay`, { cookie: who.cookie }),
      idParams(placed.order.id),
    );
    expect(pay.status).toBe(422);
    const seen = await orderRoute(
      customerRequest("GET", `/api/customer/orders/${placed.order.id}`, { cookie: who.cookie }),
      idParams(placed.order.id),
    );
    expect(((await seen.json()) as { data: { paymentExpired: boolean } }).data.paymentExpired).toBe(true);

    // The customer still pays (a Checkout window left open): the money goes back by itself, and the
    // owner hears about it.
    await adminContext();
    const late = fake.payOrder(razorpayOrderId);
    await sendWebhook("order.paid", { order: fake.orders.get(razorpayOrderId), payment: late.payment });
    const recorded = await db.payment.findFirstOrThrow({ where: { orderId: placed.order.id } });
    expect(recorded.transactionReference).toBe(late.payment.id);
    const refund = await db.gatewayRefund.findFirstOrThrow({ where: { orderId: placed.order.id } });
    expect(refund).toMatchObject({ amount: 160_000, status: "PROCESSED", adminId: null });
    expect(await emailTypes(placed.order.id)).toContain("REFUND_ISSUED");
    const alert = await db.emailMessage.findFirstOrThrow({ where: { type: "SECURITY_ALERT" } });
    expect((alert.payload as { problem?: string }).problem).toBe("LATE_PAYMENT_REFUNDED");
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("CANCELLED");
  });

  it("confirms instead of cancelling when the payment came in just before the time ran out", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    fake.payOrder(placed.payment!.razorpayOrderId);
    expect(await expireUnpaidOrders(new Date(Date.now() + 31 * 60_000))).toMatchObject({ paid: 1, expired: 0 });
    expect((await db.order.findUniqueOrThrow({ where: { id: placed.order.id } })).status).toBe("CONFIRMED");
  });

  it("starts the payment again when Razorpay could not be reached at first", async () => {
    const who = await customer();
    const variantId = await saree(3);
    fake.failNext((request) => request.method === "POST" && request.path === "/v1/orders", { status: 503 });
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    expect(placed.order.status).toBe("AWAITING_PAYMENT");
    expect(placed.payment).toBeNull();
    const pay = await payRoute(
      customerRequest("POST", `/api/customer/orders/${placed.order.id}/pay`, { cookie: who.cookie }),
      idParams(placed.order.id),
    );
    expect(pay.status).toBe(200);
    const started = ((await pay.json()) as { data: { razorpayOrderId: string; amount: number } }).data;
    expect(fake.orders.get(started.razorpayOrderId)?.receipt).toBe(placed.order.orderNumber);
    expect(started.amount).toBe(160_000);
  });

  it("finds the Razorpay order whose answer was lost, instead of making a second one", async () => {
    const who = await customer();
    const variantId = await saree(3);
    fake.failNext((request) => request.method === "POST" && request.path === "/v1/orders", "lose-answer");
    const placed = (await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).json.data!;
    expect(fake.orders.size).toBe(1);
    expect(placed.payment?.razorpayOrderId).toBe([...fake.orders.keys()][0]);
  });

  it("pauses online payment for a day after three online orders in a row ran out of time", async () => {
    const who = await customer();
    const variantId = await saree(9);
    for (let round = 0; round < 3; round += 1) {
      const placed = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" });
      expect(placed.response.status).toBe(201);
      expect(await expireUnpaidOrders(new Date(Date.now() + 31 * 60_000))).toMatchObject({ expired: 1 });
    }
    const paused = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" });
    expect(paused.response.status).toBe(422);
    expect(paused.json.error?.details?.reason).toBe("UNPAID_COOLDOWN");
    // Cash on delivery stays open (with its own limits).
    expect((await place(who, { items: [{ variantId, quantity: 1 }] })).response.status).toBe(201);
  });

  it("allows only so many unpaid orders, and none without Razorpay keys", async () => {
    const who = await customer();
    const variantId = await saree(5);
    await db.businessSettings.update({ where: { id: 1 }, data: { unpaidMaxOpenOrders: 1 } });
    expect((await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" })).response.status).toBe(
      201,
    );
    const second = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" });
    expect(second.response.status).toBe(422);
    expect(second.json.error?.details?.reason).toBe("TOO_MANY_UNPAID");

    useRazorpay(false);
    try {
      const off = await place(who, { items: [{ variantId, quantity: 1 }], paymentMode: "PREPAID" });
      expect(off.response.status).toBe(422);
      expect(off.json.error?.details?.reason).toBe("ONLINE_PAYMENT_OFF");
    } finally {
      useRazorpay(true);
    }
  });
});

// ───────────── Order requests ─────────────

describe("order requests", () => {
  it("are given up when the admin app does not start them in time, and never carried out later", async () => {
    const who = await customer();
    const variantId = await saree(3);
    process.env.APP_SURFACE = "store";
    resetEnvCache();
    const account = await db.customerUser.findUniqueOrThrow({ where: { email: who.email }, select: { id: true } });
    const filed = await fileOrderRequest({
      kind: "PLACE",
      accountId: account.id,
      customerId: who.customerId,
      idempotencyKey: randomUUID(),
      requestHash: "a".repeat(64),
      payload: { items: [{ variantId, quantity: 1 }], addressId: who.addressId, paymentMode: "COD" },
    });
    await expect(waitForOrderRequest(filed.id, { pollMs: 20, waitMs: 200, extraWaitMs: 200 })).rejects.toThrow(
      /could not place your order/,
    );
    process.env.APP_SURFACE = "all";
    resetEnvCache();
    await processDueOrderRequests();
    expect((await db.orderRequest.findUniqueOrThrow({ where: { id: filed.id } })).status).toBe("ABANDONED");
    expect(await db.order.count()).toBe(0);
  });

  it("only ever come from the account linked to the customer, about the customer's own orders", async () => {
    const who = await customer();
    const stranger = await customer();
    const account = await db.customerUser.findUniqueOrThrow({ where: { email: who.email }, select: { id: true } });
    await expect(
      db.orderRequest.create({
        data: {
          kind: "PLACE",
          accountId: account.id,
          customerId: stranger.customerId,
          idempotencyKey: randomUUID(),
          requestHash: "b".repeat(64),
          payload: {},
        },
      }),
    ).rejects.toThrow(/account linked to its customer/);
  });
});
