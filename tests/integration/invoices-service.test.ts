import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { BusinessRuleError, ConflictError, InvalidStateTransitionError, NotFoundError } from "@/lib/errors";
import { getPgCode } from "@/lib/errors/prisma";
import { transitionOrder } from "@/modules/orders/orders.service";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import {
  cancelInvoice,
  getInvoice,
  issueInvoice,
  listAllInvoices,
  listInvoices,
  renderInvoicePdf,
} from "@/modules/invoices/invoices.service";

import { adminContext, idempotency } from "../helpers/context";
import { queryAsOwner } from "../helpers/db";
import { ensureSettings, makeCustomer } from "../helpers/factories";
import {
  cancelPendingOrder,
  currentFinancialYear,
  expectedInvoiceNumber,
  gstSettings,
  invoiceSequenceValue,
  KARNATAKA_GSTIN,
  MAHARASHTRA_ADDRESS,
  makeInvoiceOrder,
  markOrderReturned,
} from "../helpers/invoices-fixtures";
import { pdfText } from "../helpers/invoices-pdf-text";
import { statusChange } from "../helpers/orders-helpers";

describe("issuing invoices", () => {
  it("issues a numbered tax invoice from the order's snapshots and audits it without customer data", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder({
      lines: [{ unitPrice: 149_900, quantity: 2, taxRateBps: 1200, name: "Kanjivaram Silk Saree", hsnCode: "5007" }],
      shippingCharge: 9_900,
    });

    const result = await issueInvoice(order.id, ctx);

    expect(result.replayed).toBe(false);
    expect(result.status).toBe(201);
    const invoice = result.data;
    expect(invoice).toMatchObject({
      invoiceNumber: expectedInvoiceNumber(1),
      orderId: order.id,
      orderNumber: order.orderNumber,
      status: "ISSUED",
      financialYear: currentFinancialYear().label,
      gstApplicable: true,
      itemsSubtotal: 299_800,
      discountTotal: 0,
      shippingCharge: 9_900,
      taxableTotal: 267_679,
      taxTotal: 32_121,
      cgstTotal: 16_060,
      sgstTotal: 16_061,
      igstTotal: 0,
      grandTotal: 309_700,
      cancelledAt: null,
      cancellationReason: null,
    });
    expect(invoice.grandTotal).toBe(order.grandTotal);
    expect(invoice.data).toMatchObject({
      version: 1,
      title: "TAX INVOICE",
      invoiceNumber: invoice.invoiceNumber,
      issuedAt: invoice.issuedAt,
      orderNumber: order.orderNumber,
      placeOfSupply: "Karnataka",
      placeOfSupplyStateCode: "29",
      supplyType: "INTRA_STATE",
      seller: { shopName: "Lakshmi Silks", gstin: KARNATAKA_GSTIN, state: "Karnataka", stateCode: "29" },
      buyer: { name: order.customerName, phone: order.customerPhone, email: null },
      totals: { grandTotal: 309_700, taxTotal: 32_121 },
      notes: ["Prices are inclusive of GST."],
    });
    expect(invoice.data.lines).toEqual([
      {
        description: "Kanjivaram Silk Saree",
        sku: order.items[0]!.sku,
        hsnCode: "5007",
        quantity: 2,
        unitPrice: 149_900,
        discount: 0,
        taxableValue: 267_679,
        taxRateBps: 1200,
        cgst: 16_060,
        sgst: 16_061,
        igst: 0,
        taxAmount: 32_121,
        total: 299_800,
      },
    ]);
    expect(invoice.data.amountInWords).toBe("Rupees Three Thousand Ninety Seven Only");

    const row = await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(row).toMatchObject({ activeForOrderId: order.id, status: "ISSUED", invoiceNumber: invoice.invoiceNumber });
    expect(row.data).toEqual(invoice.data);
    expect(await invoiceSequenceValue()).toBe(1);
    expect(await getInvoice(invoice.id)).toEqual(invoice);

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "invoice.issued", entityId: invoice.id } });
    expect(audit).toMatchObject({ adminId: ctx.adminId, entityType: "invoice" });
    expect(audit.summary).toContain(invoice.invoiceNumber);
    expect(audit.summary).toContain(order.orderNumber);
    expect(audit.changes).toMatchObject({
      orderId: order.id,
      invoiceNumber: invoice.invoiceNumber,
      grandTotal: 309_700,
    });
    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(order.customerPhone);
    expect(serialized).not.toContain(order.customerName);
    expect(serialized).not.toContain("MG Road");
  });

  it("numbers invoices consecutively per financial year, whatever the prefix", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const first = await makeInvoiceOrder();
    const second = await makeInvoiceOrder({ status: "PACKED" });
    const third = await makeInvoiceOrder({ status: "DELIVERED" });

    expect((await issueInvoice(first.id, ctx)).data.invoiceNumber).toBe(expectedInvoiceNumber(1));
    expect((await issueInvoice(second.id, ctx)).data.invoiceNumber).toBe(expectedInvoiceNumber(2));
    await db.businessSettings.update({ where: { id: 1 }, data: { invoicePrefix: "LS" } });
    const renamed = await issueInvoice(third.id, ctx);
    expect(renamed.data.invoiceNumber).toBe(expectedInvoiceNumber(3, "LS"));
    expect(renamed.data.invoiceNumber).toMatch(/^LS\/\d{4}\/00003$/);
    expect(await invoiceSequenceValue()).toBe(3);
  });

  it("issues unique, gap-free numbers when several orders are invoiced at the same time", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const orders = [];
    for (let index = 0; index < 5; index += 1)
      orders.push(await makeInvoiceOrder({ lines: [{ unitPrice: 100_000 + index }] }));

    const results = await Promise.all(orders.map((order) => issueInvoice(order.id, ctx)));

    const numbers = results.map((result) => result.data.invoiceNumber).sort();
    expect(numbers).toEqual([1, 2, 3, 4, 5].map((sequence) => expectedInvoiceNumber(sequence)));
    expect(new Set(results.map((result) => result.data.orderId)).size).toBe(5);
    expect(await invoiceSequenceValue()).toBe(5);
    const rows = await db.invoice.findMany({ select: { orderId: true, activeForOrderId: true, invoiceNumber: true } });
    expect(rows).toHaveLength(5);
    for (const row of rows) expect(row.activeForOrderId).toBe(row.orderId);
  });

  it("lets only one of two simultaneous requests invoice the same order", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();

    const outcomes = await Promise.allSettled([issueInvoice(order.id, ctx), issueInvoice(order.id, ctx)]);

    const fulfilled = outcomes.filter((outcome) => outcome.status === "fulfilled");
    const rejected = outcomes.filter((outcome) => outcome.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(ConflictError);
    expect(await db.invoice.count()).toBe(1);
    // The losing request did not consume a number.
    expect(await invoiceSequenceValue()).toBe(1);
  });

  it("refuses to invoice an order that already has an issued invoice", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();
    const first = await issueInvoice(order.id, ctx);

    const second = issueInvoice(order.id, ctx);
    await expect(second).rejects.toBeInstanceOf(ConflictError);
    await expect(second).rejects.toMatchObject({
      status: 409,
      message: expect.stringContaining(first.data.invoiceNumber),
    });
    expect(await db.invoice.count()).toBe(1);
    expect(await invoiceSequenceValue()).toBe(1);
  });

  it("replays an idempotent request instead of issuing a second invoice", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();
    const key = idempotency("invoices.issue");

    const first = await issueInvoice(order.id, ctx, { idempotency: key });
    const replay = await issueInvoice(order.id, ctx, { idempotency: key });

    expect(first.replayed).toBe(false);
    expect(replay).toEqual({ data: first.data, replayed: true, status: 201 });
    expect(await db.invoice.count()).toBe(1);
    expect(await invoiceSequenceValue()).toBe(1);
    await expect(
      issueInvoice(order.id, ctx, { idempotency: { ...key, requestHash: "different-request" } }),
    ).rejects.toBeInstanceOf(IdempotencyKeyReusedError);
  });

  it("only invoices confirmed, packed, shipped and delivered orders", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const pending = await makeInvoiceOrder({ status: "PENDING" });
    const cancelled = await makeInvoiceOrder({ status: "PENDING" });
    await cancelPendingOrder(cancelled.id);
    const returned = await makeInvoiceOrder({ status: "DELIVERED" });
    await markOrderReturned(returned.id);

    await expect(issueInvoice(pending.id, ctx)).rejects.toThrow(BusinessRuleError);
    await expect(issueInvoice(pending.id, ctx)).rejects.toThrow(
      /pending\. Confirm the order before issuing an invoice/,
    );
    await expect(issueInvoice(cancelled.id, ctx)).rejects.toThrow(/is cancelled/);
    await expect(issueInvoice(returned.id, ctx)).rejects.toThrow(/has been returned/);
    expect(await invoiceSequenceValue()).toBeNull();

    for (const status of ["PACKED", "SHIPPED", "DELIVERED"] as const) {
      const order = await makeInvoiceOrder({ status });
      expect((await issueInvoice(order.id, ctx)).data.status).toBe("ISSUED");
    }
    expect(await invoiceSequenceValue()).toBe(3);
  });

  it("requires the business GSTIN to issue a tax invoice", async () => {
    const ctx = await adminContext();
    // The order was placed while the shop charged GST, but the GSTIN has since been removed.
    await gstSettings({ gstin: null });
    const order = await makeInvoiceOrder({ gstApplicable: true });

    const attempt = issueInvoice(order.id, ctx);
    await expect(attempt).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(attempt).rejects.toThrow(/GSTIN/);
    expect(await db.invoice.count()).toBe(0);
    expect(await invoiceSequenceValue()).toBeNull();

    await gstSettings();
    expect((await issueInvoice(order.id, ctx)).data.invoiceNumber).toBe(expectedInvoiceNumber(1));
  });

  it("keeps showing the GSTIN on tax invoices after GST registration is turned off, never on plain ones", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const withGst = await makeInvoiceOrder({ gstApplicable: true });
    // Registration turned off, the GSTIN kept (the owner's choice, 30 Nov 2026).
    await ensureSettings({ gstRegistered: false, gstin: KARNATAKA_GSTIN, shopName: "Lakshmi Silks" });
    const withoutGst = await makeInvoiceOrder({ gstApplicable: false });

    const taxInvoice = (await issueInvoice(withGst.id, ctx)).data;
    expect(taxInvoice.data.seller.gstin).toBe(KARNATAKA_GSTIN);
    const plainInvoice = (await issueInvoice(withoutGst.id, ctx)).data;
    expect(plainInvoice.data).toMatchObject({ title: "INVOICE", seller: { gstin: null } });

    // While registered, a plain invoice (an order placed before registering) shows it too.
    await gstSettings();
    const olderOrder = await makeInvoiceOrder({ gstApplicable: false });
    expect((await issueInvoice(olderOrder.id, ctx)).data.data.seller.gstin).toBe(KARNATAKA_GSTIN);
  });

  it("charges IGST when the order ships to another state", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder({
      lines: [{ unitPrice: 105_021 }, { unitPrice: 249_900, quantity: 2, taxRateBps: 1200 }],
      shippingAddress: MAHARASHTRA_ADDRESS,
    });

    const { data } = await issueInvoice(order.id, ctx);

    expect(data.data).toMatchObject({
      supplyType: "INTER_STATE",
      placeOfSupply: "Maharashtra",
      placeOfSupplyStateCode: "27",
    });
    expect(data.data.buyer.shippingAddress).toMatchObject({ name: "Meera Iyer", city: "Mumbai" });
    expect(data.taxTotal).toBe(order.taxTotal);
    expect(data).toMatchObject({ cgstTotal: 0, sgstTotal: 0, igstTotal: order.taxTotal });
    expect(data.taxableTotal + data.taxTotal).toBe(data.itemsSubtotal - data.discountTotal);
  });

  it("issues a plain invoice without any GST when the order was placed without GST", async () => {
    const ctx = await adminContext();
    await ensureSettings({ gstRegistered: false, gstin: null, shopName: "Lakshmi Silks" });
    const order = await makeInvoiceOrder({
      gstApplicable: false,
      lines: [{ unitPrice: 149_900, quantity: 2 }, { unitPrice: 89_999 }],
      orderDiscount: { type: "FIXED", value: 10_000 },
      shippingCharge: 5_000,
    });

    const { data } = await issueInvoice(order.id, ctx);

    expect(data).toMatchObject({
      gstApplicable: false,
      itemsSubtotal: 389_799,
      discountTotal: 10_000,
      shippingCharge: 5_000,
      taxableTotal: 379_799,
      taxTotal: 0,
      cgstTotal: 0,
      sgstTotal: 0,
      igstTotal: 0,
      grandTotal: 384_799,
    });
    expect(data.data).toMatchObject({ title: "INVOICE", supplyType: null, notes: [], seller: { gstin: null } });
    for (const line of data.data.lines)
      expect(line).toMatchObject({ taxRateBps: 0, taxAmount: 0, cgst: 0, sgst: 0, igst: 0 });
  });

  it("never re-prices an invoice from the current catalogue", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder({
      lines: [{ unitPrice: 150_000, quantity: 2, taxRateBps: 500, name: "Tussar Silk" }],
    });
    const productId = order.items[0]!.productId;
    await db.product.update({
      where: { id: productId },
      data: {
        name: "Tussar Silk (New Season)",
        sellingPrice: 190_000,
        finalPrice: 190_000,
        taxRateBps: 1200,
        hsnCode: "5208",
      },
    });

    const { data } = await issueInvoice(order.id, ctx);

    expect(data.data.lines[0]).toMatchObject({
      description: "Tussar Silk",
      hsnCode: "5007",
      unitPrice: 150_000,
      taxRateBps: 500,
      total: 300_000,
      taxAmount: order.items[0]!.taxAmount,
    });
    expect(data.grandTotal).toBe(order.grandTotal);
  });
});

describe("cancelling and re-issuing invoices", () => {
  it("cancels the issued invoice with its order, audited, and keeps the number", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();
    const issued = (await issueInvoice(order.id, ctx)).data;

    await transitionOrder(order.id, statusChange("CANCELLED", { reason: "Customer changed their mind" }), ctx);

    expect(await db.invoice.findUniqueOrThrow({ where: { id: issued.id } })).toMatchObject({
      invoiceNumber: issued.invoiceNumber,
      status: "CANCELLED",
      activeForOrderId: null,
      cancellationReason: "Order cancelled: Customer changed their mind",
    });
    const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: issued.id, action: "invoice.cancelled" } });
    expect(audit.summary).toBe(`Cancelled invoice ${issued.invoiceNumber} with order ${order.orderNumber}`);
    // The cancelled order cannot be invoiced again.
    await expect(issueInvoice(order.id, ctx)).rejects.toBeInstanceOf(BusinessRuleError);
  });

  it("cancels an invoice and re-issues the order under a new number", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();
    const original = (await issueInvoice(order.id, ctx)).data;

    const cancelled = await cancelInvoice(original.id, { reason: "Billing address was wrong" }, ctx);

    expect(cancelled).toMatchObject({
      id: original.id,
      invoiceNumber: original.invoiceNumber,
      status: "CANCELLED",
      cancellationReason: "Billing address was wrong",
      grandTotal: original.grandTotal,
    });
    expect(cancelled.cancelledAt).not.toBeNull();
    expect(cancelled.data).toEqual(original.data);
    expect((await db.invoice.findUniqueOrThrow({ where: { id: original.id } })).activeForOrderId).toBeNull();
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: "invoice.cancelled", entityId: original.id } });
    expect(audit.summary).toContain(original.invoiceNumber);
    expect(audit.changes).toMatchObject({
      status: { from: "ISSUED", to: "CANCELLED" },
      reason: "Billing address was wrong",
    });

    await expect(cancelInvoice(original.id, { reason: "Again" }, ctx)).rejects.toBeInstanceOf(
      InvalidStateTransitionError,
    );

    const reissued = (await issueInvoice(order.id, ctx)).data;
    expect(reissued.invoiceNumber).toBe(expectedInvoiceNumber(2));
    expect(reissued.id).not.toBe(original.id);
    expect(reissued.status).toBe("ISSUED");

    const list = await listInvoices({ orderId: order.id });
    expect(list.map((invoice) => [invoice.invoiceNumber, invoice.status])).toEqual([
      [reissued.invoiceNumber, "ISSUED"],
      [original.invoiceNumber, "CANCELLED"],
    ]);
    expect(list[1]).toMatchObject({ orderNumber: order.orderNumber, cancellationReason: "Billing address was wrong" });
    expect(list[0]).not.toHaveProperty("data");
    expect(await getInvoice(original.id)).toEqual(cancelled);

    // The order detail reads the active invoice through active_for_order_id.
    expect(await db.invoice.findUniqueOrThrow({ where: { activeForOrderId: order.id } })).toMatchObject({
      id: reissued.id,
    });
  });

  it("lists every invoice a page at a time, by status, month and search", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const orders = [await makeInvoiceOrder(), await makeInvoiceOrder(), await makeInvoiceOrder()];
    const issued = [];
    for (const order of orders) issued.push((await issueInvoice(order.id, ctx)).data);
    await cancelInvoice(issued[0]!.id, { reason: "Wrong address on it" }, ctx);
    const query = (input: Record<string, unknown> = {}) =>
      listAllInvoices({ page: 1, pageSize: 2, ...input } as Parameters<typeof listAllInvoices>[0]);

    const first = await query();
    expect(first.meta).toMatchObject({ total: 3, page: 1, pageSize: 2, totalPages: 2 });
    // Newest first.
    expect(first.data.map((row) => row.invoiceNumber)).toEqual([issued[2]!.invoiceNumber, issued[1]!.invoiceNumber]);
    expect((await query({ page: 2 })).data.map((row) => row.id)).toEqual([issued[0]!.id]);
    expect((await query({ status: "CANCELLED" })).data.map((row) => row.id)).toEqual([issued[0]!.id]);
    expect((await query({ status: "ISSUED" })).meta.total).toBe(2);

    const today = new Date().toISOString().slice(0, 10);
    expect((await query({ from: today, to: today, pageSize: 10 })).meta.total).toBe(3);
    expect((await query({ from: "2020-01-01", to: "2020-01-31" })).meta.total).toBe(0);

    const target = orders[1]!;
    const byOrder = await query({ search: target.orderNumber.toLowerCase() });
    expect(byOrder.data.map((row) => row.id)).toEqual([issued[1]!.id]);
    expect(byOrder.data[0]!.customerName).toBe(target.customerName);
    expect((await query({ search: issued[2]!.invoiceNumber })).data.map((row) => row.id)).toEqual([issued[2]!.id]);
  });

  it("searches invoices by customer name in any case, with % and _ matched literally", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const plain = await makeInvoiceOrder({ customerId: (await makeCustomer({ name: "Asha Rao" })).id });
    const odd = await makeInvoiceOrder({ customerId: (await makeCustomer({ name: "Asha_Rao 100%" })).id });
    const plainInvoice = (await issueInvoice(plain.id, ctx)).data;
    const oddInvoice = (await issueInvoice(odd.id, ctx)).data;
    const ids = async (search: string) =>
      (await listAllInvoices({ page: 1, pageSize: 10, search } as Parameters<typeof listAllInvoices>[0])).data.map(
        (row) => row.id,
      );

    expect(await ids("ASHA")).toEqual([oddInvoice.id, plainInvoice.id]);
    expect(await ids("a_r")).toEqual([oddInvoice.id]);
    expect(await ids("%")).toEqual([oddInvoice.id]);
    expect(await ids("INV_")).toEqual([]);
    // An invoice found both by its number and by its order is listed once.
    const both = await listAllInvoices({ page: 1, pageSize: 10, search: oddInvoice.invoiceNumber } as Parameters<
      typeof listAllInvoices
    >[0]);
    expect(both.meta.total).toBe(1);
  });

  it("lists nothing for an order without invoices and rejects unknown ids", async () => {
    const ctx = await adminContext();
    const order = await makeInvoiceOrder({ status: "PENDING" });
    expect(await listInvoices({ orderId: order.id })).toEqual([]);

    const missing = randomUUID();
    await expect(listInvoices({ orderId: missing })).rejects.toBeInstanceOf(NotFoundError);
    await expect(issueInvoice(missing, ctx)).rejects.toBeInstanceOf(NotFoundError);
    await expect(issueInvoice("not-a-uuid", ctx)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getInvoice(missing)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getInvoice("not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
    await expect(cancelInvoice(missing, { reason: "Not needed" }, ctx)).rejects.toBeInstanceOf(NotFoundError);
    await expect(renderInvoicePdf(missing)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("historical preservation and immutability", () => {
  it("keeps issued invoices unchanged when products, customers and settings change later", async () => {
    const ctx = await adminContext();
    await gstSettings({ shopName: "Lakshmi Silks" });
    const customer = await makeCustomer({ name: "Priya Sharma", email: "priya@example.com" });
    const order = await makeInvoiceOrder({
      customerId: customer.id,
      lines: [{ unitPrice: 149_900, name: "Kanjivaram Silk Saree" }],
    });
    const issued = (await issueInvoice(order.id, ctx)).data;
    const pdfBefore = pdfText((await renderInvoicePdf(issued.id)).bytes);
    expect(pdfBefore).toContain("Lakshmi Silks");
    expect(pdfBefore).toContain("Kanjivaram Silk Saree");
    expect(pdfBefore).toContain("Priya Sharma");

    await db.product.update({ where: { id: order.items[0]!.productId }, data: { name: "Renamed Saree" } });
    await db.customer.update({ where: { id: customer.id }, data: { name: "Anita Desai", email: "anita@example.com" } });
    await db.businessSettings.update({
      where: { id: 1 },
      data: {
        shopName: "Vasundhara Handlooms",
        businessPhone: "+919811111111",
        businessAddress: {
          line1: "9 Temple Road",
          city: "Mysuru",
          state: "Karnataka",
          pincode: "570001",
          country: "India",
        },
      },
    });

    expect(await getInvoice(issued.id)).toEqual(issued);
    const pdfAfter = pdfText((await renderInvoicePdf(issued.id)).bytes);
    expect(pdfAfter).toBe(pdfBefore);
    for (const changed of [
      "Renamed Saree",
      "Anita Desai",
      "Vasundhara Handlooms",
      "Temple Road",
      "anita@example.com",
    ]) {
      expect(pdfAfter).not.toContain(changed);
    }

    // A replacement invoice takes the seller details at its own issue time, but still only the
    // order's snapshots for the items and the customer.
    await cancelInvoice(issued.id, { reason: "Shop details changed" }, ctx);
    const replacement = (await issueInvoice(order.id, ctx)).data;
    expect(replacement.data.seller).toMatchObject({ shopName: "Vasundhara Handlooms", phone: "+919811111111" });
    expect(replacement.data.lines[0]?.description).toBe("Kanjivaram Silk Saree");
    expect(replacement.data.buyer).toMatchObject({ name: "Priya Sharma", email: "priya@example.com" });
    expect((await getInvoice(issued.id)).data).toEqual(issued.data);
  });

  it("rejects direct changes to an invoice's amounts or snapshot in the database", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();
    const invoice = (await issueInvoice(order.id, ctx)).data;

    const amountChange = await db.invoice
      .update({ where: { id: invoice.id }, data: { grandTotal: invoice.grandTotal + 100 } })
      .catch((error: unknown) => error);
    expect(getPgCode(amountChange)).toBe("55000");
    expect(String((amountChange as Error).message)).toMatch(/immutable/);

    const snapshotChange =
      await db.$executeRaw`UPDATE invoices SET data = jsonb_set(data, '{buyer,name}', '"Someone Else"') WHERE id = ${invoice.id}::uuid`.catch(
        (error: unknown) => error,
      );
    expect(getPgCode(snapshotChange)).toBe("55000");

    const numberChange = await db.invoice
      .update({ where: { id: invoice.id }, data: { invoiceNumber: "INV/0000/99999" } })
      .catch((error: unknown) => error);
    expect(getPgCode(numberChange)).toBe("55000");

    // The app's database user may not delete invoices at all; even the table owner is stopped by the trigger.
    const deletion = await db.invoice.delete({ where: { id: invoice.id } }).catch((error: unknown) => error);
    expect(getPgCode(deletion)).toBe("42501");
    const ownerDeletion = await queryAsOwner("DELETE FROM invoices WHERE id = $1::uuid", [invoice.id]).catch(
      (error: unknown) => error,
    );
    expect((ownerDeletion as { code?: string }).code).toBe("55000");

    await cancelInvoice(invoice.id, { reason: "Duplicate" }, ctx);
    const cancelledChange = await db.invoice
      .update({ where: { id: invoice.id }, data: { cancellationReason: "Rewritten" } })
      .catch((error: unknown) => error);
    expect(getPgCode(cancelledChange)).toBe("55000");

    const row = await db.invoice.findUniqueOrThrow({ where: { id: invoice.id } });
    expect(row).toMatchObject({
      grandTotal: invoice.grandTotal,
      invoiceNumber: invoice.invoiceNumber,
      cancellationReason: "Duplicate",
    });
    expect(row.data).toEqual(invoice.data);
  });

  it("maps an invoice-number collision to a conflict without consuming the number", async () => {
    const ctx = await adminContext();
    await gstSettings();
    // A row carrying the next number, written outside the service (e.g. a bad data import).
    const imported = await makeInvoiceOrder();
    await db.invoice.create({
      data: {
        invoiceNumber: expectedInvoiceNumber(1),
        orderId: imported.id,
        activeForOrderId: null,
        status: "CANCELLED",
        cancelledAt: new Date(),
        cancellationReason: "Imported",
        issuedAt: new Date(),
        financialYear: currentFinancialYear().label,
        gstApplicable: false,
        itemsSubtotal: 1_000,
        discountTotal: 0,
        shippingCharge: 0,
        taxableTotal: 1_000,
        taxTotal: 0,
        cgstTotal: 0,
        sgstTotal: 0,
        igstTotal: 0,
        grandTotal: 1_000,
        data: { version: 1 },
      },
    });
    const order = await makeInvoiceOrder();

    const attempt = issueInvoice(order.id, ctx);
    await expect(attempt).rejects.toBeInstanceOf(ConflictError);
    await expect(attempt).rejects.toThrow(/invoice numbering/);
    expect(await invoiceSequenceValue()).toBeNull();
    expect(await db.invoice.count({ where: { orderId: order.id } })).toBe(0);
  });
});
