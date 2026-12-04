import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import {
  EmailSendError,
  type EmailTransport,
  type OutgoingEmail,
  setEmailTransportForTesting,
} from "@/lib/email/mailer";
import { issueInvoice } from "@/modules/invoices/invoices.service";
import { dispatchDueEmails } from "@/modules/notifications/notifications.dispatcher";
import {
  getEmailSettings,
  listEmailMessages,
  previewEmailMessage,
  previewSampleEmail,
  resendEmail,
  sendTestEmail,
  updateEmailSettings,
} from "@/modules/notifications/notifications.service";
import { createReturnSchema, receiveReturnSchema } from "@/modules/orders/orders.schemas";
import { createReturn, receiveReturn } from "@/modules/orders/returns.service";
import { recordPaymentSchema, recordRefundSchema } from "@/modules/payments/payments.schemas";
import { recordPayment, recordRefund } from "@/modules/payments/payments.service";
import { createShipmentSchema, manualShipmentEventSchema } from "@/modules/shipping/shipping.schemas";
import { createShipment, recordManualEvent } from "@/modules/shipping/shipping.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeCustomer, makeProduct } from "../helpers/factories";
import { advanceOrder, placeOrder } from "../helpers/orders-helpers";

/** Records every email instead of sending it; can be told to fail. */
class FakeTransport implements EmailTransport {
  sent: OutgoingEmail[] = [];
  failure: EmailSendError | null = null;
  async send(email: OutgoingEmail) {
    if (this.failure) throw this.failure;
    this.sent.push(email);
    return { messageId: `<test-${this.sent.length}@example.test>` };
  }
  describe() {
    return { from: "My Saree Shop <shop@example.test>", host: "smtp.example.test" };
  }
}

let transport: FakeTransport;

beforeEach(async () => {
  await ensureSettings();
  transport = new FakeTransport();
  setEmailTransportForTesting(transport);
});

afterEach(() => {
  setEmailTransportForTesting(null);
});

async function emailsOf(orderId: string) {
  return db.emailMessage.findMany({ where: { orderId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

async function pendingOrder(
  options: { email?: string | null; confirm?: boolean; paymentMode?: "PREPAID" | "COD" } = {},
) {
  const ctx = await adminContext();
  const { variant } = await makeProduct({ name: "Kanjivaram Silk", mrp: 600_000, sellingPrice: 500_000, stock: 10 });
  const customer = await makeCustomer({ email: options.email === undefined ? "ananya@example.com" : options.email });
  const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], {
    customerId: customer.id,
    confirm: options.confirm ?? false,
    paymentMode: options.paymentMode ?? "PREPAID",
  });
  return { ctx, order };
}

describe("queueing customer emails", () => {
  it("emails 'order received' for a new pending order and sends it on dispatch", async () => {
    const { order } = await pendingOrder();
    const [queued] = await emailsOf(order.id);
    expect(queued).toMatchObject({ type: "ORDER_RECEIVED", status: "PENDING", toEmail: "ananya@example.com" });

    expect(await dispatchDueEmails()).toMatchObject({ sent: 1, failed: 0, retrying: 0, skipped: 0 });
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]!.subject).toBe(`We've received your order ${order.orderNumber}`);
    expect(transport.sent[0]!.html).toContain("Kanjivaram Silk");
    expect(transport.sent[0]!.text).toContain(order.orderNumber);
    const [sent] = await emailsOf(order.id);
    expect(sent).toMatchObject({ status: "SENT", attempts: 1, subject: transport.sent[0]!.subject });
    expect(sent!.sentAt).not.toBeNull();
    expect(sent!.providerMessageId).toBe("<test-1@example.test>");
  });

  it("sends only 'order confirmed' when the order is confirmed straight away", async () => {
    const { order } = await pendingOrder({ confirm: true });
    expect((await emailsOf(order.id)).map((email) => email.type)).toEqual(["ORDER_CONFIRMED"]);
  });

  it("skips a waiting 'order received' once the order is confirmed", async () => {
    const { ctx, order } = await pendingOrder();
    await advanceOrder(ctx, order.id, "CONFIRMED");
    await dispatchDueEmails();
    const emails = await emailsOf(order.id);
    expect(emails.map((email) => [email.type, email.status])).toEqual([
      ["ORDER_RECEIVED", "SKIPPED"],
      ["ORDER_CONFIRMED", "SENT"],
    ]);
    expect(transport.sent.map((email) => email.subject)).toEqual([`Your order ${order.orderNumber} is confirmed`]);
  });

  it("queues nothing without an email address, or when that email is switched off", async () => {
    const { order: noEmail } = await pendingOrder({ email: null });
    expect(await emailsOf(noEmail.id)).toEqual([]);

    const ctx = await adminContext();
    await updateEmailSettings({ types: { ORDER_RECEIVED: false } }, ctx);
    const { order } = await pendingOrder();
    expect(await emailsOf(order.id)).toEqual([]);
    expect((await getEmailSettings()).types.find((type) => type.type === "ORDER_RECEIVED")?.enabled).toBe(false);
  });

  it("does not queue anything while email is not set up", async () => {
    setEmailTransportForTesting(null);
    const { order } = await pendingOrder();
    expect(await emailsOf(order.id)).toEqual([]);
    expect(await getEmailSettings()).toMatchObject({ configured: false, sender: null });
  });

  it("sends 'delivered' but not the superseded 'shipped' after a manual delivered update", async () => {
    const { ctx, order } = await pendingOrder({ confirm: true });
    await dispatchDueEmails();
    const shipment = await createShipment(
      createShipmentSchema.parse({
        orderId: order.id,
        provider: "MANUAL",
        courierName: "India Post",
        awbNumber: "EE123456789IN",
        trackingUrl: "https://www.indiapost.gov.in/track?id=EE123456789IN",
        weightGrams: 800,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 5,
      }),
      ctx,
    );
    await recordManualEvent(shipment.data.id, manualShipmentEventSchema.parse({ status: "DELIVERED" }), ctx);
    await dispatchDueEmails();

    const emails = await emailsOf(order.id);
    expect(emails.map((email) => [email.type, email.status])).toEqual([
      ["ORDER_CONFIRMED", "SENT"],
      ["ORDER_SHIPPED", "SKIPPED"],
      ["ORDER_DELIVERED", "SENT"],
    ]);
    expect(transport.sent.at(-1)!.subject).toBe(`Your order ${order.orderNumber} has been delivered`);
  });

  it("emails out-for-delivery with the tracking link and a cash-on-delivery reminder", async () => {
    const { ctx, order } = await pendingOrder({ confirm: true, paymentMode: "COD" });
    const shipment = await createShipment(
      createShipmentSchema.parse({
        orderId: order.id,
        provider: "MANUAL",
        courierName: "DTDC",
        awbNumber: "D12345678",
        trackingUrl: "https://track.example.test/D12345678",
        weightGrams: 800,
        lengthCm: 30,
        widthCm: 25,
        heightCm: 5,
      }),
      ctx,
    );
    await recordManualEvent(shipment.data.id, manualShipmentEventSchema.parse({ status: "IN_TRANSIT" }), ctx);
    await recordManualEvent(shipment.data.id, manualShipmentEventSchema.parse({ status: "OUT_FOR_DELIVERY" }), ctx);
    await dispatchDueEmails();

    const byType = new Map(transport.sent.map((email) => [email.subject, email]));
    const shipped = byType.get(`Your order ${order.orderNumber} is on its way`);
    const outForDelivery = byType.get(`Your order ${order.orderNumber} is out for delivery`);
    expect(shipped?.html).toContain("https://track.example.test/D12345678");
    expect(shipped?.text).toContain("Tracking number: D12345678");
    expect(outForDelivery?.text).toContain("Cash on delivery: please keep ₹10,000.00 ready for the courier.");
  });
});

describe("payment, refund, invoice, cancellation and return emails", () => {
  it("emails each payment, refund and invoice (with the PDF attached)", async () => {
    const { ctx, order } = await pendingOrder({ confirm: true });
    const payment = await recordPayment(
      recordPaymentSchema.parse({
        orderId: order.id,
        method: "UPI",
        amount: order.grandTotal,
        transactionReference: "UTR123",
      }),
      ctx,
    );
    await recordRefund(
      payment.data.payment.id,
      recordRefundSchema.parse({ amount: 100_000, reason: "Gift wrap not available", method: "UPI" }),
      ctx,
    );
    await issueInvoice(order.id, ctx);
    await dispatchDueEmails();

    const subjects = transport.sent.map((email) => email.subject);
    expect(subjects).toContain(`Payment received for order ${order.orderNumber}`);
    expect(subjects).toContain(`Refund of ₹1,000.00 for order ${order.orderNumber}`);
    const invoiceEmail = transport.sent.find((email) => email.subject.startsWith("Invoice "));
    expect(invoiceEmail?.attachments).toHaveLength(1);
    expect(invoiceEmail!.attachments![0]!.contentType).toBe("application/pdf");
    expect(Buffer.from(invoiceEmail!.attachments![0]!.content).subarray(0, 5).toString("latin1")).toBe("%PDF-");
  });

  it("tells the customer about the refund when a paid order is cancelled", async () => {
    const { ctx, order } = await pendingOrder({ confirm: true });
    await recordPayment(recordPaymentSchema.parse({ orderId: order.id, method: "CASH", amount: 300_000 }), ctx);
    await advanceOrder(ctx, order.id, { status: "CANCELLED", reason: "Customer changed their mind" });
    await dispatchDueEmails();

    const cancelled = transport.sent.find(
      (email) => email.subject === `Your order ${order.orderNumber} has been cancelled`,
    );
    expect(cancelled?.text).toContain("You paid ₹3,000.00 for this order. We will refund it");
    // The internal cancellation reason is never emailed to the customer.
    expect(cancelled?.text).not.toContain("changed their mind");
  });

  it("emails a customer return when it is recorded and when it arrives", async () => {
    const { ctx, order } = await pendingOrder({ confirm: true });
    await advanceOrder(ctx, order.id, "DELIVERED");
    const orderItemId = order.items[0]!.id;
    const created = await createReturn(
      order.id,
      createReturnSchema.parse({
        type: "CUSTOMER_RETURN",
        reason: "Colour differs",
        items: [{ orderItemId, quantity: 1 }],
      }),
      ctx,
    );
    await receiveReturn(
      order.id,
      created.data.id,
      receiveReturnSchema.parse({ items: [{ orderItemId, restockedQuantity: 1, damagedQuantity: 0 }] }),
      ctx,
    );
    await dispatchDueEmails();

    const subjects = transport.sent.map((email) => email.subject);
    expect(subjects).toContain(`Your return for order ${order.orderNumber}`);
    const received = transport.sent.find((email) => email.subject.startsWith("We've received your returned items"));
    expect(received?.text).toContain("Kanjivaram Silk × 1");
  });
});

describe("sending, retries and resends", () => {
  it("retries a temporary failure on a schedule, then marks the email failed", async () => {
    transport.failure = new EmailSendError("Could not reach the mail server.", false);
    const { order } = await pendingOrder();
    expect(await dispatchDueEmails()).toMatchObject({ retrying: 1 });
    let [email] = await emailsOf(order.id);
    expect(email).toMatchObject({ status: "PENDING", attempts: 1 });
    expect(email!.lastError).toContain("Could not reach the mail server");
    expect(email!.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 30_000);

    // Not due yet: nothing happens.
    expect(await dispatchDueEmails()).toMatchObject({ retrying: 0, failed: 0 });

    for (let attempt = 2; attempt <= 4; attempt += 1) {
      await db.emailMessage.update({ where: { id: email!.id }, data: { nextAttemptAt: new Date(Date.now() - 1000) } });
      await dispatchDueEmails();
    }
    [email] = await emailsOf(order.id);
    expect(email).toMatchObject({ status: "FAILED", attempts: 4 });
  });

  it("does not retry an address the mail server refused", async () => {
    transport.failure = new EmailSendError("The mail server refused this email address.", true);
    const { order } = await pendingOrder();
    expect(await dispatchDueEmails()).toMatchObject({ failed: 1 });
    expect((await emailsOf(order.id))[0]).toMatchObject({ status: "FAILED", attempts: 1 });
  });

  it("keeps the mail server's reason when the error comes from another copy of the mailer", async () => {
    // In Next.js the shared SMTP transport may have been created by the instrumentation copy of the module.
    vi.resetModules();
    const otherCopy = await import("@/lib/email/mailer");
    transport.failure = new otherCopy.EmailSendError("The mail server refused this email address.", true);
    const { order } = await pendingOrder();
    expect(await dispatchDueEmails()).toMatchObject({ failed: 1 });
    expect((await emailsOf(order.id))[0]).toMatchObject({
      status: "FAILED",
      attempts: 1,
      lastError: "The mail server refused this email address.",
    });
  });

  it("never sends an email twice when several senders run at once", async () => {
    const orders = [];
    for (let index = 0; index < 8; index += 1) orders.push((await pendingOrder()).order);
    await Promise.all([dispatchDueEmails(), dispatchDueEmails(), dispatchDueEmails()]);
    expect(transport.sent).toHaveLength(8);
    expect(new Set(transport.sent.map((email) => email.subject)).size).toBe(8);
    expect(await db.emailMessage.count({ where: { status: "SENT" } })).toBe(8);
  });

  it("re-claims an email whose sender stopped mid-way", async () => {
    const { order } = await pendingOrder();
    const [email] = await emailsOf(order.id);
    await db.emailMessage.update({
      where: { id: email!.id },
      data: { status: "SENDING", claimedAt: new Date(Date.now() - 10 * 60_000), attempts: 1 },
    });
    await dispatchDueEmails();
    expect((await emailsOf(order.id))[0]).toMatchObject({ status: "SENT", attempts: 2 });
  });

  it("sends a logged email again, to a corrected address, even after the order moved on", async () => {
    const { ctx, order } = await pendingOrder();
    await advanceOrder(ctx, order.id, "CONFIRMED");
    await dispatchDueEmails();
    const received = (await emailsOf(order.id)).find((email) => email.type === "ORDER_RECEIVED")!;
    expect(received.status).toBe("SKIPPED");

    const copy = await resendEmail(received.id, { toEmail: "ananya.new@example.com" }, ctx);
    expect(copy).toMatchObject({
      type: "ORDER_RECEIVED",
      status: "PENDING",
      manual: true,
      toEmail: "ananya.new@example.com",
    });
    await dispatchDueEmails();
    expect(transport.sent.at(-1)).toMatchObject({ to: "ananya.new@example.com" });

    const log = await listEmailMessages({ page: 1, pageSize: 20, orderId: order.id, search: undefined });
    expect(log.data.map((email) => email.status)).toEqual(["SENT", "SENT", "SKIPPED"]);
    expect(await db.auditLog.count({ where: { action: "email.resent" } })).toBe(1);
  });

  it("sends a test email immediately and reports a failure without retrying", async () => {
    const ctx = await adminContext();
    expect(await sendTestEmail({ to: "owner@example.com" }, ctx)).toMatchObject({ type: "TEST", status: "SENT" });
    expect(transport.sent[0]!.subject).toBe("Test email from Test Saree Shop");

    transport.failure = new EmailSendError("The mail server rejected the login.", false);
    expect(await sendTestEmail({ to: "owner@example.com" }, ctx)).toMatchObject({
      status: "FAILED",
      lastError: "The mail server rejected the login.",
    });
  });

  it("previews every kind of email with example data, and logged emails with their order", async () => {
    for (const type of ["ORDER_RECEIVED", "ORDER_SHIPPED", "INVOICE_ISSUED", "TEST"] as const) {
      const preview = await previewSampleEmail(type);
      expect(preview.source).toBe("sample");
      expect(preview.html).toContain("<!doctype html>");
    }
    const { order } = await pendingOrder();
    const [email] = await emailsOf(order.id);
    const preview = await previewEmailMessage(email!.id);
    expect(preview).toMatchObject({ source: "order", subject: `We've received your order ${order.orderNumber}` });
  });
});

describe("the email log", () => {
  it("searches addresses and order numbers in any case, literally, with filters and pages", async () => {
    const first = await pendingOrder({ email: "meera_k@example.com" });
    const second = await pendingOrder({ email: "meeraxk@example.com" });
    const third = await pendingOrder({ email: "ravi@example.org" });
    const log = (query: { search?: string; status?: "SENT" | "PENDING"; page?: number; pageSize?: number } = {}) =>
      listEmailMessages({ page: 1, pageSize: 20, search: undefined, ...query });
    const orders = async (query: Parameters<typeof log>[0]) => (await log(query)).data.map((email) => email.orderId);

    // The address, in any case; "_" is a character there, never a wildcard.
    expect(await orders({ search: "MEERA_K" })).toEqual([first.order.id]);
    expect(await orders({ search: "meera" })).toEqual([second.order.id, first.order.id]);
    expect(await orders({ search: "%" })).toEqual([]);
    // The order number finds that order's emails.
    expect(await orders({ search: third.order.orderNumber.toLowerCase() })).toEqual([third.order.id]);
    // With a filter, and a page at a time (newest first).
    expect((await log({ search: "example", status: "SENT" })).meta.total).toBe(0);
    expect((await log({ search: "example", status: "PENDING" })).meta.total).toBe(3);
    const page = await log({ search: "example", page: 2, pageSize: 2 });
    expect(page.meta).toMatchObject({ total: 3, totalPages: 2 });
    expect(page.data.map((email) => email.orderId)).toEqual([first.order.id]);
    expect(page.data[0]).toMatchObject({
      type: "ORDER_RECEIVED",
      toEmail: "meera_k@example.com",
      orderNumber: first.order.orderNumber,
    });
  });
});
