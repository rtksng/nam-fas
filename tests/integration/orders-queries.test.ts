import { beforeEach, describe, expect, it } from "vitest";

import { db, withTransaction } from "@/lib/db";
import { NotFoundError } from "@/lib/errors";
import { createReturnSchema, type ListOrdersQueryInput, listOrdersQuerySchema } from "@/modules/orders/orders.schemas";
import { getOrder, listOrders } from "@/modules/orders/orders.service";
import { createReturn } from "@/modules/orders/returns.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeCustomer, makeProduct } from "../helpers/factories";
import { advanceOrder, makeShipment, placeOrder, recordTestPayment } from "../helpers/orders-helpers";

type Ctx = Awaited<ReturnType<typeof adminContext>>;

function list(query: ListOrdersQueryInput = {}) {
  return listOrders(listOrdersQuerySchema.parse(query));
}

async function numbersOf(query: ListOrdersQueryInput = {}) {
  return (await list(query)).data.map((row) => row.orderNumber);
}

beforeEach(async () => {
  await ensureSettings();
});

describe("listOrders", () => {
  /**
   * Five orders (placed on different days) with different customers, statuses, sources and payments.
   * Numbers are assigned in creation order: ORD-2026-00001 … 00005.
   */
  async function dataset(ctx: Ctx) {
    const { variant: cheap } = await makeProduct({ sellingPrice: 50_000, stock: 50 });
    const { variant: costly } = await makeProduct({ sellingPrice: 250_000, mrp: 300_000, stock: 50 });
    const anita = await makeCustomer({ name: "Anita Desai", phone: "+919811122233" });
    const bhavna = await makeCustomer({ name: "Bhavna Kapoor", phone: "+919822233344" });
    const chitra = await makeCustomer({ name: "Chitra Anand", phone: "+447700900123" });

    const o1 = await placeOrder(ctx, [{ variantId: cheap.id, quantity: 1 }], {
      customerId: anita.id,
      source: "WHATSAPP",
      placedAt: new Date("2026-10-01T06:00:00.000Z"),
    });
    const o2 = await placeOrder(
      ctx,
      [
        { variantId: costly.id, quantity: 2 },
        { variantId: cheap.id, quantity: 3 },
      ],
      { customerId: bhavna.id, source: "INSTAGRAM", placedAt: new Date("2026-10-05T06:00:00.000Z") },
    );
    const o3 = await placeOrder(ctx, [{ variantId: costly.id, quantity: 1 }], {
      customerId: chitra.id,
      source: "OFFLINE",
      placedAt: new Date("2026-10-10T06:00:00.000Z"),
    });
    const o4 = await placeOrder(ctx, [{ variantId: cheap.id, quantity: 2 }], {
      customerId: anita.id,
      source: "WHATSAPP",
      placedAt: new Date("2026-10-15T06:00:00.000Z"),
    });
    const o5 = await placeOrder(ctx, [{ variantId: cheap.id, quantity: 1 }], {
      customerId: bhavna.id,
      source: "TELEPHONE",
      placedAt: new Date("2026-10-20T06:00:00.000Z"),
    });

    await advanceOrder(ctx, o2.id, "CONFIRMED", "SHIPPED");
    await advanceOrder(ctx, o3.id, "CONFIRMED");
    await advanceOrder(ctx, o4.id, { status: "CANCELLED", reason: "Duplicate order" });
    await recordTestPayment(o2.id, o2.grandTotal);
    await recordTestPayment(o3.id, 100_000);
    return { o1, o2, o3, o4, o5, anita, bhavna, chitra };
  }

  it("filters by status, payment status, source and customer", async () => {
    const ctx = await adminContext();
    const { o1, o2, o3, o4, o5, anita } = await dataset(ctx);

    expect(await numbersOf()).toEqual([o5, o4, o3, o2, o1].map((order) => order.orderNumber));
    expect(await numbersOf({ status: "PENDING" })).toEqual([o5.orderNumber, o1.orderNumber]);
    expect(await numbersOf({ status: "SHIPPED" })).toEqual([o2.orderNumber]);
    expect(await numbersOf({ paymentStatus: "PAID" })).toEqual([o2.orderNumber]);
    expect(await numbersOf({ paymentStatus: "PARTIALLY_PAID" })).toEqual([o3.orderNumber]);
    expect(await numbersOf({ source: "WHATSAPP" })).toEqual([o4.orderNumber, o1.orderNumber]);
    expect(await numbersOf({ customerId: anita.id })).toEqual([o4.orderNumber, o1.orderNumber]);
    expect(await numbersOf({ customerId: anita.id, status: "CANCELLED" })).toEqual([o4.orderNumber]);
    expect(await numbersOf({ status: "RETURNED" })).toEqual([]);
  });

  it("returns list rows with item counts, payment and balance figures", async () => {
    const ctx = await adminContext();
    const { o2, o3, o4, bhavna } = await dataset(ctx);
    const rows = (await list()).data;
    const row2 = rows.find((row) => row.id === o2.id)!;
    expect(row2).toEqual({
      id: o2.id,
      orderNumber: o2.orderNumber,
      customer: { id: bhavna.id, name: "Bhavna Kapoor", phone: "+919822233344" },
      status: "SHIPPED",
      paymentStatus: "PAID",
      shipmentStatus: null,
      paymentMode: "PREPAID",
      source: "INSTAGRAM",
      itemCount: 5,
      lineCount: 2,
      grandTotal: 650_000,
      amountPaid: 650_000,
      balanceDue: 0,
      placedAt: "2026-10-05T06:00:00.000Z",
      phoneCheckPending: false,
      returnRequestPending: false,
    });
    expect(rows.find((row) => row.id === o3.id)).toMatchObject({
      amountPaid: 100_000,
      balanceDue: 150_000,
      itemCount: 1,
    });
    // Cancelled orders owe nothing.
    expect(rows.find((row) => row.id === o4.id)).toMatchObject({
      status: "CANCELLED",
      balanceDue: 0,
      grandTotal: 100_000,
    });
  });

  it("searches order numbers, customer names and phone digits", async () => {
    const ctx = await adminContext();
    const { o1, o2, o3, o4, o5 } = await dataset(ctx);

    expect(await numbersOf({ search: o3.orderNumber })).toEqual([o3.orderNumber]);
    expect(await numbersOf({ search: o3.orderNumber.toLowerCase() })).toEqual([o3.orderNumber]);
    expect(await numbersOf({ search: o3.orderNumber.slice(-5) })).toEqual([o3.orderNumber]);
    expect(await numbersOf({ search: "anita" })).toEqual([o4.orderNumber, o1.orderNumber]);
    expect(await numbersOf({ search: "KAPOOR" })).toEqual([o5.orderNumber, o2.orderNumber]);
    // Phone numbers in any common format, or just a fragment of the digits.
    expect(await numbersOf({ search: "98111 22233" })).toEqual([o4.orderNumber, o1.orderNumber]);
    expect(await numbersOf({ search: "+91-98222-33344" })).toEqual([o5.orderNumber, o2.orderNumber]);
    expect(await numbersOf({ search: "098222 33344" })).toEqual([o5.orderNumber, o2.orderNumber]);
    expect(await numbersOf({ search: "22233" })).toEqual([
      o5.orderNumber,
      o4.orderNumber,
      o2.orderNumber,
      o1.orderNumber,
    ]);
    expect(await numbersOf({ search: "+44 7700 900123" })).toEqual([o3.orderNumber]);
    expect(await numbersOf({ search: "nobody" })).toEqual([]);
    // Search combines with filters.
    expect(await numbersOf({ search: "22233", status: "PENDING" })).toEqual([o5.orderNumber, o1.orderNumber]);
  });

  it("matches % and _ in the search text literally (not as SQL wildcards)", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const plain = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      customerId: (await makeCustomer({ name: "Asha Rao" })).id,
    });
    const underscored = await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], {
      customerId: (await makeCustomer({ name: "Asha_Rao 100%" })).id,
    });
    expect(await numbersOf({ search: "%" })).toEqual([underscored.orderNumber]);
    expect(await numbersOf({ search: "a_r" })).toEqual([underscored.orderNumber]);
    expect(await numbersOf({ search: "ORD_" })).toEqual([]);
    expect(await numbersOf({ search: "asha" })).toEqual([underscored.orderNumber, plain.orderNumber]);
  });

  it("sorts and paginates", async () => {
    const ctx = await adminContext();
    const { o1, o2, o3, o4, o5 } = await dataset(ctx);

    expect(await numbersOf({ sort: "placed_asc" })).toEqual([o1, o2, o3, o4, o5].map((order) => order.orderNumber));
    // o2 ₹6,500, o3 ₹2,500, o4 ₹1,000, then the ₹500 orders newest first.
    expect(await numbersOf({ sort: "total_desc" })).toEqual([o2, o3, o4, o5, o1].map((order) => order.orderNumber));

    const page2 = await list({ page: 2, pageSize: 2 });
    expect(page2.meta).toEqual({ page: 2, pageSize: 2, total: 5, totalPages: 3 });
    expect(page2.data.map((row) => row.orderNumber)).toEqual([o3.orderNumber, o2.orderNumber]);
    const page3 = await list({ page: 3, pageSize: 2 });
    expect(page3.data.map((row) => row.orderNumber)).toEqual([o1.orderNumber]);
    const beyond = await list({ page: 9, pageSize: 2 });
    expect(beyond).toEqual({ data: [], meta: { page: 9, pageSize: 2, total: 5, totalPages: 3 } });
  });

  it("filters from/to as business-local (Asia/Kolkata) calendar days", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 20 });
    const at = async (iso: string) =>
      (await placeOrder(ctx, [{ variantId: variant.id, quantity: 1 }], { placedAt: new Date(iso) })).orderNumber;
    const lateOn30th = await at("2026-10-30T18:29:59.000Z"); // 30 Oct 23:59:59 IST
    const startOf31st = await at("2026-10-30T18:30:00.000Z"); // 31 Oct 00:00:00 IST
    const endOf31st = await at("2026-10-31T18:29:59.999Z"); // 31 Oct 23:59:59.999 IST
    const startOfNov = await at("2026-10-31T18:30:00.000Z"); // 1 Nov 00:00:00 IST

    expect(await numbersOf({ from: "2026-10-31", to: "2026-10-31" })).toEqual([endOf31st, startOf31st]);
    expect(await numbersOf({ to: "2026-10-30" })).toEqual([lateOn30th]);
    expect(await numbersOf({ from: "2026-11-01" })).toEqual([startOfNov]);
    expect(await numbersOf({ from: "2026-10-30", to: "2026-11-01", sort: "placed_asc" })).toEqual([
      lateOn30th,
      startOf31st,
      endOf31st,
      startOfNov,
    ]);

    // The business time zone comes from settings.
    await db.businessSettings.update({ where: { id: 1 }, data: { timeZone: "UTC" } });
    expect(await numbersOf({ from: "2026-10-31", to: "2026-10-31" })).toEqual([startOfNov, endOf31st]);
  });
});

describe("getOrder", () => {
  it("describes what can be done with a pending order", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { shippingCharge: 5_000 });
    const detail = await getOrder(order.id);
    expect(detail).toMatchObject({
      status: "PENDING",
      allowedTransitions: ["CONFIRMED", "CANCELLED"],
      editability: { items: true, addresses: true, internalNotes: true },
      returnOptions: { customerReturn: false, rto: false },
      paymentSummary: {
        grandTotal: 205_000,
        amountPaid: 0,
        amountRefunded: 0,
        netPaid: 0,
        balanceDue: 205_000,
        paymentStatus: "UNPAID",
        hasFailedAttempt: false,
      },
      activeShipment: null,
      invoice: null,
      returns: [],
    });
    expect(detail.statusHistory).toHaveLength(1);
  });

  it("reflects payments, failed attempts, the active shipment and the issued invoice", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ sellingPrice: 100_000, stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 2 }], { confirm: true });

    await withTransaction(async (tx) => {
      await tx.payment.create({
        data: {
          orderId: order.id,
          method: "UPI",
          status: "FAILED",
          amount: 50_000,
          transactionReference: "FAILED-UTR-1",
          paidAt: new Date(),
        },
      });
      await tx.order.update({ where: { id: order.id }, data: { paymentStatus: "FAILED" } });
    });
    expect((await getOrder(order.id)).paymentSummary).toMatchObject({
      paymentStatus: "FAILED",
      hasFailedAttempt: true,
      balanceDue: 200_000,
    });

    await recordTestPayment(order.id, 50_000);
    const shipment = await makeShipment(order.id, { status: "BOOKED", awbNumber: "DTDC12345" });
    const invoice = await db.invoice.create({
      data: {
        invoiceNumber: "INV/2627/00001",
        orderId: order.id,
        activeForOrderId: order.id,
        issuedAt: new Date("2026-11-26T05:00:00.000Z"),
        financialYear: "2026-27",
        gstApplicable: false,
        itemsSubtotal: 200_000,
        discountTotal: 0,
        shippingCharge: 0,
        taxableTotal: 200_000,
        taxTotal: 0,
        cgstTotal: 0,
        sgstTotal: 0,
        igstTotal: 0,
        grandTotal: 200_000,
        data: { version: 1 },
      },
    });

    const detail = await getOrder(order.id);
    expect(detail).toMatchObject({
      status: "CONFIRMED",
      paymentSummary: {
        amountPaid: 50_000,
        balanceDue: 150_000,
        paymentStatus: "PARTIALLY_PAID",
        hasFailedAttempt: true,
      },
      activeShipment: {
        id: shipment.id,
        status: "BOOKED",
        provider: "MANUAL",
        courierName: "DTDC",
        awbNumber: "DTDC12345",
        trackingUrl: null,
      },
      invoice: { id: invoice.id, invoiceNumber: "INV/2627/00001", issuedAt: "2026-11-26T05:00:00.000Z" },
      // An active shipment drives SHIPPED/DELIVERED and blocks cancellation.
      allowedTransitions: ["PACKED"],
      editability: { items: false, addresses: true, internalNotes: true },
    });
  });

  it("lists history and returns newest first, with per-item return quantities", async () => {
    const ctx = await adminContext();
    const { variant } = await makeProduct({ stock: 5 });
    const order = await placeOrder(ctx, [{ variantId: variant.id, quantity: 3 }], { confirm: true });
    await advanceOrder(ctx, order.id, "PACKED", "DELIVERED");
    const itemId = order.items[0]!.id;
    const received = await createReturn(
      order.id,
      createReturnSchema.parse({
        type: "CUSTOMER_RETURN",
        reason: "Too heavy",
        items: [{ orderItemId: itemId, quantity: 1 }],
        receive: { items: [{ orderItemId: itemId, restockedQuantity: 1, damagedQuantity: 0 }] },
      }),
      ctx,
    );
    const requested = await createReturn(
      order.id,
      createReturnSchema.parse({
        type: "CUSTOMER_RETURN",
        reason: "Colour",
        items: [{ orderItemId: itemId, quantity: 1 }],
      }),
      ctx,
    );

    const detail = await getOrder(order.id);
    expect(detail.statusHistory.map((row) => row.toStatus)).toEqual([
      "DELIVERED",
      "SHIPPED",
      "PACKED",
      "CONFIRMED",
      "PENDING",
    ]);
    expect(detail.returns.map((entry) => entry.id)).toEqual([requested.data.id, received.data.id]);
    expect(detail.items[0]).toMatchObject({
      quantity: 3,
      returnedQuantity: 1,
      pendingReturnQuantity: 1,
      returnableQuantity: 1,
    });
    expect(detail.returnOptions).toEqual({ customerReturn: true, rto: false });
  });

  it("reports unknown or malformed ids as not found", async () => {
    await expect(getOrder("01960000-0000-7000-8000-00000000beef")).rejects.toBeInstanceOf(NotFoundError);
    await expect(getOrder("ORD-2026-00001")).rejects.toBeInstanceOf(NotFoundError);
  });
});
