import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postRazorpayRefund } from "@/app/api/v1/payments/[paymentId]/razorpay-refunds/route";
import { POST as postWebhook } from "@/app/api/webhooks/razorpay/route";
import { resetEnvCache } from "@/config/env";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import { generateTotpSecret, totpCode, totpStep } from "@/lib/auth/totp";
import { db, withTransaction } from "@/lib/db";
import { type EmailTransport, setEmailTransportForTesting } from "@/lib/email/mailer";
import { hashPassword } from "@/modules/auth/password";
import { sealTotpSecret } from "@/modules/auth/second-factor";
import { updateOrderSchema, type UpdateOrderInput } from "@/modules/orders/orders.schemas";
import { transitionOrder, updateOrder } from "@/modules/orders/orders.service";
import { recomputeOrderPaymentsTx } from "@/modules/payments/payments.core";
import { getOrderPayments, recordPayment, recordRefund, voidPayment } from "@/modules/payments/payments.service";
import { refundThroughRazorpay } from "@/modules/razorpay/gateway-refunds.service";
import {
  cancelOrderPaymentLink,
  createOrderPaymentLink,
  refreshPaymentLink,
} from "@/modules/razorpay/payment-links.service";
import { runRazorpaySweep } from "@/modules/razorpay/razorpay.worker";
import { processDueWebhookEvents, removeOldWebhookEvents } from "@/modules/webhooks/webhook-events.service";

import { adminContext, createTestAdmin, idempotency } from "../helpers/context";
import { ensureSettings, makeCustomer, makeOrder, makeProduct } from "../helpers/factories";
import {
  type FakeRazorpay,
  type RecordedRequest,
  signWebhook,
  startFakeRazorpay,
  webhookBody,
} from "../helpers/fake-razorpay";
import { statusChange } from "../helpers/orders-helpers";
import { paymentInput, refundInput } from "../helpers/payments-fixtures";

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: vi.fn(),
  requireAdminPage: vi.fn(),
}));

const BASE = "http://localhost:3000";
const KEYS = { keyId: "rzp_test_FakeKey12345678", keySecret: "fake-key-secret-for-tests" };
const WEBHOOK_SECRET = "webhook-secret-".repeat(3);
const PASSWORD = "correct horse battery staple";
const noParams = { params: Promise.resolve({}) };

let fake: FakeRazorpay;

const transport: EmailTransport = {
  send: async () => ({ messageId: `test-${randomUUID()}` }),
  describe: () => ({ from: "My Saree Shop <shop@example.test>", host: "smtp.example.test" }),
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
  await ensureSettings();
  const admin = await createTestAdmin({ passwordHash: await hashPassword(PASSWORD) });
  vi.mocked(getCurrentAdmin).mockResolvedValue({ id: admin.id, name: admin.name, email: admin.email });
  setEmailTransportForTesting(transport);
  fake.requests.length = 0;
});

afterEach(() => {
  setEmailTransportForTesting(null);
});

// ───────────── Helpers ─────────────

/** A pending prepaid order for one ₹1,500 saree, whose customer has an email address. */
async function prepaidOrder(options: { paymentMode?: "PREPAID" | "COD" } = {}) {
  const { variant } = await makeProduct({ stock: 10, sellingPrice: 150_000, mrp: 200_000, costPrice: 60_000 });
  const customer = await makeCustomer({ email: "priya@example.test" });
  return makeOrder({
    customerId: customer.id,
    lines: [{ variantId: variant.id, quantity: 1 }],
    paymentMode: options.paymentMode ?? "PREPAID",
  });
}

async function makeLink(orderId: string) {
  return (
    await createOrderPaymentLink(orderId, await adminContext(), { idempotency: idempotency("payment-links.create") })
  ).data;
}

const isLinkCreate = (request: RecordedRequest) => request.method === "POST" && request.path === "/v1/payment_links";
const isRefundCreate = (request: RecordedRequest) => request.method === "POST" && request.path.endsWith("/refund");

function webhookRequest(body: string, options: { signature?: string | null; eventId?: string } = {}) {
  const headers: Record<string, string> = {
    "content-type": "application/json",
    "x-razorpay-event-id": options.eventId ?? `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
  };
  const signature = options.signature === undefined ? signWebhook(body, WEBHOOK_SECRET) : options.signature;
  if (signature) headers["x-razorpay-signature"] = signature;
  return new NextRequest(new URL("/api/webhooks/razorpay", BASE), { method: "POST", headers, body });
}

/** A stored Razorpay event, by the event id Razorpay sent (kept in its payload; the key is the body's hash). */
function storedEvent(razorpayEventId: string) {
  return db.webhookEvent.findFirstOrThrow({
    where: { payload: { path: ["razorpayEventId"], equals: razorpayEventId } },
  });
}

async function deliver(body: string, options: { signature?: string | null; eventId?: string } = {}) {
  const response = await postWebhook(webhookRequest(body, options), noParams);
  return { status: response.status, json: (await response.json()) as unknown };
}

/** A link paid at Razorpay and recorded here through its webhook; returns the payment record. */
async function paidRazorpayPayment(orderId: string) {
  const link = await makeLink(orderId);
  const payment = fake.payLink(link.razorpayLinkId!);
  await deliver(webhookBody("payment_link.paid", { payment_link: fake.links.get(link.razorpayLinkId!)!, payment }));
  await processDueWebhookEvents();
  return db.payment.findFirstOrThrow({ where: { orderId, method: "RAZORPAY" } });
}

function refundRequest(amount: number, proof: { password?: string; code?: string }, reason = "Customer returned it") {
  return { amount, reason, ...proof };
}

async function alertsOf(kind: string) {
  const rows = await db.emailMessage.findMany({ where: { type: "SECURITY_ALERT" }, orderBy: { createdAt: "asc" } });
  return rows.map((row) => row.payload as Record<string, unknown>).filter((payload) => payload.kind === kind);
}

function edit(orderId: string, input: UpdateOrderInput) {
  return adminContext().then((ctx) => updateOrder(orderId, updateOrderSchema.parse(input), ctx));
}

// ───────────── Payment links ─────────────

describe("payment links", () => {
  it("makes one link for the balance due per Idempotency-Key, and the order shows it", async () => {
    const order = await prepaidOrder();
    const ctx = await adminContext();
    const key = idempotency("payment-links.create");
    const first = await createOrderPaymentLink(order.id, ctx, { idempotency: key });
    expect(first.data).toMatchObject({
      status: "ACTIVE",
      amount: order.grandTotal,
      referenceId: `${order.orderNumber}-L1`,
      isOpen: true,
    });
    expect(first.data.shortUrl).toMatch(/^https:\/\/rzp\.io\//);

    const again = await createOrderPaymentLink(order.id, ctx, { idempotency: key });
    expect(again).toMatchObject({ replayed: true, data: { id: first.data.id } });

    const creates = fake.requests.filter(isLinkCreate);
    expect(creates).toHaveLength(1);
    expect(creates[0]!.headers.authorization).toBe(
      `Basic ${Buffer.from(`${KEYS.keyId}:${KEYS.keySecret}`).toString("base64")}`,
    );
    const sent = creates[0]!.body as Record<string, unknown> & { expire_by: number };
    expect(sent).toMatchObject({
      amount: order.grandTotal,
      currency: "INR",
      accept_partial: false,
      reference_id: `${order.orderNumber}-L1`,
      notify: { sms: false, email: false },
      reminder_enable: false,
      customer: { name: order.customerName, contact: order.customerPhone, email: "priya@example.test" },
      notes: { order_number: order.orderNumber, payment_link_id: first.data.id },
    });
    expect(sent.expire_by * 1000 - Date.now()).toBeGreaterThan(6.9 * 24 * 3_600_000);

    const overview = await getOrderPayments(order.id);
    expect(overview.paymentLinks.map((link) => link.id)).toEqual([first.data.id]);
    expect(overview.razorpay).toEqual({ configured: true, mode: "test" });
    expect(await db.auditLog.count({ where: { action: "payment_link.created", entityId: first.data.id } })).toBe(1);
  });

  it("refuses a second open link, cash on delivery and paid orders, and a shop without Razorpay keys", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    await makeLink(order.id);
    await expect(createOrderPaymentLink(order.id, ctx)).rejects.toThrow("already has a payment link");

    const cod = await prepaidOrder({ paymentMode: "COD" });
    await expect(createOrderPaymentLink(cod.id, ctx)).rejects.toThrow("courier collects cash on delivery");

    const paid = await prepaidOrder();
    await recordPayment(paymentInput(paid.id, { amount: paid.grandTotal }), ctx);
    await expect(createOrderPaymentLink(paid.id, ctx)).rejects.toThrow("Nothing is due");

    useRazorpay(false);
    try {
      await expect(createOrderPaymentLink(paid.id, ctx)).rejects.toThrow("not set up yet");
      expect((await getOrderPayments(paid.id)).razorpay).toEqual({ configured: false, mode: null });
    } finally {
      useRazorpay(true);
    }
  });

  it("finds a link Razorpay made when its answer was lost", async () => {
    const order = await prepaidOrder();
    fake.failNext(isLinkCreate, "lose-answer");
    const link = await makeLink(order.id);
    expect(link.status).toBe("ACTIVE");
    expect(fake.requests.filter(isLinkCreate)).toHaveLength(1);
    expect(fake.requests.some((request) => request.path.startsWith("/v1/payment_links?reference_id="))).toBe(true);
    expect([...fake.links.values()].filter((remote) => remote.reference_id === link.referenceId)).toHaveLength(1);
  });

  it("leaves an unanswered link to the background check, and no second link meanwhile", async () => {
    const order = await prepaidOrder();
    fake.failNext(isLinkCreate, { status: 503 });
    await expect(makeLink(order.id)).rejects.toThrow("did not answer");
    const row = await db.paymentLink.findFirstOrThrow({ where: { orderId: order.id } });
    expect(row).toMatchObject({ status: "CREATING", openOrderId: order.id });
    await expect(makeLink(order.id)).rejects.toThrow("already has a payment link");

    const summary = await runRazorpaySweep(new Date(Date.now() + 3 * 60_000));
    expect(summary.linksSettled).toBe(1);
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ status: "ACTIVE" });
  });

  it("marks a link Razorpay refused as failed with its reason, and lets a new one be made", async () => {
    const order = await prepaidOrder();
    fake.failNext(isLinkCreate, {
      status: 400,
      body: { error: { code: "BAD_REQUEST_ERROR", description: "customer name is a mandatory field." } },
    });
    const ctx = await adminContext();
    const key = idempotency("payment-links.create");
    const refusal = "Razorpay refused to create the payment link: customer name is a mandatory field.";
    await expect(createOrderPaymentLink(order.id, ctx, { idempotency: key })).rejects.toThrow(refusal);
    expect(await db.paymentLink.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({
      status: "FAILED",
      openOrderId: null,
      failureReason: "customer name is a mandatory field.",
    });
    // The same request again gets the same answer, without asking Razorpay again.
    await expect(createOrderPaymentLink(order.id, ctx, { idempotency: key })).rejects.toThrow(refusal);
    expect(fake.requests.filter(isLinkCreate)).toHaveLength(1);
    expect(await makeLink(order.id)).toMatchObject({ status: "ACTIVE", referenceId: `${order.orderNumber}-L2` });
  });

  it("cancels a link at Razorpay, and records the payment instead when the customer has just paid", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const link = await makeLink(order.id);
    expect(await cancelOrderPaymentLink(link.id, ctx)).toMatchObject({ status: "CANCELLED", isOpen: false });
    expect(fake.links.get(link.razorpayLinkId!)!.status).toBe("cancelled");
    await expect(cancelOrderPaymentLink(link.id, ctx)).rejects.toThrow("cannot be cancelled");

    const second = await makeLink(order.id);
    fake.payLink(second.razorpayLinkId!);
    await expect(cancelOrderPaymentLink(second.id, ctx)).rejects.toThrow("has just paid");
    const overview = await getOrderPayments(order.id);
    expect(overview.summary).toMatchObject({ amountPaid: order.grandTotal, balanceDue: 0, paymentStatus: "PAID" });
    expect(overview.paymentLinks.find((entry) => entry.id === second.id)?.status).toBe("PAID");
  });
});

// ───────────── Webhooks ─────────────

describe("Razorpay webhooks", () => {
  it("record a paid link once: signed, stored with ids only, and confirmed with Razorpay's API", async () => {
    const order = await prepaidOrder();
    const link = await makeLink(order.id);
    const payment = fake.payLink(link.razorpayLinkId!, { method: "upi", fee: 3_540, tax: 540 });
    const body = webhookBody("payment_link.paid", { payment_link: fake.links.get(link.razorpayLinkId!)!, payment });

    expect(await deliver(body, { eventId: "evt_paid_00000001" })).toEqual({
      status: 200,
      json: { data: { received: true, duplicate: false } },
    });
    const stored = await storedEvent("evt_paid_00000001");
    expect(stored).toMatchObject({
      provider: "RAZORPAY",
      eventType: "payment_link.paid",
      status: "PENDING",
      payload: { paymentLinkId: link.razorpayLinkId, paymentId: payment.id, orderId: payment.order_id },
    });
    expect(JSON.stringify(stored.payload)).not.toContain("priya");

    expect(await processDueWebhookEvents()).toMatchObject({ processed: 1, failed: 0 });
    const recorded = await db.payment.findFirstOrThrow({ where: { orderId: order.id } });
    expect(recorded).toMatchObject({
      method: "RAZORPAY",
      status: "SUCCEEDED",
      amount: order.grandTotal,
      transactionReference: payment.id,
      gatewayMethod: "upi",
      gatewayFee: 3_540,
      gatewayTax: 540,
      gatewayOrderId: payment.order_id,
      paymentLinkId: link.id,
    });
    expect(fake.requests.some((request) => request.path === `/v1/payments/${payment.id}`)).toBe(true);

    // The same delivery again, and another event about the same payment, change nothing.
    expect((await deliver(body, { eventId: "evt_paid_00000001" })).json).toEqual({
      data: { received: true, duplicate: true },
    });
    await deliver(webhookBody("payment.captured", { payment }), { eventId: "evt_capt_00000001" });
    expect(await processDueWebhookEvents()).toMatchObject({ processed: 1 });
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(1);

    const overview = await getOrderPayments(order.id);
    expect(overview.summary.paymentStatus).toBe("PAID");
    expect(overview.paymentLinks[0]).toMatchObject({ status: "PAID", isOpen: false });
    expect(overview.payments[0]).toMatchObject({ canVoid: false, canRefundThroughRazorpay: true });
    expect(await db.emailMessage.count({ where: { type: "PAYMENT_RECEIVED", orderId: order.id } })).toBe(1);
    expect(await db.auditLog.count({ where: { action: "payment.recorded", entityId: recorded.id } })).toBe(1);
  });

  it("refuse unsigned, wrongly signed and unready webhooks before storing anything", async () => {
    const body = webhookBody("payment_link.paid", {});
    expect((await deliver(body, { signature: null })).status).toBe(401);
    expect((await deliver(body, { signature: "0".repeat(64) })).status).toBe(401);
    expect((await deliver(body, { signature: signWebhook(body, "someone-else's-secret") })).status).toBe(401);
    expect((await deliver(`${body} `, { signature: signWebhook(body, WEBHOOK_SECRET) })).status).toBe(401);
    expect((await deliver("not json")).status).toBe(400);
    expect(await db.webhookEvent.count()).toBe(0);

    process.env.RAZORPAY_WEBHOOK_SECRET = "";
    resetEnvCache();
    try {
      expect((await deliver(body)).status).toBe(404);
    } finally {
      useRazorpay(true);
    }
  });

  it("count a signed body once whatever its event id header says, and ignore old copies", async () => {
    // The event id header is not signed: a captured body sent again under a new id is the same event.
    const body = webhookBody("payment.authorized", {});
    expect((await deliver(body, { eventId: "evt_replay_000001" })).json).toEqual({
      data: { received: true, duplicate: false },
    });
    expect((await deliver(body, { eventId: "evt_replay_000002" })).json).toEqual({
      data: { received: true, duplicate: true },
    });
    const old = JSON.stringify({
      ...(JSON.parse(webhookBody("payment.captured", {})) as object),
      created_at: Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60,
    });
    expect((await deliver(old)).json).toEqual({ data: { received: true, duplicate: true } });
    expect(await db.webhookEvent.count()).toBe(1);
  });

  it("keep events the shop does not handle, and links of other shops, as ignored", async () => {
    await deliver(webhookBody("payment.authorized", {}), { eventId: "evt_other_0000001" });
    expect(await storedEvent("evt_other_0000001")).toMatchObject({
      status: "IGNORED",
    });
    await deliver(webhookBody("payment_link.paid", { payment_link: { id: "plink_SomeoneElse01" } as never }), {
      eventId: "evt_other_0000002",
    });
    expect(await processDueWebhookEvents()).toMatchObject({ ignored: 1 });
  });

  it("are tried again while Razorpay's API is down, and given up with an alert to the owner", async () => {
    const order = await prepaidOrder();
    const link = await makeLink(order.id);
    const payment = fake.payLink(link.razorpayLinkId!);
    fake.failNext(
      (request) => request.method === "GET" && request.path === `/v1/payment_links/${link.razorpayLinkId}`,
      { status: 503 },
      100,
    );
    await deliver(webhookBody("payment_link.paid", { payment_link: fake.links.get(link.razorpayLinkId!)!, payment }), {
      eventId: "evt_down_00000001",
    });
    expect(await processDueWebhookEvents()).toMatchObject({ retrying: 1 });
    let event = await storedEvent("evt_down_00000001");
    expect(event).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(event.lastError).toContain("not available");
    expect(event.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // The last try: every earlier one used up.
    await db.webhookEvent.update({
      where: { id: event.id },
      data: { attempts: 8, nextAttemptAt: new Date(Date.now() - 1000) },
    });
    expect(await processDueWebhookEvents()).toMatchObject({ failed: 1 });
    event = await db.webhookEvent.findUniqueOrThrow({ where: { id: event.id } });
    expect(event.status).toBe("FAILED");
    expect(await alertsOf("PAYMENT_PROBLEM")).toEqual([
      expect.objectContaining({ problem: "WEBHOOK_FAILED", orderNumber: order.orderNumber }),
    ]);
    expect(await db.payment.count({ where: { orderId: order.id } })).toBe(0);
  });

  it("record a payment for a cancelled order with an alert, but never one beyond the order's total", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const link = await makeLink(order.id);
    // Cancelled behind the link's back (the orders service would refuse).
    await db.order.update({
      where: { id: order.id },
      data: { status: "CANCELLED", cancelledAt: new Date(), cancellationReason: "Test" },
    });
    fake.payLink(link.razorpayLinkId!);
    expect((await refreshPaymentLink(link.id, ctx)).status).toBe("PAID");
    expect(await db.payment.count({ where: { orderId: order.id, method: "RAZORPAY" } })).toBe(1);

    const second = await prepaidOrder();
    const secondLink = await makeLink(second.id);
    await withTransaction(async (tx) => {
      await tx.payment.create({
        data: {
          orderId: second.id,
          method: "UPI",
          status: "SUCCEEDED",
          amount: 50_000,
          transactionReference: `UTR-${randomUUID().slice(0, 8)}`,
          paidAt: new Date(),
        },
      });
      await recomputeOrderPaymentsTx(tx, second.id);
    });
    fake.payLink(secondLink.razorpayLinkId!);
    await refreshPaymentLink(secondLink.id, ctx);
    await refreshPaymentLink(secondLink.id, ctx); // checked again: still reported once
    expect(await db.payment.count({ where: { orderId: second.id, method: "RAZORPAY" } })).toBe(0);
    expect(await db.auditLog.count({ where: { action: "payment.not_recorded" } })).toBe(1);

    expect((await alertsOf("PAYMENT_PROBLEM")).map((alert) => [alert.problem, alert.orderNumber])).toEqual([
      ["PAID_AFTER_CANCELLATION", order.orderNumber],
      ["PAID_MORE_THAN_DUE", second.orderNumber],
    ]);
  });
});

// ───────────── Guards ─────────────

describe("while a payment link is open", () => {
  it("the order cannot be cancelled, its total cannot change and no payment is recorded by hand", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const link = await makeLink(order.id);
    await expect(
      transitionOrder(order.id, statusChange("CANCELLED", { reason: "Customer changed their mind" }), ctx),
    ).rejects.toThrow("Cancel the payment link first");
    await expect(edit(order.id, { shippingCharge: 9_900 })).rejects.toThrow("Cancel the link before changing");
    await expect(edit(order.id, { paymentMode: "COD" })).rejects.toThrow("Cancel the link before changing");
    await expect(recordPayment(paymentInput(order.id, { amount: 10_000 }), ctx)).rejects.toThrow(
      "cancel the link first",
    );
    await edit(order.id, { internalNotes: "Sent the link on WhatsApp" });

    await cancelOrderPaymentLink(link.id, ctx);
    await edit(order.id, { shippingCharge: 9_900 });
    await transitionOrder(order.id, statusChange("CANCELLED", { reason: "Customer changed their mind" }), ctx);
  });
});

// ───────────── Refunds ─────────────

describe("refunds through Razorpay", () => {
  it("ask for the password while two-step sign-in is off, go out once and are recorded when processed", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    const refundPath = `/v1/payments/${payment.transactionReference}/refund`;

    await expect(
      refundThroughRazorpay(payment.id, refundRequest(50_000, { password: "wrong password" }), ctx, {
        idempotency: idempotency("payments.razorpay_refund"),
      }),
    ).rejects.toMatchObject({ details: { issues: [{ path: "password" }] } });
    expect(await db.gatewayRefund.count()).toBe(0);
    expect(fake.requests.filter((request) => request.path === refundPath)).toHaveLength(0);

    const key = idempotency("payments.razorpay_refund");
    const result = await refundThroughRazorpay(payment.id, refundRequest(50_000, { password: PASSWORD }), ctx, {
      idempotency: key,
    });
    expect(result.data.gatewayRefund).toMatchObject({ status: "PROCESSED", amount: 50_000, external: false });
    const sent = fake.requests.filter((request) => request.path === refundPath);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.headers["x-refund-idempotency"]).toMatch(/^[0-9a-f]{32}$/);
    expect(sent[0]!.body).toMatchObject({ amount: 50_000, speed: "normal", receipt: result.data.gatewayRefund.id });

    const replay = await refundThroughRazorpay(payment.id, refundRequest(50_000, { password: PASSWORD }), ctx, {
      idempotency: key,
    });
    expect(replay.replayed).toBe(true);
    expect(fake.requests.filter((request) => request.path === refundPath)).toHaveLength(1);

    const refund = await db.refund.findFirstOrThrow({ where: { paymentId: payment.id } });
    expect(refund).toMatchObject({ amount: 50_000, method: "RAZORPAY", reason: "Customer returned it" });
    expect(refund.reference).toMatch(/^rfnd_/);
    expect((await getOrderPayments(order.id)).summary).toMatchObject({
      amountRefunded: 50_000,
      paymentStatus: "PARTIALLY_REFUNDED",
    });
    expect(await db.emailMessage.count({ where: { type: "REFUND_ISSUED", orderId: order.id } })).toBe(1);
    expect(await alertsOf("RAZORPAY_REFUND_STARTED")).toEqual([
      expect.objectContaining({ amount: 50_000, orderNumber: order.orderNumber }),
    ]);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "refund.requested" } })).toMatchObject({
      changes: expect.objectContaining({ confirmedWith: "PASSWORD" }),
    });
  });

  it("ask for the two-step code while it is on, keep it for a refused try, and take each code once", async () => {
    const admin = await db.admin.findFirstOrThrow();
    const secret = generateTotpSecret();
    await db.admin.update({
      where: { id: admin.id },
      data: { totpSecret: sealTotpSecret(secret, admin.id), totpEnabledAt: new Date() },
    });
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    const fresh = () => ({ idempotency: idempotency("payments.razorpay_refund") });

    await expect(
      refundThroughRazorpay(payment.id, refundRequest(10_000, { password: PASSWORD }), ctx, fresh()),
    ).rejects.toMatchObject({ details: { issues: [{ path: "code" }] } });
    const code = totpCode(secret, totpStep());
    await expect(refundThroughRazorpay(payment.id, refundRequest(999_999, { code }), ctx, fresh())).rejects.toThrow(
      "more than",
    );
    await refundThroughRazorpay(payment.id, refundRequest(10_000, { code }), ctx, fresh());
    await expect(
      refundThroughRazorpay(payment.id, refundRequest(10_000, { code }), ctx, fresh()),
    ).rejects.toMatchObject({ details: { issues: [{ path: "code", message: "That code is not right." }] } });
    expect(await db.gatewayRefund.count()).toBe(1);
    expect(await db.auditLog.findFirstOrThrow({ where: { action: "refund.requested" } })).toMatchObject({
      changes: expect.objectContaining({ confirmedWith: "TOTP" }),
    });
  });

  it("never refund more than is left, counting refunds still on their way", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    fake.setRefundOutcome("pending");
    try {
      const first = await refundThroughRazorpay(payment.id, refundRequest(100_000, { password: PASSWORD }), ctx, {
        idempotency: idempotency("payments.razorpay_refund"),
      });
      expect(first.data.gatewayRefund.status).toBe("PENDING");
      await expect(
        refundThroughRazorpay(payment.id, refundRequest(60_000, { password: PASSWORD }), ctx, {
          idempotency: idempotency("payments.razorpay_refund"),
        }),
      ).rejects.toThrow("more than the ₹500.00 that can still be refunded");
      await expect(recordRefund(payment.id, refundInput({ amount: 60_000 }), ctx)).rejects.toThrow(
        "more than the ₹500.00 still refundable",
      );
      expect((await getOrderPayments(order.id)).payments[0]).toMatchObject({
        refundableAmount: 50_000,
        pendingRefundAmount: 100_000,
      });

      const remote = fake.refunds.get(first.data.gatewayRefund.razorpayRefundId!)!;
      fake.settleRefund(remote.id, "processed");
      await deliver(webhookBody("refund.processed", { refund: remote, payment: fake.payments.get(remote.payment_id) }));
      await processDueWebhookEvents();
      expect(await db.gatewayRefund.findUniqueOrThrow({ where: { id: first.data.gatewayRefund.id } })).toMatchObject({
        status: "PROCESSED",
      });
      expect((await getOrderPayments(order.id)).summary.amountRefunded).toBe(100_000);
    } finally {
      fake.setRefundOutcome("processed");
    }
  });

  it("send an unanswered refund again with the same idempotency key, so it is refunded once", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    fake.failNext(isRefundCreate, "lose-answer");
    const result = await refundThroughRazorpay(payment.id, refundRequest(30_000, { password: PASSWORD }), ctx, {
      idempotency: idempotency("payments.razorpay_refund"),
    });
    expect(result.data.gatewayRefund.status).toBe("REQUESTED");

    expect(await runRazorpaySweep(new Date(Date.now() + 2 * 60_000))).toMatchObject({ refundsChecked: 1 });
    expect(await db.gatewayRefund.findUniqueOrThrow({ where: { id: result.data.gatewayRefund.id } })).toMatchObject({
      status: "PROCESSED",
    });
    const sends = fake.requests.filter(isRefundCreate);
    expect(sends).toHaveLength(2);
    expect(sends[1]!.headers["x-refund-idempotency"]).toBe(sends[0]!.headers["x-refund-idempotency"]);
    expect(
      [...fake.refunds.values()].filter((refund) => refund.payment_id === payment.transactionReference),
    ).toHaveLength(1);
  });

  it("mark a refused refund as failed and say why", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    fake.failNext(isRefundCreate, {
      status: 400,
      body: {
        error: {
          code: "BAD_REQUEST_ERROR",
          description: "Your account does not have enough balance to carry out the refund operation.",
        },
      },
    });
    await expect(
      refundThroughRazorpay(payment.id, refundRequest(30_000, { password: PASSWORD }), ctx, {
        idempotency: idempotency("payments.razorpay_refund"),
      }),
    ).rejects.toThrow("Razorpay refused the refund: Your account does not have enough balance");
    expect(await db.gatewayRefund.findFirstOrThrow()).toMatchObject({ status: "FAILED" });
    expect((await getOrderPayments(order.id)).payments[0]).toMatchObject({ refundableAmount: order.grandTotal });
  });

  it("record a refund made in the Razorpay Dashboard", async () => {
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    const remote = fake.refundInDashboard(payment.transactionReference!, 20_000);
    await deliver(webhookBody("refund.processed", { refund: remote, payment: fake.payments.get(remote.payment_id) }));
    expect(await processDueWebhookEvents()).toMatchObject({ processed: 1 });
    expect(await db.gatewayRefund.findFirstOrThrow({ where: { razorpayRefundId: remote.id } })).toMatchObject({
      external: true,
      status: "PROCESSED",
      amount: 20_000,
      reason: "Refunded in the Razorpay Dashboard",
    });
    expect((await getOrderPayments(order.id)).summary.amountRefunded).toBe(20_000);
  });

  it("are the only way back for a Razorpay payment: it cannot be voided", async () => {
    const ctx = await adminContext();
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    await expect(voidPayment(payment.id, { reason: "Recorded by mistake" }, ctx)).rejects.toThrow("cannot be voided");
    await expect(
      db.payment.update({
        where: { id: payment.id },
        data: { status: "VOIDED", voidedAt: new Date(), voidReason: "Recorded by mistake" },
      }),
    ).rejects.toThrow();
  });

  it("keep the password out of the stored idempotency record (route)", async () => {
    const order = await prepaidOrder();
    const payment = await paidRazorpayPayment(order.id);
    const send = (password: string) =>
      postRazorpayRefund(
        new NextRequest(new URL(`/api/v1/payments/${payment.id}/razorpay-refunds`, BASE), {
          method: "POST",
          headers: { origin: BASE, "content-type": "application/json", "idempotency-key": "rzp-route-key-0001" },
          body: JSON.stringify(refundRequest(10_000, { password })),
        }),
        { params: Promise.resolve({ paymentId: payment.id }) },
      );
    const first = await send(PASSWORD);
    expect(first.status).toBe(201);
    // A repeat with the same key is the same request, whatever was typed as the password.
    const repeat = await send("typed differently");
    expect(repeat.status).toBe(201);
    expect(repeat.headers.get("idempotent-replayed")).toBe("true");
    expect(fake.requests.filter(isRefundCreate)).toHaveLength(1);
    const record = await db.idempotencyRecord.findFirstOrThrow({ where: { key: "rzp-route-key-0001" } });
    expect(JSON.stringify(record)).not.toContain(PASSWORD);
  });
});

// ───────────── Background check ─────────────

describe("the background check", () => {
  it("records payments of open links that no webhook announced, and closes expired links", async () => {
    const paidOrder = await prepaidOrder();
    const paidLink = await makeLink(paidOrder.id);
    const expiredOrder = await prepaidOrder();
    const expiredLink = await makeLink(expiredOrder.id);
    fake.payLink(paidLink.razorpayLinkId!);
    fake.expireLink(expiredLink.razorpayLinkId!);

    expect(await runRazorpaySweep(new Date(Date.now() + 3 * 60 * 60_000))).toMatchObject({
      linksChecked: 2,
      errors: 0,
    });
    expect((await getOrderPayments(paidOrder.id)).summary.paymentStatus).toBe("PAID");
    expect((await getOrderPayments(expiredOrder.id)).paymentLinks[0]).toMatchObject({
      status: "EXPIRED",
      isOpen: false,
    });
  });

  it("removes handled webhooks of every provider after 30 days and keeps the rest", async () => {
    const old = new Date(Date.now() - 31 * 24 * 3_600_000);
    await db.webhookEvent.createMany({
      data: [
        {
          provider: "RAZORPAY",
          eventId: "evt_old_handled01",
          eventType: "payment_link.paid",
          status: "PROCESSED",
          processedAt: old,
          receivedAt: old,
        },
        // The courier's too, even while Razorpay is off.
        {
          provider: "DELHIVERY",
          eventId: "sha256-old-tracking",
          eventType: "tracking",
          status: "IGNORED",
          processedAt: old,
          receivedAt: old,
        },
        {
          provider: "RAZORPAY",
          eventId: "evt_old_failed001",
          eventType: "payment_link.paid",
          status: "FAILED",
          receivedAt: old,
        },
        {
          provider: "RAZORPAY",
          eventId: "evt_new_handled01",
          eventType: "payment_link.paid",
          status: "PROCESSED",
          processedAt: new Date(),
        },
      ],
    });
    expect(await removeOldWebhookEvents()).toBe(2);
    expect(
      (await db.webhookEvent.findMany({ select: { eventId: true }, orderBy: { eventId: "asc" } })).map(
        (row) => row.eventId,
      ),
    ).toEqual(["evt_new_handled01", "evt_old_failed001"]);
  });
});
