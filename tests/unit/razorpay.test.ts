import { createHmac } from "node:crypto";

import { afterEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";
import {
  cancelPaymentLink,
  createPaymentLink,
  createRefund,
  fetchPaymentLink,
  getRazorpayConfig,
  listPayments,
  RazorpayError,
  type RazorpayConfig,
  verifyWebhookSignature,
} from "@/lib/payments/razorpay";
import { renderCustomerEmail, sampleEmailInput, type EmailShop } from "@/modules/notifications/notifications.templates";
import {
  gatewayMethodLabel,
  isPaymentLinkOpen,
  linkStatusFromRazorpay,
  parseRazorpayWebhook,
  paymentLinkBlockedReason,
  paymentLinkExpiry,
  paymentLinkMessage,
  paymentLinkReference,
  refundableNow,
  refundStatusFromRazorpay,
  whatsappShareUrl,
} from "@/modules/razorpay/razorpay.rules";
import { razorpayRefundSchema } from "@/modules/razorpay/razorpay.schemas";
import {
  differenceText,
  isReconciliationDue,
  previousDay,
  reconciliationDayProblem,
  reconciliationWindow,
} from "@/modules/razorpay/reconciliation.rules";
import type { SecurityAlert } from "@/modules/security-alerts/security-alerts.types";

const ORIGINAL_ENV = { ...process.env };

function setEnv(values: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  resetEnvCache();
}

afterEach(() => {
  for (const key of Object.keys(process.env)) if (!(key in ORIGINAL_ENV)) delete process.env[key];
  Object.assign(process.env, ORIGINAL_ENV);
  resetEnvCache();
  vi.unstubAllGlobals();
});

const CONFIG: RazorpayConfig = {
  keyId: "rzp_test_UnitKey123456789",
  keySecret: "unit-secret",
  webhookSecret: "w".repeat(40),
  apiUrl: "https://api.razorpay.test",
  timeoutMs: 1000,
  mode: "test",
};

const LINK = {
  id: "plink_UnitLink000001",
  status: "created",
  amount: 150_000,
  amount_paid: 0,
  currency: "INR",
  reference_id: "ORD-2026-00012-L1",
  short_url: "https://rzp.io/i/abcd123",
  expire_by: 1_900_000_000,
  payments: null,
  created_at: 1_800_000_000,
};

/** Stubs fetch with one answer per call (status + JSON body, or a thrown error). */
function stubFetch(...answers: ({ status: number; body: unknown } | Error)[]) {
  const calls: { url: string; init: RequestInit }[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string, init: RequestInit) => {
      calls.push({ url: String(url), init });
      const answer = answers.shift();
      if (!answer) throw new Error("no more answers");
      if (answer instanceof Error) throw answer;
      return new Response(JSON.stringify(answer.body), { status: answer.status });
    }),
  );
  return calls;
}

describe("Razorpay webhook signatures", () => {
  const body = new TextEncoder().encode('{"event":"payment_link.paid"}');
  const secret = "w".repeat(40);
  const good = createHmac("sha256", secret).update(body).digest("hex");

  it("accept the HMAC-SHA256 of the exact bytes, in either case of hex", () => {
    expect(verifyWebhookSignature(body, good, secret)).toBe(true);
    expect(verifyWebhookSignature(body, good.toUpperCase(), secret)).toBe(true);
    expect(verifyWebhookSignature(body, ` ${good} `, secret)).toBe(true);
  });

  it("refuse another body, another secret, and anything that is not 64 hex digits", () => {
    expect(verifyWebhookSignature(new TextEncoder().encode('{"event":"payment_link.paid"} '), good, secret)).toBe(
      false,
    );
    expect(verifyWebhookSignature(body, good, "x".repeat(40))).toBe(false);
    expect(verifyWebhookSignature(body, good.slice(0, 63), secret)).toBe(false);
    expect(verifyWebhookSignature(body, `${good.slice(0, 63)}z`, secret)).toBe(false);
    expect(verifyWebhookSignature(body, null, secret)).toBe(false);
    expect(verifyWebhookSignature(body, good, "")).toBe(false);
  });
});

describe("reading Razorpay webhooks", () => {
  it("keeps only the event, its time and the ids it is about", () => {
    const parsed = parseRazorpayWebhook({
      entity: "event",
      account_id: "acc_BFQ7uQEaa7j2z7",
      event: "payment_link.paid",
      contains: ["payment_link", "order", "payment"],
      payload: {
        payment_link: { entity: { id: "plink_ExjpAUN3gVHrPJ", customer: { contact: "+919000090000" } } },
        order: { entity: { id: "order_ExjpAUZWIZPCoM" } },
        payment: { entity: { id: "pay_ExjpAUmzO8vWc6", email: "gaurav.kumar@example.com", vpa: "gaurav@upi" } },
      },
      created_at: 1_602_964_716,
    });
    expect(parsed).toEqual({
      eventType: "payment_link.paid",
      accountId: "acc_BFQ7uQEaa7j2z7",
      occurredAt: new Date(1_602_964_716_000),
      ids: { paymentLinkId: "plink_ExjpAUN3gVHrPJ", paymentId: "pay_ExjpAUmzO8vWc6", orderId: "order_ExjpAUZWIZPCoM" },
    });
  });

  it("finds the payment of a refund and drops ids that do not look like Razorpay's", () => {
    expect(
      parseRazorpayWebhook({
        event: "refund.processed",
        payload: {
          refund: { entity: { id: "rfnd_FP8QHiV938haTz", payment_id: "pay_FP8QHiV938haTz" } },
          payment: { entity: { id: "<script>" } },
        },
      })?.ids,
    ).toEqual({ refundId: "rfnd_FP8QHiV938haTz", paymentId: "pay_FP8QHiV938haTz" });
  });

  it("refuses what is not an event", () => {
    expect(parseRazorpayWebhook(null)).toBeNull();
    expect(parseRazorpayWebhook([])).toBeNull();
    expect(parseRazorpayWebhook({ event: "not an event type" })).toBeNull();
    expect(parseRazorpayWebhook({ payload: {} })).toBeNull();
  });
});

describe("payment link rules", () => {
  it("number each order's links and keep the reference within Razorpay's 40 characters", () => {
    expect(paymentLinkReference("ORD-2026-00012", 1)).toBe("ORD-2026-00012-L1");
    expect(paymentLinkReference("ORD-2026-00012", 12)).toBe("ORD-2026-00012-L12");
    expect(() => paymentLinkReference("X".repeat(38), 1)).toThrow();
    expect(() => paymentLinkReference("ORD-2026-00012", 0)).toThrow();
  });

  it("last 7 days and read Razorpay's statuses in the shop's words", () => {
    const now = new Date("2026-11-28T10:00:00Z");
    expect(paymentLinkExpiry(now).toISOString()).toBe("2026-12-05T10:00:00.000Z");
    expect(["created", "partially_paid", "paid", "expired", "cancelled"].map(linkStatusFromRazorpay)).toEqual([
      "ACTIVE",
      "ACTIVE",
      "PAID",
      "EXPIRED",
      "CANCELLED",
    ]);
    expect(["pending", "processed", "failed", "anything"].map(refundStatusFromRazorpay)).toEqual([
      "PENDING",
      "PROCESSED",
      "FAILED",
      "PENDING",
    ]);
  });

  it("count a link as open while it is being made, or waiting and not past its expiry", () => {
    const now = new Date("2026-11-28T10:00:00Z");
    const later = "2026-11-29T10:00:00Z";
    const earlier = "2026-11-27T10:00:00Z";
    expect(isPaymentLinkOpen({ status: "CREATING", expiresAt: earlier }, now)).toBe(true);
    expect(isPaymentLinkOpen({ status: "ACTIVE", expiresAt: later }, now)).toBe(true);
    expect(isPaymentLinkOpen({ status: "ACTIVE", expiresAt: earlier }, now)).toBe(false);
    expect(isPaymentLinkOpen({ status: "PAID", expiresAt: later }, now)).toBe(false);
  });

  it("say why no link can be made", () => {
    const base = {
      configured: true,
      orderStatus: "PENDING",
      paymentMode: "PREPAID" as const,
      balanceDue: 150_000,
      hasOpenLink: false,
    };
    expect(paymentLinkBlockedReason(base)).toBeNull();
    expect(paymentLinkBlockedReason({ ...base, configured: false })).toMatch(/not set up yet/);
    expect(paymentLinkBlockedReason({ ...base, orderStatus: "CANCELLED" })).toMatch(/cancelled/);
    expect(paymentLinkBlockedReason({ ...base, paymentMode: "COD" })).toMatch(/cash on delivery/);
    expect(paymentLinkBlockedReason({ ...base, hasOpenLink: true })).toMatch(/already has a payment link/);
    expect(paymentLinkBlockedReason({ ...base, balanceDue: 0 })).toMatch(/Nothing is due/);
    expect(paymentLinkBlockedReason({ ...base, balanceDue: 99 })).toMatch(/smallest payment is ₹1/);
  });

  it("count refunds on their way against what can still be refunded", () => {
    expect(refundableNow(150_000, 20_000, 30_000, "SUCCEEDED")).toBe(100_000);
    expect(refundableNow(150_000, 100_000, 60_000, "SUCCEEDED")).toBe(0);
    expect(refundableNow(150_000, 0, 0, "VOIDED")).toBe(0);
  });

  it("write the WhatsApp message and open a chat with the customer", () => {
    const message = paymentLinkMessage({
      shopName: "Silk Corner",
      customerName: "Priya Sharma",
      orderNumber: "ORD-2026-00012",
      amount: 249_900,
      url: "https://rzp.io/i/abcd123",
      expiresAt: "2026-12-05T10:00:00Z",
      timeZone: "Asia/Kolkata",
    });
    expect(message).toContain(
      "Hi Priya, here is the link to pay ₹2,499.00 for your order ORD-2026-00012 from Silk Corner:",
    );
    expect(message).toContain("https://rzp.io/i/abcd123");
    expect(message).toContain("5 Dec 2026");
    const url = whatsappShareUrl("+91 98765-43210", "Pay here: https://rzp.io/i/x?y=1&z");
    expect(url).toBe(`https://wa.me/919876543210?text=${encodeURIComponent("Pay here: https://rzp.io/i/x?y=1&z")}`);
    expect(whatsappShareUrl(null, "hi")).toBe("https://wa.me/?text=hi");
    expect(gatewayMethodLabel("upi")).toBe("UPI");
    expect(gatewayMethodLabel("cardless_emi")).toBe("Cardless EMI");
    expect(gatewayMethodLabel("something_new")).toBe("something new");
    expect(gatewayMethodLabel(null)).toBeNull();
  });

  it("refuse refunds under ₹1 and over-long codes", () => {
    expect(razorpayRefundSchema.safeParse({ amount: 99, reason: "Test" }).error?.issues[0]?.message).toBe(
      "Razorpay's smallest refund is ₹1.",
    );
    expect(razorpayRefundSchema.safeParse({ amount: 100, reason: "Test", code: "1".repeat(65) }).success).toBe(false);
    expect(razorpayRefundSchema.parse({ amount: 100, reason: " Test ", code: " 123 456 " })).toEqual({
      amount: 100,
      reason: "Test",
      code: "123 456",
    });
  });
});

describe("Razorpay settings", () => {
  it("are off without keys, and know test keys from live ones", () => {
    setEnv({ RAZORPAY_KEY_ID: undefined, RAZORPAY_KEY_SECRET: undefined });
    expect(getRazorpayConfig()).toBeNull();
    setEnv({ RAZORPAY_KEY_ID: "rzp_test_Abcdefgh12345678", RAZORPAY_KEY_SECRET: "secret" });
    expect(getRazorpayConfig()).toMatchObject({
      mode: "test",
      webhookSecret: null,
      apiUrl: "https://api.razorpay.com",
    });
  });

  async function envProblems(values: Record<string, string | undefined>): Promise<string> {
    setEnv(values);
    const { getEnv } = await import("@/config/env");
    try {
      getEnv();
      return "";
    } catch (error) {
      return (error as Error).message;
    }
  }

  it("need both keys, and refuse a webhook secret without them", async () => {
    expect(await envProblems({ RAZORPAY_KEY_ID: "rzp_test_Abcdefgh12345678", RAZORPAY_KEY_SECRET: undefined })).toMatch(
      /Set both RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET/,
    );
    expect(await envProblems({ RAZORPAY_KEY_ID: "not-a-key", RAZORPAY_KEY_SECRET: "secret" })).toMatch(
      /must be a Razorpay key id/,
    );
    expect(
      await envProblems({
        RAZORPAY_KEY_ID: undefined,
        RAZORPAY_KEY_SECRET: undefined,
        RAZORPAY_WEBHOOK_SECRET: "w".repeat(40),
      }),
    ).toMatch(/RAZORPAY_WEBHOOK_SECRET needs RAZORPAY_KEY_ID/);
  });

  it("refuse live keys outside production, and weak set-ups in production", async () => {
    expect(await envProblems({ RAZORPAY_KEY_ID: "rzp_live_Abcdefgh12345678", RAZORPAY_KEY_SECRET: "secret" })).toMatch(
      /Live Razorpay keys .* are only accepted in production/,
    );
    const production = {
      NODE_ENV: "production",
      AUTH_SECRET: "x".repeat(64),
      APP_URL: "https://shop.example.in",
      AUTH_URL: "https://shop.example.in",
      ADMIN_TOTP_KEY: Buffer.alloc(32, 7).toString("base64url"),
      RAZORPAY_KEY_ID: "rzp_live_Abcdefgh12345678",
      RAZORPAY_KEY_SECRET: "secret",
    };
    expect(await envProblems(production)).toBe("");
    expect(await envProblems({ ...production, RAZORPAY_WEBHOOK_SECRET: "short" })).toMatch(
      /RAZORPAY_WEBHOOK_SECRET must be at least 32 characters/,
    );
    expect(await envProblems({ ...production, RAZORPAY_API_URL: "http://api.razorpay.example" })).toMatch(
      /RAZORPAY_API_URL must be an https/,
    );
  });
});

describe("the Razorpay client", () => {
  it("signs in with the key pair, never follows redirects and sends only documented link fields", async () => {
    const calls = stubFetch({ status: 200, body: LINK });
    const link = await createPaymentLink(CONFIG, {
      amount: 150_000,
      referenceId: "ORD-2026-00012-L1",
      description: "Order ORD-2026-00012 from Silk Corner",
      expireBy: new Date(1_900_000_000_000),
      customer: { name: "Priya Sharma", contact: "+919876543210", email: null },
      notes: { order_number: "ORD-2026-00012" },
    });
    expect(link).toMatchObject({ id: "plink_UnitLink000001", short_url: "https://rzp.io/i/abcd123" });
    const { url, init } = calls[0]!;
    expect(url).toBe("https://api.razorpay.test/v1/payment_links");
    expect((init.headers as Record<string, string>).authorization).toBe(
      `Basic ${Buffer.from("rzp_test_UnitKey123456789:unit-secret").toString("base64")}`,
    );
    expect(init.redirect).toBe("error");
    expect(JSON.parse(String(init.body))).toEqual({
      amount: 150_000,
      currency: "INR",
      accept_partial: false,
      reference_id: "ORD-2026-00012-L1",
      description: "Order ORD-2026-00012 from Silk Corner",
      expire_by: 1_900_000_000,
      customer: { name: "Priya Sharma", contact: "+919876543210" },
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: { order_number: "ORD-2026-00012" },
    });
  });

  it("leaves out a phone number Razorpay would refuse", async () => {
    const calls = stubFetch({ status: 200, body: LINK });
    await createPaymentLink(CONFIG, {
      amount: 150_000,
      referenceId: "R1",
      description: "d",
      expireBy: new Date(1_900_000_000_000),
      customer: { name: "A", contact: "+4412345678901234" },
      notes: {},
    });
    expect(JSON.parse(String(calls[0]!.init.body)).customer).toEqual({ name: "A" });
  });

  it("sends the refund idempotency key", async () => {
    const calls = stubFetch({
      status: 200,
      body: {
        id: "rfnd_Unit0000000001",
        payment_id: "pay_Unit0000000001",
        amount: 100,
        currency: "INR",
        status: "processed",
        created_at: 1,
      },
    });
    await createRefund(CONFIG, "pay_Unit0000000001", { amount: 100, receipt: "r", notes: {} }, "k".repeat(32));
    expect((calls[0]!.init.headers as Record<string, string>)["x-refund-idempotency"]).toBe("k".repeat(32));
    expect(JSON.parse(String(calls[0]!.init.body))).toMatchObject({ amount: 100, speed: "normal", receipt: "r" });
  });

  it("tells a refusal (safe to show) from an unknown outcome (safe to repeat)", async () => {
    stubFetch(
      {
        status: 400,
        body: { error: { code: "BAD_REQUEST_ERROR", description: "cannot cancel or expire an expired link" } },
      },
      { status: 400, body: { error: { code: "BAD_REQUEST_ERROR", description: "NA" } } },
      { status: 401, body: { error: { code: "BAD_REQUEST_ERROR", description: "Authentication failed" } } },
      {
        status: 409,
        body: { error: { description: "Another request with the same idempotency key is still in progress." } },
      },
      { status: 503, body: {} },
      Object.assign(new Error("timed out"), { name: "TimeoutError" }),
      { status: 200, body: { ...LINK, short_url: "javascript:alert(1)" } },
    );
    const outcome = () =>
      cancelPaymentLink(CONFIG, "plink_UnitLink000001").catch((error: unknown) => {
        expect(error).toBeInstanceOf(RazorpayError);
        const failure = error as RazorpayError;
        return { kind: failure.kind, message: failure.message };
      });
    expect(await outcome()).toEqual({ kind: "rejected", message: "cannot cancel or expire an expired link" });
    expect(await outcome()).toEqual({ kind: "rejected", message: "Razorpay refused the request (HTTP 400)." });
    expect(await outcome()).toMatchObject({ kind: "rejected", message: expect.stringContaining("RAZORPAY_KEY_ID") });
    expect(await outcome()).toMatchObject({ kind: "uncertain" });
    expect(await outcome()).toMatchObject({ kind: "uncertain", message: expect.stringContaining("503") });
    expect(await outcome()).toEqual({ kind: "uncertain", message: "Razorpay did not answer in time." });
    // An answer that does not check out (here an address that is not https) is not used.
    await expect(fetchPaymentLink(CONFIG, "plink_UnitLink000001")).rejects.toMatchObject({ kind: "uncertain" });
  });
});

describe("payment emails", () => {
  const shop: EmailShop = {
    name: "Silk Corner",
    logoUrl: null,
    email: null,
    phone: null,
    whatsapp: null,
    address: null,
  };

  function alert(overrides: Partial<SecurityAlert>): SecurityAlert {
    return {
      kind: "PAYMENT_PROBLEM",
      at: "2026-11-28T10:15:00.000Z",
      ip: null,
      device: null,
      method: null,
      recoveryCodesLeft: null,
      where: null,
      orderNumber: "ORD-2026-00012",
      amount: 249_900,
      problem: null,
      detail: "Payment pay_ExjpAUmzO8vWc6",
      day: null,
      count: null,
      lines: null,
      ...overrides,
    };
  }

  function render(securityAlert: SecurityAlert) {
    return renderCustomerEmail({ type: "SECURITY_ALERT", shop, timeZone: "Asia/Kolkata", order: null, securityAlert });
  }

  it("tell the owner what went wrong with an online payment and what to do", () => {
    const tooMuch = render(alert({ problem: "PAID_MORE_THAN_DUE" }));
    expect(tooMuch.subject).toBe(
      "Silk Corner admin: a Razorpay payment for order ORD-2026-00012 could not be recorded",
    );
    expect(tooMuch.text).toContain("₹2,499.00");
    expect(tooMuch.text).toContain("Razorpay: Payment pay_ExjpAUmzO8vWc6");
    expect(render(alert({ problem: "PAID_AFTER_CANCELLATION" })).text).toContain("Refund through Razorpay");
    expect(render(alert({ problem: "REFUND_FAILED" })).subject).toContain("refund for order ORD-2026-00012 failed");
    expect(render(alert({ problem: "WEBHOOK_FAILED", orderNumber: null })).subject).toBe(
      "Silk Corner admin: a message from Razorpay could not be handled",
    );
    const refund = render(alert({ kind: "RAZORPAY_REFUND_STARTED", ip: "203.0.113.24", device: "Chrome on Windows" }));
    expect(refund.subject).toBe("A refund of ₹2,499.00 was sent through Razorpay from the Silk Corner admin");
    expect(refund.text).toContain("IP address: 203.0.113.24");
  });

  it("tell the customer they paid online, and how", () => {
    const input = sampleEmailInput("PAYMENT_RECEIVED", shop, "Asia/Kolkata");
    const paid = (gatewayMethod: string | null) =>
      renderCustomerEmail({
        ...input,
        payment: {
          amount: 249_900,
          method: "RAZORPAY",
          paidAt: "2026-11-28T10:15:00Z",
          reference: "pay_X",
          gatewayMethod,
        },
      }).text;
    expect(paid("upi")).toContain("Paid by: UPI (online)");
    expect(paid(null)).toContain("Paid by: Online payment");
    expect(renderCustomerEmail(input).text).toContain("Paid by: UPI");
  });
});

describe("the daily reconciliation", () => {
  const IST = "Asia/Kolkata";

  it("compares yesterday in the shop's time zone, from 2 am", () => {
    // 28 Nov 2026, 1:30 am in India is still 27 Nov in UTC.
    const early = new Date("2026-11-27T20:00:00Z");
    expect(previousDay(early, IST)).toBe("2026-11-27");
    expect(isReconciliationDue(early, IST)).toBe(false);
    expect(isReconciliationDue(new Date("2026-11-27T20:30:00Z"), IST)).toBe(true);
    expect(reconciliationWindow("2026-11-27", IST)).toEqual({
      from: new Date("2026-11-26T18:30:00Z"),
      to: new Date("2026-11-27T18:30:00Z"),
    });
  });

  it("checks by hand only days that happened, within 60 days", () => {
    const now = new Date("2026-11-28T06:00:00Z");
    expect(reconciliationDayProblem("2026-11-28", now, IST)).toBeNull();
    expect(reconciliationDayProblem("2026-11-29", now, IST)).toMatch(/not happened yet/);
    expect(reconciliationDayProblem("2026-09-28", now, IST)).toMatch(/last 60 days/);
    expect(reconciliationDayProblem("2026-02-30", now, IST)).toMatch(/YYYY-MM-DD/);
  });

  it("says each difference in plain words", () => {
    const base = { razorpayId: "pay_X", orderNumber: "ORD-2026-00012", amount: 249_900 };
    expect(differenceText("PAYMENT_NOT_RECORDED", { ...base, orderNumber: null })).toBe(
      "Razorpay has a payment of ₹2,499.00 (pay_X) that the shop has not recorded.",
    );
    expect(differenceText("PAYMENT_AMOUNT_DIFFERS", { ...base, shopAmount: 100_000 })).toBe(
      "Payment (pay_X) for order ORD-2026-00012 is ₹2,499.00 at Razorpay but ₹1,000.00 in the shop.",
    );
    expect(
      differenceText("REFUND_STUCK", { ...base, razorpayId: null, since: "2026-11-26T04:30:00Z", timeZone: IST }),
    ).toBe("A refund of ₹2,499.00 for order ORD-2026-00012 has been waiting for Razorpay since 26 Nov 2026, 10:00 am.");
  });

  it("reads Razorpay's lists page by page, keeping only the day's items once each", async () => {
    const day = reconciliationWindow("2026-11-27", IST);
    const inDay = Math.floor(day.from.getTime() / 1000) + 60;
    const payment = (id: number, createdAt: number) => ({
      id: `pay_Unit${String(id).padStart(10, "0")}`,
      amount: 100,
      currency: "INR",
      status: "captured",
      created_at: createdAt,
    });
    const firstPage = Array.from({ length: 100 }, (_, index) => payment(index, inDay + index));
    const calls = stubFetch(
      { status: 200, body: { entity: "collection", count: 100, items: firstPage } },
      // The second page repeats one item and has one from just after the day.
      {
        status: 200,
        body: {
          entity: "collection",
          count: 2,
          items: [firstPage[0], payment(999, Math.floor(day.to.getTime() / 1000))],
        },
      },
    );
    const payments = await listPayments(CONFIG, day);
    expect(payments).toHaveLength(100);
    expect(calls.map((call) => new URL(call.url).searchParams.get("skip"))).toEqual(["0", "100"]);
    const query = new URL(calls[0]!.url).searchParams;
    expect([query.get("from"), query.get("to"), query.get("count")]).toEqual([
      String(day.from.getTime() / 1000),
      String(day.to.getTime() / 1000),
      "100",
    ]);
  });
});

describe("reconciliation emails", () => {
  const shop: EmailShop = {
    name: "Silk Corner",
    logoUrl: null,
    email: null,
    phone: null,
    whatsapp: null,
    address: null,
  };
  const base: SecurityAlert = {
    kind: "RAZORPAY_RECONCILIATION",
    at: "2026-11-28T02:00:00.000Z",
    ip: null,
    device: null,
    method: null,
    recoveryCodesLeft: null,
    where: null,
    orderNumber: null,
    amount: null,
    problem: null,
    detail: null,
    day: "2026-11-27",
    count: 12,
    lines: ["Razorpay has a payment of ₹999.00 (pay_A) that the shop has not recorded."],
  };
  const render = (securityAlert: SecurityAlert) =>
    renderCustomerEmail({ type: "SECURITY_ALERT", shop, timeZone: "Asia/Kolkata", order: null, securityAlert });

  it("list the differences, and say where the rest are", () => {
    const email = render(base);
    expect(email.subject).toBe("Silk Corner admin: Razorpay and the shop differ for 27 Nov 2026");
    expect(email.text).toContain("Razorpay has a payment of ₹999.00 (pay_A) that the shop has not recorded.");
    expect(email.text).toContain("And 11 more: see Settings → Online payments");
    expect(email.html).not.toMatch(/<a\s/);
  });

  it("tell the owner when the check could not run", () => {
    const email = render({
      ...base,
      kind: "PAYMENT_PROBLEM",
      problem: "RECONCILIATION_FAILED",
      count: null,
      lines: null,
      detail: "Razorpay is not available right now (HTTP 503).",
    });
    expect(email.subject).toBe("Silk Corner admin: the daily check with Razorpay could not run");
    expect(email.text).toContain("27 Nov 2026's Razorpay payments and refunds");
    expect(email.text).toContain("Razorpay: Razorpay is not available right now (HTTP 503).");
  });
});
