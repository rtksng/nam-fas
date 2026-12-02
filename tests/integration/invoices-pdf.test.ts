import { randomUUID } from "node:crypto";

import { describe, expect, it } from "vitest";

import { db } from "@/lib/db";
import { BusinessRuleError, NotFoundError } from "@/lib/errors";
import {
  cancelInvoice,
  issueInvoice,
  renderInvoicePdf,
  renderPackingSlipPdf,
} from "@/modules/invoices/invoices.service";

import { adminContext } from "../helpers/context";
import { ensureSettings, makeCustomer, makeOrder, makeProduct, makeVariant, sampleAddress } from "../helpers/factories";
import {
  cancelPendingOrder,
  expectedInvoiceNumber,
  gstSettings,
  KARNATAKA_GSTIN,
  MAHARASHTRA_ADDRESS,
  makeInvoiceOrder,
  markOrderReturned,
} from "../helpers/invoices-fixtures";
import { isPdf, pdfPageCount, pdfText } from "../helpers/invoices-pdf-text";

describe("invoice PDFs", () => {
  it("prints a tax invoice with CGST and SGST for an intra-state order", async () => {
    const ctx = await adminContext();
    await gstSettings({ shopName: "Lakshmi Silks" });
    const order = await makeInvoiceOrder({
      lines: [{ unitPrice: 149_900, quantity: 2, taxRateBps: 1200, name: "Kanjivaram Silk Saree", hsnCode: "5007" }],
      shippingCharge: 9_900,
    });
    const invoice = (await issueInvoice(order.id, ctx)).data;

    const pdf = await renderInvoicePdf(invoice.id);

    expect(isPdf(pdf.bytes)).toBe(true);
    expect(pdf.filename).toBe(`invoice-${invoice.invoiceNumber.replaceAll("/", "-")}.pdf`);
    expect(pdfPageCount(pdf.bytes)).toBe(1);
    const text = pdfText(pdf.bytes);
    for (const expected of [
      "Lakshmi Silks",
      `GSTIN: ${KARNATAKA_GSTIN}`,
      "TAX INVOICE",
      invoice.invoiceNumber,
      order.orderNumber,
      "Place of supply",
      "Karnataka (29)",
      "Reverse charge",
      "BILL TO",
      "SHIP TO",
      order.customerName,
      "Kanjivaram Silk Saree",
      `SKU: ${order.items[0]!.sku}`,
      "5007",
      "CGST",
      "SGST",
      "160.60",
      "160.61",
      "Taxable value",
      "Amounts in ₹",
      "₹3,097.00",
      "Rupees Three Thousand Ninety Seven Only",
      "Prices are inclusive of GST.",
      "Authorised Signatory",
      "This is a computer-generated invoice.",
      "Page 1 of 1",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toContain("IGST");
    expect(text).not.toContain("CANCELLED");
  });

  it("prints IGST for an inter-state order", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder({ shippingAddress: MAHARASHTRA_ADDRESS });
    const invoice = (await issueInvoice(order.id, ctx)).data;

    const text = pdfText((await renderInvoicePdf(invoice.id)).bytes);

    expect(text).toContain("TAX INVOICE");
    expect(text).toContain("Maharashtra (27)");
    expect(text).toContain("IGST");
    expect(text).toContain("Meera Iyer");
    expect(text).not.toContain("CGST");
    expect(text).not.toContain("SGST");
  });

  it("prints a plain invoice without any GST wording when GST does not apply", async () => {
    const ctx = await adminContext();
    await ensureSettings({ gstRegistered: false, gstin: null, shopName: "Lakshmi Silks" });
    const order = await makeInvoiceOrder({
      gstApplicable: false,
      lines: [{ unitPrice: 149_900, quantity: 2 }],
      orderDiscount: { type: "FIXED", value: 10_000 },
    });
    const invoice = (await issueInvoice(order.id, ctx)).data;

    const pdf = await renderInvoicePdf(invoice.id);

    expect(isPdf(pdf.bytes)).toBe(true);
    const text = pdfText(pdf.bytes);
    expect(text).toContain("INVOICE");
    expect(text).not.toContain("TAX INVOICE");
    expect(text).not.toMatch(/\b(GST|CGST|SGST|IGST|GSTIN)\b|HSN|Taxable|Reverse charge|Place of supply/);
    expect(text).toContain("Discount");
    expect(text).toContain("-₹100.00");
    expect(text).toContain("₹2,898.00");
    expect(text).toContain("This is a computer-generated invoice.");
  });

  it("prints Hindi names and addresses, and '?' for a script its fonts do not have", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const customer = await makeCustomer({ name: "कमल राम" });
    const order = await makeInvoiceOrder({
      customerId: customer.id,
      // Hindi prints; Tamil (no font for it yet) prints as "?" instead of a broken glyph.
      shippingAddress: { ...sampleAddress, name: "कमल राम", line1: "12 MG Road सदर बाजार", city: "சென்னை" },
    });
    const invoice = (await issueInvoice(order.id, ctx)).data;

    const text = pdfText((await renderInvoicePdf(invoice.id)).bytes);
    expect(text).toContain("कमल राम");
    expect(text).toContain("12 MG Road सदर बाजार");
    expect(text).toContain("??????");
    expect(text).not.toMatch(/[஀-௿]/);
    const slip = pdfText((await renderPackingSlipPdf(order.id)).bytes);
    expect(slip).toContain("कमल राम");
  });

  it("stamps a cancelled invoice and shows the reason", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder();
    const invoice = (await issueInvoice(order.id, ctx)).data;
    await cancelInvoice(invoice.id, { reason: "Wrong billing address" }, ctx);

    const pdf = await renderInvoicePdf(invoice.id);

    expect(isPdf(pdf.bytes)).toBe(true);
    const text = pdfText(pdf.bytes);
    expect(text).toContain("CANCELLED on");
    expect(text).toContain("Reason: Wrong billing address");
    expect(text).toContain(invoice.invoiceNumber);
    expect(text.match(/CANCELLED/g)?.length).toBeGreaterThanOrEqual(2);
  });

  it("continues long invoices on further pages with a footer on every page", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const { product, variant } = await makeProduct({ name: "Patola Silk", stock: 10, sellingPrice: 120_000 });
    const lines = [{ variantId: variant.id, quantity: 1 }];
    for (let index = 1; index < 36; index += 1) {
      const extra = await makeVariant(product.id, { name: `Design ${index}`, stock: 5 });
      lines.push({ variantId: extra.id, quantity: 1 });
    }
    const order = await makeOrder({ lines, status: "CONFIRMED", gstApplicable: true });
    const invoice = (await issueInvoice(order.id, ctx)).data;
    expect(invoice.data.lines).toHaveLength(36);

    const pdf = await renderInvoicePdf(invoice.id);

    const pages = pdfPageCount(pdf.bytes);
    expect(pages).toBeGreaterThanOrEqual(2);
    const text = pdfText(pdf.bytes);
    for (let page = 1; page <= pages; page += 1) expect(text).toContain(`Page ${page} of ${pages}`);
    expect(text.match(/This is a computer-generated invoice\./g)?.length).toBe(pages);
    expect(text.split(`TAX INVOICE ${invoice.invoiceNumber} (continued)`).length - 1).toBe(pages - 1);
    expect(text).toContain("Patola Silk - Design 35");
    expect(text).toContain("Grand total");
  });
});

describe("packing slips", () => {
  it("prints the ship-to block, items with tick boxes and notes, without any prices", async () => {
    await ensureSettings({ shopName: "Lakshmi Silks" });
    await db.businessSettings.update({
      where: { id: 1 },
      data: {
        businessPhone: "+919800000000",
        pickupAddress: {
          line1: "Warehouse 7, Silk Board",
          city: "Bengaluru",
          state: "Karnataka",
          pincode: "560068",
          country: "India",
        },
      },
    });
    const order = await makeInvoiceOrder({
      status: "CONFIRMED",
      lines: [
        { unitPrice: 149_900, quantity: 2, name: "Kanjivaram Silk Saree" },
        { unitPrice: 89_900, quantity: 1, name: "Chanderi Cotton Saree" },
      ],
      customerNotes: "Please gift wrap",
    });

    const pdf = await renderPackingSlipPdf(order.id);

    expect(isPdf(pdf.bytes)).toBe(true);
    expect(pdf.filename).toBe(`packing-slip-${order.orderNumber}.pdf`);
    const text = pdfText(pdf.bytes);
    for (const expected of [
      "Lakshmi Silks",
      "Warehouse 7, Silk Board",
      "PACKING SLIP",
      order.orderNumber,
      "SHIP TO",
      "Priya Sharma",
      "12 MG Road",
      "Phone: +91 98765 43210",
      "Kanjivaram Silk Saree",
      "Chanderi Cotton Saree",
      order.items[0]!.sku,
      order.items[1]!.sku,
      "[ ]",
      "Total units: 3",
      "Customer notes",
      "Please gift wrap",
      "Packed by",
      "Checked by",
      "Page 1 of 1",
    ]) {
      expect(text).toContain(expected);
    }
    expect(text).not.toMatch(/Rs\.|1,499|899\.00|Grand total/);
  });

  it("prints for shipped and delivered orders and uses the order's current shipping address", async () => {
    await ensureSettings();
    const shipped = await makeInvoiceOrder({ status: "SHIPPED", shippingAddress: MAHARASHTRA_ADDRESS });
    const delivered = await makeInvoiceOrder({ status: "DELIVERED" });

    const shippedText = pdfText((await renderPackingSlipPdf(shipped.id)).bytes);
    expect(shippedText).toContain("Meera Iyer");
    expect(shippedText).toContain("Mumbai, Maharashtra - 400002");
    expect(isPdf((await renderPackingSlipPdf(delivered.id)).bytes)).toBe(true);
  });

  it("is refused for pending, cancelled and returned orders", async () => {
    await ensureSettings();
    const pending = await makeInvoiceOrder({ status: "PENDING" });
    const cancelled = await makeInvoiceOrder({ status: "PENDING" });
    await cancelPendingOrder(cancelled.id);
    const returned = await makeInvoiceOrder({ status: "DELIVERED" });
    await markOrderReturned(returned.id);

    await expect(renderPackingSlipPdf(pending.id)).rejects.toBeInstanceOf(BusinessRuleError);
    await expect(renderPackingSlipPdf(pending.id)).rejects.toThrow(/Confirm the order before printing a packing slip/);
    await expect(renderPackingSlipPdf(cancelled.id)).rejects.toThrow(/cancelled, so there is nothing to pack/);
    await expect(renderPackingSlipPdf(returned.id)).rejects.toThrow(/returned, so there is nothing to pack/);
    await expect(renderPackingSlipPdf(randomUUID())).rejects.toBeInstanceOf(NotFoundError);
    await expect(renderPackingSlipPdf("not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("does not depend on an invoice being issued", async () => {
    const ctx = await adminContext();
    await gstSettings();
    const order = await makeInvoiceOrder({ status: "PACKED" });
    expect(isPdf((await renderPackingSlipPdf(order.id)).bytes)).toBe(true);
    const invoice = (await issueInvoice(order.id, ctx)).data;
    expect(invoice.invoiceNumber).toBe(expectedInvoiceNumber(1));
    expect(isPdf((await renderPackingSlipPdf(order.id)).bytes)).toBe(true);
  });
});
