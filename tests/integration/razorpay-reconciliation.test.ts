import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as getRuns, POST as postRun } from "@/app/api/v1/payments/razorpay/reconciliations/route";
import { resetEnvCache } from "@/config/env";
import { getCurrentAdmin } from "@/lib/auth/current-admin";
import { addDaysToDateOnly, startOfZonedDay, toZonedDateOnly } from "@/lib/datetime";
import { db, withTransaction } from "@/lib/db";
import { type EmailTransport, setEmailTransportForTesting } from "@/lib/email/mailer";
import { recomputeOrderPaymentsTx } from "@/modules/payments/payments.core";
import { createOrderPaymentLink, refreshPaymentLink } from "@/modules/razorpay/payment-links.service";
import type { ReconciliationRunDto } from "@/modules/razorpay/razorpay.types";
import { reconcileDay, runDueReconciliation } from "@/modules/razorpay/reconciliation.service";
import { getSettings } from "@/modules/settings/settings.service";

import { adminContext, createTestAdmin, idempotency } from "../helpers/context";
import { ensureSettings, makeCustomer, makeOrder, makeProduct } from "../helpers/factories";
import { type FakeRazorpay, startFakeRazorpay } from "../helpers/fake-razorpay";

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: vi.fn(),
  requireAdminPage: vi.fn(),
}));

const BASE = "http://localhost:3000";
const KEYS = { keyId: "rzp_test_FakeKey12345678", keySecret: "fake-key-secret-for-tests" };
const noParams = { params: Promise.resolve({}) };

let fake: FakeRazorpay;
let timeZone: string;
let today: string;

const transport: EmailTransport = {
  send: async () => ({ messageId: `test-${randomUUID()}` }),
  describe: () => ({ from: "My Saree Shop <shop@example.test>", host: "smtp.example.test" }),
};

beforeAll(async () => {
  fake = await startFakeRazorpay(KEYS);
  Object.assign(process.env, {
    RAZORPAY_KEY_ID: KEYS.keyId,
    RAZORPAY_KEY_SECRET: KEYS.keySecret,
    RAZORPAY_WEBHOOK_SECRET: "",
    RAZORPAY_API_URL: fake.url,
    RAZORPAY_HTTP_TIMEOUT_MS: "3000",
  });
  resetEnvCache();
});

afterAll(async () => {
  Object.assign(process.env, { RAZORPAY_KEY_ID: "", RAZORPAY_KEY_SECRET: "" });
  delete process.env.RAZORPAY_API_URL;
  delete process.env.RAZORPAY_HTTP_TIMEOUT_MS;
  resetEnvCache();
  await fake.close();
});

beforeEach(async () => {
  fake.reset();
  await ensureSettings();
  timeZone = (await getSettings()).timeZone;
  today = toZonedDateOnly(new Date(), timeZone);
  const admin = await createTestAdmin();
  vi.mocked(getCurrentAdmin).mockResolvedValue({ id: admin.id, name: admin.name, email: admin.email });
  setEmailTransportForTesting(transport);
});

afterEach(() => {
  setEmailTransportForTesting(null);
});

/** A pending prepaid order for one ₹1,500 saree. */
async function prepaidOrder() {
  const { variant } = await makeProduct({ stock: 10, sellingPrice: 150_000, mrp: 200_000, costPrice: 60_000 });
  const customer = await makeCustomer({ email: "priya@example.test" });
  return makeOrder({ customerId: customer.id, lines: [{ variantId: variant.id, quantity: 1 }] });
}

async function makeLink(orderId: string) {
  return (
    await createOrderPaymentLink(orderId, await adminContext(), { idempotency: idempotency("payment-links.create") })
  ).data;
}

/** An order paid through its link, recorded in the shop (as its webhook or "Check payment" would). */
async function paidOrder() {
  const order = await prepaidOrder();
  const link = await makeLink(order.id);
  fake.payLink(link.razorpayLinkId!);
  await refreshPaymentLink(link.id);
  const payment = await db.payment.findFirstOrThrow({ where: { orderId: order.id, method: "RAZORPAY" } });
  return { order, link, payment };
}

async function reconciliationAlerts() {
  const rows = await db.emailMessage.findMany({ where: { type: "SECURITY_ALERT" } });
  return rows
    .map((row) => row.payload as Record<string, unknown>)
    .filter((payload) => payload.kind === "RAZORPAY_RECONCILIATION" || payload.problem === "RECONCILIATION_FAILED");
}

/** 3 am (business time) on the day after `day`: when the schedule compares `day`. */
function scheduleTimeFor(day: string): Date {
  return new Date(startOfZonedDay(addDaysToDateOnly(day, 1), timeZone).getTime() + 3 * 3_600_000);
}

const isPaymentList = (request: { method: string; path: string }) =>
  request.method === "GET" && request.path.startsWith("/v1/payments?");

describe("the daily reconciliation", () => {
  it("finds nothing to report when the shop recorded the day's payments and refunds", async () => {
    const { order, payment } = await paidOrder();
    fake.refundInDashboard(payment.transactionReference!, 20_000);
    const firstRun = await reconcileDay(today);
    // The dashboard refund had no webhook here: the run recorded it, then everything matched.
    expect(firstRun).toMatchObject({ status: "MATCHED", paymentsChecked: 1, refundsChecked: 1, differences: [] });
    expect(firstRun.fixed).toEqual([
      expect.objectContaining({ kind: "REFUND_RECORDED", orderNumber: order.orderNumber, amount: 20_000 }),
    ]);

    const again = await reconcileDay(today);
    expect(again).toMatchObject({ status: "MATCHED", fixed: [], differences: [], attempts: 2 });
    expect(await reconciliationAlerts()).toEqual([]);
    // Razorpay's lists were read page by page with the day's window.
    const list = fake.requests.find(isPaymentList)!;
    expect(list.path).toMatch(/from=\d+&to=\d+&count=100&skip=0/);
  });

  it("records a payment whose webhook went missing, even for a link it never read", async () => {
    const order = await prepaidOrder();
    const link = await makeLink(order.id);
    fake.payLink(link.razorpayLinkId!);
    // Never told: no webhook, no "Check payment", and the shop never learned the link's Razorpay order.
    expect(await db.paymentLink.findUniqueOrThrow({ where: { id: link.id } })).toMatchObject({ razorpayOrderId: null });

    const run = await reconcileDay(today);
    expect(run).toMatchObject({ status: "MATCHED", differences: [] });
    expect(run.fixed).toEqual([
      expect.objectContaining({ kind: "PAYMENT_RECORDED", orderNumber: order.orderNumber, amount: order.grandTotal }),
    ]);
    expect(await db.payment.count({ where: { orderId: order.id, method: "RAZORPAY" } })).toBe(1);
  });

  it("lists what still differs, and emails the owner once a day", async () => {
    // Razorpay has a payment no link of the shop knows.
    const stray = fake.strayPayment(99_900);
    // The shop has a Razorpay payment that Razorpay does not.
    const order = await prepaidOrder();
    await withTransaction(async (tx) => {
      await tx.payment.create({
        data: {
          orderId: order.id,
          method: "RAZORPAY",
          status: "SUCCEEDED",
          amount: 50_000,
          transactionReference: "pay_NotAtRazorpay01",
          paidAt: new Date(),
        },
      });
      await recomputeOrderPaymentsTx(tx, order.id);
    });
    // A refund through Razorpay that has waited two days.
    const { payment } = await paidOrder();
    await db.gatewayRefund.create({
      data: {
        paymentId: payment.id,
        orderId: payment.orderId,
        amount: 10_000,
        reason: "Waiting",
        status: "PENDING",
        idempotencyKey: randomUUID().replace(/-/g, ""),
        razorpayRefundId: "rfnd_Waiting000001",
        createdAt: new Date(Date.now() - 2 * 24 * 3_600_000),
      },
    });

    const run = await reconcileDay(today);
    expect(run.status).toBe("DIFFERENCES");
    expect(run.differences.map((difference) => [difference.kind, difference.razorpayId])).toEqual([
      ["PAYMENT_NOT_RECORDED", stray.id],
      ["PAYMENT_NOT_AT_RAZORPAY", "pay_NotAtRazorpay01"],
      ["REFUND_STUCK", "rfnd_Waiting000001"],
    ]);
    expect(run.differences[0]!.text).toContain("Razorpay has a payment of ₹999.00");
    expect(run.differences[1]!.text).toContain(`for order ${order.orderNumber}`);

    const alerts = await reconciliationAlerts();
    expect(alerts).toEqual([expect.objectContaining({ kind: "RAZORPAY_RECONCILIATION", day: today, count: 3 })]);
    expect((alerts[0]!.lines as string[])[0]).toContain(stray.id);
    // Checked again the same day: still listed, not emailed again.
    expect((await reconcileDay(today)).differences).toHaveLength(3);
    expect(await reconciliationAlerts()).toHaveLength(1);
  });

  it("runs yesterday once from 2 am, retries a failed day and alerts after many failures", async () => {
    const at = scheduleTimeFor(today);
    expect(await runDueReconciliation(new Date(at.getTime() - 2 * 3_600_000))).toBe("NOT_DUE");
    expect(await runDueReconciliation(at)).toBe("RAN");
    expect(await runDueReconciliation(at)).toBe("DONE");
    expect(await db.reconciliationRun.findFirstOrThrow()).toMatchObject({ status: "MATCHED", adminId: null });

    // The next day Razorpay cannot be reached.
    const tomorrow = addDaysToDateOnly(today, 1);
    const later = scheduleTimeFor(tomorrow);
    fake.failNext(isPaymentList, { status: 503 }, 100);
    expect(await runDueReconciliation(later)).toBe("FAILED");
    const failed = await db.reconciliationRun.findFirstOrThrow({ where: { day: new Date(`${tomorrow}T00:00:00Z`) } });
    expect(failed).toMatchObject({ status: "FAILED", attempts: 1 });
    expect(failed.lastError).toContain("not available");
    // Tried again only 30 minutes after a failure (the row's clock set to the simulated time).
    await db.reconciliationRun.update({ where: { id: failed.id }, data: { updatedAt: later } });
    expect(await runDueReconciliation(new Date(later.getTime() + 60_000))).toBe("WAITING");
    expect(await reconciliationAlerts()).toEqual([]);

    // Half a day of retries later, the owner hears about it (once).
    await db.reconciliationRun.update({
      where: { id: failed.id },
      data: { attempts: 15, updatedAt: new Date(later.getTime() - 31 * 60_000) },
    });
    expect(await runDueReconciliation(later)).toBe("FAILED");
    expect(await reconciliationAlerts()).toEqual([
      expect.objectContaining({ kind: "PAYMENT_PROBLEM", problem: "RECONCILIATION_FAILED", day: tomorrow }),
    ]);
  });
});

describe("the reconciliation API", () => {
  it("runs a day by hand for the admin, lists the days, and refuses days it cannot check", async () => {
    await paidOrder();
    const post = (body: unknown) =>
      postRun(
        new NextRequest(new URL("/api/v1/payments/razorpay/reconciliations", BASE), {
          method: "POST",
          headers: { origin: BASE, "content-type": "application/json" },
          body: JSON.stringify(body),
        }),
        noParams,
      );
    const response = await post({ day: today });
    expect(response.status).toBe(200);
    const run = ((await response.json()) as { data: ReconciliationRunDto }).data;
    expect(run).toMatchObject({ day: today, status: "MATCHED", paymentsChecked: 1, manual: true });
    expect(await db.auditLog.count({ where: { action: "razorpay.reconciled", entityId: run.id } })).toBe(1);

    expect((await post({ day: addDaysToDateOnly(today, 1) })).status).toBe(400);
    expect((await post({ day: addDaysToDateOnly(today, -61) })).status).toBe(400);
    expect((await post({ day: "yesterday" })).status).toBe(400);

    const list = await getRuns(new NextRequest(new URL("/api/v1/payments/razorpay/reconciliations", BASE)), noParams);
    expect(((await list.json()) as { data: ReconciliationRunDto[] }).data.map((entry) => entry.day)).toEqual([today]);
  });
});
