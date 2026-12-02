import { randomUUID } from "node:crypto";

import { NextRequest } from "next/server";
import sharp from "sharp";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { POST as deleteAccountRoute } from "@/app/api/customer/me/delete/route";
import { GET as meRoute } from "@/app/api/customer/me/route";
import { POST as cancelRoute } from "@/app/api/customer/orders/[id]/cancel/route";
import { GET as invoiceRoute } from "@/app/api/customer/orders/[id]/invoice/route";
import { GET as myPhotoRoute } from "@/app/api/customer/orders/[id]/return-requests/[requestId]/photos/[photoId]/route";
import { POST as returnRequestRoute } from "@/app/api/customer/orders/[id]/return-requests/route";
import { GET as orderRoute } from "@/app/api/customer/orders/[id]/route";
import { GET as listRoute, POST as placeRoute } from "@/app/api/customer/orders/route";
import { resetEnvCache } from "@/config/env";
import { db } from "@/lib/db";
import { type EmailTransport, setEmailTransportForTesting } from "@/lib/email/mailer";
import { issueDueWebsiteInvoices, resetAutoInvoiceFailuresForTesting } from "@/modules/checkout/auto-invoices.service";
import type { CustomerOrderDto, CustomerOrderSummaryDto } from "@/modules/checkout/checkout.types";
import { getCustomer } from "@/modules/customers/customers.service";
import { markPhoneChecked, transitionOrder } from "@/modules/orders/orders.service";
import {
  approveReturnRequest,
  declineReturnRequest,
  notifyNewReturnRequests,
} from "@/modules/return-requests/return-requests.service";

import { adminContext, idempotency } from "../helpers/context";
import {
  customerRequest,
  idParams,
  nextClientIp,
  noParams,
  type SignedInCustomer,
  signedInCustomer,
  STORE_BASE,
} from "../helpers/customer-session";
import { ensureSettings, makeOrder, makeProduct } from "../helpers/factories";
import { type FakeRazorpay, startFakeRazorpay } from "../helpers/fake-razorpay";
import { statusChange } from "../helpers/orders-helpers";

/**
 * "My orders" (storefront step 7) through the real routes: the list and details, cancelling (with the
 * automatic refund), return requests with photos and the owner's answer, automatic invoices and their
 * download, and deleting the account.
 */

vi.mock("@/lib/auth/current-admin", () => ({
  getCurrentAdmin: async () => null,
  requireAdminPage: async () => {
    throw new Error("requireAdminPage is not used by API routes");
  },
}));

const KEYS = { keyId: "rzp_test_MyOrdersKey12345", keySecret: "my-orders-key-secret-for-tests" };
let fake: FakeRazorpay;
let counter = 0;

const transport: EmailTransport = {
  send: async () => ({ messageId: `<my-orders-${randomUUID()}@example.test>` }),
  describe: () => ({ from: "Silk Corner <shop@example.test>", host: "smtp.example.test" }),
};

function useRazorpay(on: boolean) {
  Object.assign(process.env, {
    RAZORPAY_KEY_ID: on ? KEYS.keyId : "",
    RAZORPAY_KEY_SECRET: on ? KEYS.keySecret : "",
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
  await adminContext();
  setEmailTransportForTesting(transport);
  fake.reset();
  nextClientIp();
  resetAutoInvoiceFailuresForTesting();
});

afterEach(() => {
  setEmailTransportForTesting(null);
});

// ───────────── Helpers ─────────────

async function customer(): Promise<SignedInCustomer> {
  counter += 1;
  return signedInCustomer(`mine${counter}-${randomUUID().slice(0, 6)}@example.test`);
}

async function saree(stock = 5) {
  const { variant } = await makeProduct({ stock, sellingPrice: 150_000, mrp: 200_000, costPrice: 60_000 });
  return variant.id;
}

async function place(who: SignedInCustomer, variantId: string, paymentMode: "COD" | "PREPAID", quantity = 1) {
  const response = await placeRoute(
    customerRequest("POST", "/api/customer/orders", {
      cookie: who.cookie,
      headers: { "idempotency-key": randomUUID() },
      body: { items: [{ variantId, quantity }], addressId: who.addressId, paymentMode },
    }),
    noParams,
  );
  expect(response.status).toBe(201);
  return (
    (await response.json()) as {
      data: { order: CustomerOrderDto; payment: { razorpayOrderId: string } | null };
    }
  ).data;
}

/** A website order paid online through the fake Razorpay (confirmed). */
async function paidOrder(who: SignedInCustomer, variantId: string, quantity = 1) {
  const placed = await place(who, variantId, "PREPAID", quantity);
  fake.payOrder(placed.payment!.razorpayOrderId);
  const { settleCheckoutPayments } = await import("@/modules/checkout/checkout-payments.service");
  await settleCheckoutPayments(placed.payment!.razorpayOrderId);
  return placed.order;
}

async function view(who: SignedInCustomer, orderId: string): Promise<{ status: number; data?: CustomerOrderDto }> {
  const response = await orderRoute(
    customerRequest("GET", `/api/customer/orders/${orderId}`, { cookie: who.cookie }),
    idParams(orderId),
  );
  const json = (await response.json()) as { data?: CustomerOrderDto };
  return { status: response.status, data: json.data };
}

async function cancel(who: SignedInCustomer, orderId: string, reason?: string) {
  const response = await cancelRoute(
    customerRequest("POST", `/api/customer/orders/${orderId}/cancel`, {
      cookie: who.cookie,
      body: reason ? { reason } : {},
    }),
    idParams(orderId),
  );
  return {
    status: response.status,
    json: (await response.json()) as { data?: CustomerOrderDto; error?: { message: string } },
  };
}

async function deliver(orderId: string) {
  await transitionOrder(orderId, statusChange("DELIVERED"), await adminContext(), {
    idempotency: idempotency("orders.status"),
  });
}

/** A small photo with a location-like EXIF note (re-encoding must strip it). */
async function photoFile(name = "saree.png"): Promise<File> {
  const png = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 180, g: 40, b: 60 } } })
    .withExif({ IFD0: { ImageDescription: "taken at home, 12 MG Road" } })
    .png()
    .toBuffer();
  return new File([new Uint8Array(png)], name, { type: "image/png" });
}

async function askReturn(
  who: SignedInCustomer,
  orderId: string,
  request: unknown,
  photos: File[] = [],
): Promise<{ status: number; json: { data?: { id: string; photoIds: string[] }; error?: { message: string } } }> {
  const form = new FormData();
  form.append("request", JSON.stringify(request));
  for (const photo of photos) form.append("photos", photo);
  const response = await returnRequestRoute(
    new NextRequest(new URL(`/api/customer/orders/${orderId}/return-requests`, STORE_BASE), {
      method: "POST",
      headers: { origin: STORE_BASE, cookie: who.cookie, "x-forwarded-for": "198.51.100.77" },
      body: form,
    }),
    idParams(orderId),
  );
  return { status: response.status, json: (await response.json()) as never };
}

async function emailsOf(orderId: string) {
  const rows = await db.emailMessage.findMany({
    where: { orderId },
    select: { type: true },
    orderBy: { createdAt: "asc" },
  });
  return rows.map((row) => row.type);
}

async function alerts(kind: string) {
  const rows = await db.emailMessage.findMany({ where: { type: "SECURITY_ALERT" }, select: { payload: true } });
  return rows.filter((row) => (row.payload as { kind?: string }).kind === kind);
}

// ───────────── The list and the details ─────────────

describe("my orders", () => {
  it("lists the customer's orders (not those never paid in time) and shows what can be done with each", async () => {
    const who = await customer();
    const variantId = await saree(9);
    const cod = (await place(who, variantId, "COD")).order;
    const unpaid = await place(who, variantId, "PREPAID");
    const { expireUnpaidOrders } = await import("@/modules/checkout/checkout-payments.service");
    await expireUnpaidOrders(new Date(Date.now() + 31 * 60_000));

    const list = await listRoute(customerRequest("GET", "/api/customer/orders", { cookie: who.cookie }), noParams);
    const listed = (await list.json()) as { data: CustomerOrderSummaryDto[]; meta: { total: number } };
    expect(listed.data.map((row) => row.id)).toEqual([cod.id]);
    expect(listed.data[0]).toMatchObject({ website: true, itemCount: 1, moreItems: 0, total: 163_900 });
    expect(listed.meta.total).toBe(1);

    const details = (await view(who, cod.id)).data!;
    expect(details.timeline.map((step) => step.step)).toEqual(["PLACED", "CONFIRMED"]);
    expect(details).toMatchObject({ shipment: null, invoice: null, returns: [], returnRequests: [] });
    expect(details.actions).toMatchObject({ canPay: false, canCancel: true, canRequestReturn: false });
    // The expired one can still be opened (the checkout page polls it), and says so.
    expect((await view(who, unpaid.order.id)).data).toMatchObject({ status: "CANCELLED", paymentExpired: true });
    // Nobody else's.
    const stranger = await customer();
    expect((await view(stranger, cod.id)).status).toBe(404);
  });
});

// ───────────── Cancelling ─────────────

describe("cancelling", () => {
  it("cancels a cash on delivery order before packing: stock back, the customer and the owner told", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const order = (await place(who, variantId, "COD")).order;
    const first = await cancel(who, order.id, "Ordered the wrong colour");
    expect(first.status).toBe(200);
    expect(first.json.data).toMatchObject({ status: "CANCELLED", actions: { canCancel: false } });
    expect((await db.inventory.findUniqueOrThrow({ where: { variantId } })).reservedQuantity).toBe(0);
    expect(await emailsOf(order.id)).toEqual(["ORDER_CONFIRMED", "ORDER_CANCELLED"]);
    const notice = (await alerts("ORDER_CANCELLED_BY_CUSTOMER"))[0];
    expect(notice?.payload).toMatchObject({ orderNumber: order.orderNumber, amount: 0 });
    const saved = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(saved.cancellationReason).toBe("Cancelled by the customer on the website: Ordered the wrong colour");
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: order.id, action: "order.cancelled" } });
    expect(audit).toMatchObject({ customerId: who.customerId, adminId: null });
    // Again: the same answer, nothing more.
    expect((await cancel(who, order.id)).json.data?.status).toBe("CANCELLED");
    expect(await alerts("ORDER_CANCELLED_BY_CUSTOMER")).toHaveLength(1);
  });

  it("refunds an order paid online in full, through Razorpay, by itself", async () => {
    await db.businessSettings.update({ where: { id: 1 }, data: { autoInvoices: true } });
    const who = await customer();
    const variantId = await saree(3);
    const order = await paidOrder(who, variantId);
    // Its automatic invoice is usually out already: it is cancelled with the order (30 Nov 2026).
    expect(await issueDueWebsiteInvoices()).toEqual({ issued: 1, failed: 0 });
    const result = await cancel(who, order.id);
    expect(result.json.data?.status).toBe("CANCELLED");
    const refund = await db.gatewayRefund.findFirstOrThrow({ where: { orderId: order.id } });
    expect(refund).toMatchObject({ amount: 160_000, status: "PROCESSED", adminId: null });
    expect(await db.refund.count({ where: { orderId: order.id } })).toBe(1);
    expect(await emailsOf(order.id)).toContain("REFUND_ISSUED");
    const notice = (await alerts("ORDER_CANCELLED_BY_CUSTOMER"))[0]?.payload as { amount?: number; detail?: string };
    expect(notice).toMatchObject({ amount: 160_000 });
    expect(notice.detail).toMatch(/^Its invoice \S+ was cancelled with the order \(if it was already in a GST return/);
    expect(await db.invoice.findFirstOrThrow({ where: { orderId: order.id } })).toMatchObject({
      status: "CANCELLED",
      activeForOrderId: null,
      cancellationReason: expect.stringMatching(/^Order cancelled: Cancelled by the customer on the website/),
    });
    expect((await view(who, order.id)).data?.totals).toMatchObject({ refunded: 160_000, refunding: 0 });
  });

  it("cancels an unpaid order without an email, and refuses a packed one or one not from the website", async () => {
    const who = await customer();
    const variantId = await saree(5);
    const unpaid = await place(who, variantId, "PREPAID");
    expect((await cancel(who, unpaid.order.id)).json.data?.status).toBe("CANCELLED");
    expect(await emailsOf(unpaid.order.id)).toEqual([]);

    const packed = (await place(who, variantId, "COD")).order;
    const ctx = await adminContext();
    await markPhoneChecked(packed.id, ctx);
    await transitionOrder(packed.id, statusChange("PACKED"), ctx, { idempotency: idempotency("orders.status") });
    const late = await cancel(who, packed.id);
    expect(late.status).toBe(422);
    expect(late.json.error?.message).toMatch(/already packed/);

    // A WhatsApp order of the same customer shows under "My orders", but is changed by the shop.
    const whatsapp = await makeOrder({ customerId: who.customerId, lines: [{ variantId, quantity: 1 }] });
    expect((await view(who, whatsapp.id)).data).toMatchObject({ website: false, actions: { canCancel: false } });
    expect((await cancel(who, whatsapp.id)).json.error?.message).toMatch(/not placed on the website/);
    expect((await cancel(await customer(), packed.id)).status).toBe(404);
  });
});

// ───────────── Return requests ─────────────

describe("return requests", () => {
  it("are asked with photos within the window, reach the owner, and become a return once accepted", async () => {
    const who = await customer();
    const variantId = await saree(5);
    const order = await paidOrder(who, variantId, 2);
    const itemId = (await view(who, order.id)).data!.items[0]!.id;
    expect(
      (await askReturn(who, order.id, { reason: "DAMAGED", items: [{ orderItemId: itemId, quantity: 1 }] })).status,
    ).toBe(422);
    await deliver(order.id);
    const opened = (await view(who, order.id)).data!;
    expect(opened.actions).toMatchObject({ canRequestReturn: true });
    expect(opened.items[0]!.returnableQuantity).toBe(2);

    const tooMany = await askReturn(who, order.id, {
      reason: "DAMAGED",
      items: [{ orderItemId: itemId, quantity: 3 }],
    });
    expect(tooMany.status).toBe(400);
    // A picture bigger than any phone photo (30 megapixels) is refused before it is decoded.
    const huge = await sharp({ create: { width: 6000, height: 5000, channels: 3, background: "#ffffff" } })
      .png()
      .toBuffer();
    const tooBig = await askReturn(
      who,
      order.id,
      { reason: "DAMAGED", items: [{ orderItemId: itemId, quantity: 1 }] },
      [new File([new Uint8Array(huge)], "huge.png", { type: "image/png" })],
    );
    expect(tooBig.status).toBe(415);
    expect(tooBig.json.error!.message).toMatch(/too big/);
    const asked = await askReturn(
      who,
      order.id,
      { reason: "DAMAGED", details: "The border is torn.", items: [{ orderItemId: itemId, quantity: 1 }] },
      [await photoFile(), await photoFile("second.png")],
    );
    expect(asked.status).toBe(201);
    const requestId = asked.json.data!.id;
    expect(asked.json.data!.photoIds).toHaveLength(2);

    // The photos are WebP, without the EXIF note, and only the customer (and the admin) can see them.
    const stored = await db.returnRequestPhoto.findFirstOrThrow({ where: { returnRequestId: requestId } });
    expect(stored.mimeType).toBe("image/webp");
    const metadata = await sharp(stored.bytes).metadata();
    expect(metadata.format).toBe("webp");
    expect(metadata.exif).toBeUndefined();
    const photoPath = `/api/customer/orders/${order.id}/return-requests/${requestId}/photos/${stored.id}`;
    const photoParams = { params: Promise.resolve({ id: order.id, requestId, photoId: stored.id }) };
    const mine = await myPhotoRoute(customerRequest("GET", photoPath, { cookie: who.cookie }), photoParams);
    expect(mine.status).toBe(200);
    expect(mine.headers.get("content-type")).toBe("image/webp");
    const stranger = await customer();
    expect(
      (await myPhotoRoute(customerRequest("GET", photoPath, { cookie: stranger.cookie }), photoParams)).status,
    ).toBe(404);

    // One waiting request per order.
    const again = await askReturn(who, order.id, { reason: "OTHER", items: [{ orderItemId: itemId, quantity: 1 }] });
    expect(again.status).toBe(422);
    expect(again.json.error?.message).toMatch(/already asked/);

    // The owner hears about it once.
    expect(await notifyNewReturnRequests()).toBe(1);
    expect(await notifyNewReturnRequests()).toBe(0);
    const notice = (await alerts("RETURN_REQUESTED_BY_CUSTOMER"))[0];
    expect((notice?.payload as { lines: string[] }).lines).toEqual(
      expect.arrayContaining(["Reason: Damaged or defective", "In their words: The border is torn."]),
    );

    const ctx = await adminContext();
    const approved = await approveReturnRequest(requestId, ctx);
    expect(approved).toMatchObject({ status: "APPROVED" });
    const recorded = await db.orderReturn.findUniqueOrThrow({ where: { id: approved.orderReturnId! } });
    expect(recorded).toMatchObject({ type: "CUSTOMER_RETURN", status: "REQUESTED" });
    expect(recorded.reason).toBe("Damaged or defective: The border is torn.");
    expect(await emailsOf(order.id)).toContain("RETURN_REQUESTED");
    const after = (await view(who, order.id)).data!;
    expect(after.returnRequests[0]).toMatchObject({ status: "APPROVED" });
    expect(after.returns).toHaveLength(1);
    // One unit left to ask for; a decided request never changes.
    expect(after.items[0]!.returnableQuantity).toBe(1);
    await expect(declineReturnRequest(requestId, { reason: "No" }, ctx)).rejects.toThrow(/accepted/);
  });

  it("can be declined with a reason the customer gets, and are refused after the return window", async () => {
    const who = await customer();
    const variantId = await saree(5);
    const order = await paidOrder(who, variantId);
    await deliver(order.id);
    const itemId = (await view(who, order.id)).data!.items[0]!.id;
    const asked = await askReturn(who, order.id, {
      reason: "CHANGED_MIND",
      items: [{ orderItemId: itemId, quantity: 1 }],
    });
    const declined = await declineReturnRequest(
      asked.json.data!.id,
      { reason: "The saree was worn." },
      await adminContext(),
    );
    expect(declined).toMatchObject({ status: "DECLINED", decisionNote: "The saree was worn." });
    expect(await emailsOf(order.id)).toContain("RETURN_DECLINED");
    expect((await view(who, order.id)).data!.returnRequests[0]).toMatchObject({
      status: "DECLINED",
      decisionNote: "The saree was worn.",
    });

    // Delivered 4 days ago: the 3-day window has passed.
    await db.order.update({
      where: { id: order.id },
      data: { deliveredAt: new Date(Date.now() - 4 * 24 * 60 * 60_000) },
    });
    const late = await askReturn(who, order.id, { reason: "DAMAGED", items: [{ orderItemId: itemId, quantity: 1 }] });
    expect(late.status).toBe(422);
    expect(late.json.error?.message).toMatch(/has passed/);
  });
});

// ───────────── Invoices ─────────────

describe("invoices", () => {
  it("are issued by themselves (paid online: when paid; COD: on delivery) and downloaded by the customer", async () => {
    await db.businessSettings.update({ where: { id: 1 }, data: { autoInvoices: true } });
    const who = await customer();
    const variantId = await saree(5);
    const online = await paidOrder(who, variantId);
    const cod = (await place(who, variantId, "COD")).order;
    const beforeDownload = await invoiceRoute(
      customerRequest("GET", `/api/customer/orders/${online.id}/invoice`, { cookie: who.cookie }),
      idParams(online.id),
    );
    expect(beforeDownload.status).toBe(404);

    expect(await issueDueWebsiteInvoices()).toEqual({ issued: 1, failed: 0 });
    expect(await emailsOf(online.id)).toContain("INVOICE_ISSUED");
    const pdf = await invoiceRoute(
      customerRequest("GET", `/api/customer/orders/${online.id}/invoice`, { cookie: who.cookie }),
      idParams(online.id),
    );
    expect(pdf.status).toBe(200);
    expect(pdf.headers.get("content-type")).toBe("application/pdf");
    expect(pdf.headers.get("content-disposition")).toMatch(/^attachment; filename=/);
    expect(
      Buffer.from(await pdf.arrayBuffer())
        .subarray(0, 5)
        .toString(),
    ).toBe("%PDF-");
    expect((await view(who, online.id)).data!.invoice?.invoiceNumber).toBeTruthy();
    const stranger = await customer();
    expect(
      (
        await invoiceRoute(
          customerRequest("GET", `/api/customer/orders/${online.id}/invoice`, { cookie: stranger.cookie }),
          idParams(online.id),
        )
      ).status,
    ).toBe(404);

    // Cash on delivery: only once delivered; never twice.
    expect(await issueDueWebsiteInvoices()).toEqual({ issued: 0, failed: 0 });
    await markPhoneChecked(cod.id, await adminContext());
    await deliver(cod.id);
    expect(await issueDueWebsiteInvoices()).toEqual({ issued: 1, failed: 0 });
    expect(await issueDueWebsiteInvoices()).toEqual({ issued: 0, failed: 0 });
    expect(await db.invoice.count()).toBe(2);
  });

  it("are not issued by themselves while the shop rule is off", async () => {
    await db.businessSettings.update({ where: { id: 1 }, data: { autoInvoices: false } });
    const who = await customer();
    await paidOrder(who, await saree(3));
    expect(await issueDueWebsiteInvoices()).toEqual({ issued: 0, failed: 0 });
  });
});

// ───────────── Deleting the account ─────────────

describe("deleting the account", () => {
  async function deleteAccount(who: SignedInCustomer, body: unknown = { confirm: true }) {
    const response = await deleteAccountRoute(
      customerRequest("POST", "/api/customer/me/delete", { cookie: who.cookie, body }),
      noParams,
    );
    return {
      response,
      json: (await response.json()) as { error?: { message: string; details?: { reason?: string } } },
    };
  }

  it("anonymises the customer, deletes the account, its addresses and sessions, and keeps the orders", async () => {
    const who = await customer();
    const variantId = await saree(3);
    const order = (await place(who, variantId, "COD")).order;
    expect((await deleteAccount(who, {})).response.status).toBe(400);
    const open = await deleteAccount(who);
    expect(open.response.status).toBe(422);
    expect(open.json.error?.details?.reason).toBe("OPEN_ORDERS");
    await cancel(who, order.id);
    await db.customer.update({
      where: { id: who.customerId },
      data: { notes: "Lives near the temple; calls after 6" },
    });

    const done = await deleteAccount(who);
    expect(done.response.status).toBe(200);
    expect(
      done.response.headers.getSetCookie().some((cookie) => /^saree-customer\.session_token=;.*Max-Age=0/.test(cookie)),
    ).toBe(true);
    const anonymised = await db.customer.findUniqueOrThrow({ where: { id: who.customerId } });
    expect(anonymised).toMatchObject({ name: "Deleted customer", phone: "+910000000000", email: null, notes: null });
    expect(anonymised.accountDeletedAt).toBeInstanceOf(Date);
    expect((await getCustomer(who.customerId)).accountDeletedAt).toBe(anonymised.accountDeletedAt!.toISOString());
    expect(await db.customerAddress.count({ where: { customerId: who.customerId } })).toBe(0);
    expect(await db.customerUser.count({ where: { email: who.email } })).toBe(0);
    expect(await db.customerSession.count()).toBe(0);
    expect((await meRoute(customerRequest("GET", "/api/customer/me", { cookie: who.cookie }), noParams)).status).toBe(
      401,
    );
    // The order keeps its own copy of the details (tax records).
    const kept = await db.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(kept.customerName).toBe("Asha Rao");
    expect(await db.auditLog.count({ where: { action: "customer.account_deleted", customerId: who.customerId } })).toBe(
      1,
    );
  });

  it("needs a recent sign-in", async () => {
    const who = await customer();
    await db.customerSession.updateMany({ data: { createdAt: new Date(Date.now() - 11 * 60_000) } });
    const stale = await deleteAccount(who);
    expect(stale.response.status).toBe(422);
    expect(stale.json.error?.details?.reason).toBe("SIGN_IN_AGAIN");
    expect(await db.customerUser.count({ where: { email: who.email } })).toBe(1);
  });
});
