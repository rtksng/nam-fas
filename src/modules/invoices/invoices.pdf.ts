import "server-only";

import { formatDate, formatDateOnly } from "@/lib/datetime";
import { formatBps } from "@/lib/money";
import {
  createPdf,
  drawKeyValueRows,
  drawTable,
  FONT,
  formatPdfMoney,
  pdfCurrency,
  type PdfDoc,
  renderPdf,
  sanitizePdfText,
  type TableColumn,
} from "@/lib/pdf";
import { formatAddressLines, type PostalAddress } from "@/lib/validation/address";
import { formatPhone } from "@/lib/validation/phone";

import type { InvoiceLine, InvoiceRecipientAddress, InvoiceSnapshot } from "./invoices.rules";

/**
 * Invoice and packing-slip PDFs (A4, the Noto fonts of lib/pdf: money prints with ₹, and Hindi names
 * and addresses print too). The invoice is drawn ONLY from the stored snapshot and the cancellation
 * fields, so re-printing an old invoice always shows exactly what was issued.
 */

const COLORS = { text: "#000000", muted: "#555555", rule: "#999999", cancelled: "#c62828" } as const;

export const COMPUTER_GENERATED_NOTE = "This is a computer-generated invoice.";

export interface InvoiceDocumentInput {
  snapshot: InvoiceSnapshot;
  status: "ISSUED" | "CANCELLED";
  cancelledAt: Date | null;
  cancellationReason: string | null;
}

export interface PackingSlipItem {
  description: string;
  sku: string;
  quantity: number;
}

export interface PackingSlipData {
  orderNumber: string;
  placedAt: Date;
  timeZone: string;
  shopName: string;
  shopPhone: string | null;
  /** Pickup address (or the business address when no pickup address is set). */
  fromAddress: PostalAddress | null;
  shipTo: InvoiceRecipientAddress;
  items: PackingSlipItem[];
  customerNotes: string | null;
}

// ───────────── Drawing helpers ─────────────

function contentBox(doc: PdfDoc): { left: number; width: number; right: number } {
  const left = doc.page.margins.left;
  const width = doc.page.width - left - doc.page.margins.right;
  return { left, width, right: left + width };
}

/** Starts a new page when fewer than `height` points remain above the bottom margin. */
function ensureSpace(doc: PdfDoc, height: number): void {
  if (doc.y + height > doc.page.height - doc.page.margins.bottom) doc.addPage();
}

function horizontalRule(doc: PdfDoc, gapAfter = 8): void {
  const { left, right } = contentBox(doc);
  doc.moveTo(left, doc.y).lineTo(right, doc.y).lineWidth(0.5).stroke(COLORS.rule);
  doc.y += gapAfter;
}

const plainAmountFormatter = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** Table cell amount without currency symbol (the table caption names the currency): 123450 → "1,234.50". */
function amount(paise: number): string {
  return plainAmountFormatter.format(paise / 100);
}

/**
 * Writes one line of text centred in the content box WITHOUT pdfkit's line wrapper (no width option),
 * so text placed inside the bottom margin never triggers an automatic page break.
 */
function writeCentered(doc: PdfDoc, text: string, y: number): void {
  const { left, width } = contentBox(doc);
  const textWidth = doc.widthOfString(text);
  doc.text(text, left + Math.max(0, (width - textWidth) / 2), y, { lineBreak: false });
}

/**
 * Every page: footer with an optional note and "Page n of m"; pages after the first also get a
 * "<document> (continued)" line in the top margin. Requires bufferPages (set by createPdf).
 * (Text is placed without a width so pdfkit never starts a new page for it.)
 */
function drawPageDecorations(doc: PdfDoc, options: { note: string | null; continuation: string }): void {
  const range = doc.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index += 1) {
    doc.switchToPage(index);
    doc.font(FONT.regular).fontSize(8).fillColor(COLORS.muted);
    if (index > range.start) {
      doc.text(
        sanitizePdfText(`${options.continuation} (continued)`),
        doc.page.margins.left,
        doc.page.margins.top - 18,
        {
          lineBreak: false,
        },
      );
    }
    const y = doc.page.height - doc.page.margins.bottom + 8;
    if (options.note) writeCentered(doc, sanitizePdfText(options.note), y);
    writeCentered(doc, `Page ${index - range.start + 1} of ${range.count}`, options.note ? y + 11 : y);
    doc.fillColor(COLORS.text);
  }
}

/** Large diagonal stamp (e.g. "CANCELLED") across every page. */
function stampPages(doc: PdfDoc, text: string): void {
  const range = doc.bufferedPageRange();
  for (let index = range.start; index < range.start + range.count; index += 1) {
    doc.switchToPage(index);
    const centerX = doc.page.width / 2;
    const centerY = doc.page.height / 2;
    doc.save();
    doc.rotate(-30, { origin: [centerX, centerY] });
    doc.font(FONT.bold).fontSize(96).fillColor(COLORS.cancelled).fillOpacity(0.18);
    doc.text(text, centerX - doc.widthOfString(text) / 2, centerY - 48, { lineBreak: false });
    doc.restore();
    doc.fillColor(COLORS.text).fillOpacity(1);
  }
}

/** Label/value rows (label muted, value bold and right-aligned) used in document headers. */
function drawMetaRows(doc: PdfDoc, rows: [label: string, value: string][], x: number, width: number): void {
  const labelWidth = 82;
  for (const [label, value] of rows) {
    const y = doc.y;
    doc
      .font(FONT.regular)
      .fontSize(9)
      .fillColor(COLORS.muted)
      .text(sanitizePdfText(label), x, y, { width: labelWidth });
    const labelBottom = doc.y;
    doc
      .font(FONT.bold)
      .fillColor(COLORS.text)
      .text(sanitizePdfText(value), x + labelWidth, y, { width: width - labelWidth, align: "right" });
    doc.y = Math.max(labelBottom, doc.y) + 1;
  }
}

function stateWithCode(state: string, code: string | null): string {
  return code ? `${state} (${code})` : state;
}

/** Name, address, phone (and optional extra lines) of a recipient. Returns the y position below it. */
function drawRecipientBlock(
  doc: PdfDoc,
  heading: string,
  address: InvoiceRecipientAddress,
  extraLines: string[],
  box: { x: number; y: number; width: number; nameSize?: number; textSize?: number },
): number {
  const { x, width } = box;
  doc.font(FONT.bold).fontSize(8).fillColor(COLORS.muted).text(heading, x, box.y, { width });
  doc
    .fillColor(COLORS.text)
    .font(FONT.bold)
    .fontSize(box.nameSize ?? 10)
    .text(sanitizePdfText(address.name), x, doc.y, { width });
  doc.font(FONT.regular).fontSize(box.textSize ?? 9);
  for (const line of formatAddressLines(address)) doc.text(sanitizePdfText(line), x, doc.y, { width });
  if (address.phone) doc.text(`Phone: ${formatPhone(address.phone)}`, x, doc.y, { width });
  for (const line of extraLines) doc.text(sanitizePdfText(line), x, doc.y, { width });
  return doc.y;
}

// ───────────── Invoice ─────────────

function drawInvoiceHeader(doc: PdfDoc, snapshot: InvoiceSnapshot): void {
  const { left, width } = contentBox(doc);
  const top = doc.page.margins.top;
  const sellerWidth = width * 0.56;
  const metaX = left + width * 0.58;
  const metaWidth = width * 0.42;
  const { seller } = snapshot;

  doc
    .font(FONT.bold)
    .fontSize(15)
    .fillColor(COLORS.text)
    .text(sanitizePdfText(seller.shopName), left, top, { width: sellerWidth });
  doc.font(FONT.regular).fontSize(9);
  for (const line of formatAddressLines(seller.address))
    doc.text(sanitizePdfText(line), left, doc.y, { width: sellerWidth });
  if (seller.phone) doc.text(`Phone: ${formatPhone(seller.phone)}`, left, doc.y, { width: sellerWidth });
  if (seller.email) doc.text(sanitizePdfText(`Email: ${seller.email}`), left, doc.y, { width: sellerWidth });
  if (seller.gstin) {
    doc.font(FONT.bold).text(sanitizePdfText(`GSTIN: ${seller.gstin}`), left, doc.y, { width: sellerWidth });
    doc.font(FONT.regular);
  }
  if (snapshot.gstApplicable && seller.state) {
    doc.text(sanitizePdfText(`State: ${stateWithCode(seller.state, seller.stateCode)}`), left, doc.y, {
      width: sellerWidth,
    });
  }
  const sellerBottom = doc.y;

  doc.font(FONT.bold).fontSize(18).text(snapshot.title, metaX, top, { width: metaWidth, align: "right" });
  doc.y += 6;
  const rows: [string, string][] = [
    ["Invoice no.", snapshot.invoiceNumber],
    ["Invoice date", formatDateOnly(snapshot.invoiceDate)],
    ["Order no.", snapshot.orderNumber],
    ["Order date", formatDateOnly(snapshot.orderDate)],
  ];
  if (snapshot.gstApplicable) {
    // GST-only fields (CGST Rule 46): place of supply with its state code, reverse charge.
    const placeOfSupply = snapshot.placeOfSupply
      ? stateWithCode(snapshot.placeOfSupply, snapshot.placeOfSupplyStateCode)
      : "-";
    rows.push(["Place of supply", placeOfSupply], ["Reverse charge", "No"]);
  }
  drawMetaRows(doc, rows, metaX, metaWidth);

  doc.x = left;
  doc.y = Math.max(sellerBottom, doc.y) + 10;
}

function invoiceColumns(snapshot: InvoiceSnapshot): TableColumn<InvoiceLine & { index: number }>[] {
  type Row = InvoiceLine & { index: number };
  const item = (width: number): TableColumn<Row> => ({
    header: "Item",
    width,
    value: (row) => `${row.description}\nSKU: ${row.sku}`,
  });
  const money = (header: string, width: number, pick: (row: Row) => number): TableColumn<Row> => ({
    header,
    width,
    align: "right",
    value: (row) => amount(pick(row)),
  });

  if (!snapshot.gstApplicable) {
    // No GST columns, rates or amounts at all when GST does not apply.
    return [
      { header: "#", width: 20, align: "center", value: (row) => String(row.index) },
      item(255),
      { header: "Qty", width: 40, align: "right", value: (row) => String(row.quantity) },
      money("Unit price", 65, (row) => row.unitPrice),
      money("Discount", 60, (row) => row.discount),
      money("Total", 75, (row) => row.total),
    ];
  }

  const intraState = snapshot.supplyType === "INTRA_STATE";
  const w = intraState
    ? { item: 125, hsn: 36, qty: 24, unit: 50, discount: 42, taxable: 52, rate: 30, total: 54 }
    : { item: 145, hsn: 40, qty: 26, unit: 54, discount: 46, taxable: 56, rate: 32, total: 52 };
  return [
    { header: "#", width: 18, align: "center", value: (row) => String(row.index) },
    item(w.item),
    { header: "HSN", width: w.hsn, value: (row) => row.hsnCode ?? "-" },
    { header: "Qty", width: w.qty, align: "right", value: (row) => String(row.quantity) },
    money("Unit price", w.unit, (row) => row.unitPrice),
    money("Discount", w.discount, (row) => row.discount),
    money("Taxable value", w.taxable, (row) => row.taxableValue),
    { header: "GST rate", width: w.rate, align: "right", value: (row) => formatBps(row.taxRateBps) },
    ...(intraState
      ? [money("CGST", 42, (row) => row.cgst), money("SGST", 42, (row) => row.sgst)]
      : [money("IGST", 46, (row) => row.igst)]),
    money("Total", w.total, (row) => row.total),
  ];
}

function drawInvoiceTotals(doc: PdfDoc, snapshot: InvoiceSnapshot): void {
  const { left, right } = contentBox(doc);
  const { totals } = snapshot;
  ensureSpace(doc, 100);
  const top = doc.y;

  drawKeyValueRows(
    doc,
    [
      { label: "Items subtotal", value: formatPdfMoney(totals.itemsSubtotal) },
      ...(totals.discountTotal > 0 ? [{ label: "Discount", value: formatPdfMoney(-totals.discountTotal) }] : []),
      { label: "Shipping charges", value: formatPdfMoney(totals.shippingCharge) },
      ...(totals.codFee > 0 ? [{ label: "Cash on delivery fee", value: formatPdfMoney(totals.codFee) }] : []),
      { label: "Grand total", value: formatPdfMoney(totals.grandTotal), bold: true },
    ],
    { x: right - 250, labelWidth: 150, valueWidth: 100, fontSize: 9 },
  );
  const totalsBottom = doc.y;

  let gstBottom = top;
  if (snapshot.gstApplicable) {
    doc
      .font(FONT.bold)
      .fontSize(8)
      .fillColor(COLORS.muted)
      .text("GST INCLUDED IN THE PRICES", left, top, { width: 220 });
    doc.fillColor(COLORS.text);
    doc.y += 2;
    const taxRows =
      snapshot.supplyType === "INTRA_STATE"
        ? [
            { label: "CGST", value: formatPdfMoney(totals.cgstTotal) },
            { label: "SGST", value: formatPdfMoney(totals.sgstTotal) },
          ]
        : [{ label: "IGST", value: formatPdfMoney(totals.igstTotal) }];
    drawKeyValueRows(
      doc,
      [
        { label: "Taxable value", value: formatPdfMoney(totals.taxableTotal) },
        ...taxRows,
        { label: "Total GST", value: formatPdfMoney(totals.taxTotal), bold: true },
      ],
      { x: left, labelWidth: 90, valueWidth: 100, fontSize: 9 },
    );
    gstBottom = doc.y;
  }

  doc.x = left;
  doc.y = Math.max(totalsBottom, gstBottom) + 6;
}

/** Renders an invoice PDF from its stored snapshot (with a CANCELLED stamp when cancelled). */
export async function renderInvoiceDocument(input: InvoiceDocumentInput): Promise<Uint8Array> {
  const { snapshot } = input;
  const doc = createPdf({ title: `${snapshot.title} ${snapshot.invoiceNumber}` });
  const { left, width, right } = contentBox(doc);

  drawInvoiceHeader(doc, snapshot);

  if (input.status === "CANCELLED") {
    const when = input.cancelledAt ? ` on ${formatDate(input.cancelledAt, snapshot.timeZone)}` : "";
    const reason = input.cancellationReason ? ` Reason: ${input.cancellationReason}` : "";
    doc
      .font(FONT.bold)
      .fontSize(10)
      .fillColor(COLORS.cancelled)
      .text(sanitizePdfText(`CANCELLED${when}.${reason}`), left, doc.y, { width });
    doc.fillColor(COLORS.text);
    doc.y += 6;
  }

  horizontalRule(doc);
  const partiesTop = doc.y;
  const columnWidth = (width - 20) / 2;
  const { buyer } = snapshot;
  const billBottom = drawRecipientBlock(
    doc,
    "BILL TO",
    buyer.billingAddress,
    buyer.email ? [`Email: ${buyer.email}`] : [],
    { x: left, y: partiesTop, width: columnWidth },
  );
  const shipBottom = drawRecipientBlock(doc, "SHIP TO", buyer.shippingAddress, [], {
    x: left + columnWidth + 20,
    y: partiesTop,
    width: columnWidth,
  });
  doc.x = left;
  doc.y = Math.max(billBottom, shipBottom) + 10;

  ensureSpace(doc, 70);
  doc
    .font(FONT.regular)
    .fontSize(8)
    .fillColor(COLORS.muted)
    .text(`Amounts in ${pdfCurrency()}`, left, doc.y, { width, align: "right" });
  doc.fillColor(COLORS.text);
  drawTable(
    doc,
    invoiceColumns(snapshot),
    snapshot.lines.map((line, index) => ({ ...line, index: index + 1 })),
    { fontSize: snapshot.gstApplicable ? 7.5 : 8.5 },
  );

  drawInvoiceTotals(doc, snapshot);

  ensureSpace(doc, 40);
  doc.font(FONT.bold).fontSize(9).text("Amount in words: ", left, doc.y, { width, continued: true });
  doc.font(FONT.regular).text(sanitizePdfText(snapshot.amountInWords));
  for (const note of snapshot.notes) {
    doc
      .font(FONT.italic)
      .fontSize(8.5)
      .text(sanitizePdfText(note), left, doc.y + 4, { width });
  }

  ensureSpace(doc, 60);
  const signatureTop = doc.y + 16;
  doc
    .font(FONT.bold)
    .fontSize(9)
    .text(sanitizePdfText(`For ${snapshot.seller.shopName}`), right - 220, signatureTop, {
      width: 220,
      align: "right",
    });
  doc
    .font(FONT.regular)
    .fontSize(8.5)
    .text("Authorised Signatory", right - 220, signatureTop + 34, { width: 220, align: "right" });

  if (input.status === "CANCELLED") stampPages(doc, "CANCELLED");
  drawPageDecorations(doc, {
    note: COMPUTER_GENERATED_NOTE,
    continuation: `${snapshot.title} ${snapshot.invoiceNumber}`,
  });
  return renderPdf(doc);
}

// ───────────── Packing slip ─────────────

/** Packing slip (no prices): ship-to block, items with tick boxes, customer notes and sign-off lines. */
export async function renderPackingSlipDocument(data: PackingSlipData): Promise<Uint8Array> {
  const doc = createPdf({ title: `Packing slip ${data.orderNumber}` });
  const { left, width, right } = contentBox(doc);
  const top = doc.page.margins.top;
  const shopWidth = width * 0.56;
  const metaX = left + width * 0.58;
  const metaWidth = width * 0.42;

  doc
    .font(FONT.bold)
    .fontSize(14)
    .fillColor(COLORS.text)
    .text(sanitizePdfText(data.shopName), left, top, { width: shopWidth });
  doc.font(FONT.regular).fontSize(9);
  for (const line of formatAddressLines(data.fromAddress))
    doc.text(sanitizePdfText(line), left, doc.y, { width: shopWidth });
  if (data.shopPhone) doc.text(`Phone: ${formatPhone(data.shopPhone)}`, left, doc.y, { width: shopWidth });
  const shopBottom = doc.y;

  doc.font(FONT.bold).fontSize(18).text("PACKING SLIP", metaX, top, { width: metaWidth, align: "right" });
  doc.y += 6;
  drawMetaRows(
    doc,
    [
      ["Order no.", data.orderNumber],
      ["Order date", formatDate(data.placedAt, data.timeZone)],
    ],
    metaX,
    metaWidth,
  );
  doc.x = left;
  doc.y = Math.max(shopBottom, doc.y) + 10;
  horizontalRule(doc);

  const shipBottom = drawRecipientBlock(doc, "SHIP TO", data.shipTo, [], {
    x: left,
    y: doc.y,
    width,
    nameSize: 13,
    textSize: 11,
  });
  doc.x = left;
  doc.y = shipBottom + 12;

  ensureSpace(doc, 60);
  drawTable(
    doc,
    [
      { header: "Packed", width: 50, align: "center", value: () => "[   ]" },
      {
        header: "#",
        width: 22,
        align: "center",
        value: (row: PackingSlipItem & { index: number }) => String(row.index),
      },
      { header: "Item", width: 228, value: (row) => row.description },
      { header: "SKU", width: 160, value: (row) => row.sku },
      { header: "Qty", width: 55, align: "right", value: (row) => String(row.quantity) },
    ],
    data.items.map((item, index) => ({ ...item, index: index + 1 })),
    { fontSize: 10 },
  );
  const units = data.items.reduce((total, item) => total + item.quantity, 0);
  ensureSpace(doc, 20);
  doc.font(FONT.bold).fontSize(10).text(`Total units: ${units}`, left, doc.y, { width, align: "right" });

  if (data.customerNotes) {
    ensureSpace(doc, 40);
    doc.y += 8;
    doc.font(FONT.bold).fontSize(9).text("Customer notes", left, doc.y, { width });
    doc.font(FONT.regular).fontSize(10).text(sanitizePdfText(data.customerNotes), left, doc.y, { width });
  }

  ensureSpace(doc, 50);
  const signY = doc.y + 30;
  doc.font(FONT.regular).fontSize(10);
  const half = (width - 30) / 2;
  for (const [label, x] of [
    ["Packed by", left],
    ["Checked by", left + half + 30],
  ] as const) {
    doc.text(label, x, signY, { width: 70 });
    doc
      .moveTo(x + 70, signY + 10)
      .lineTo(Math.min(x + half, right), signY + 10)
      .lineWidth(0.5)
      .stroke(COLORS.text);
  }
  doc.x = left;
  doc.y = signY + 20;

  drawPageDecorations(doc, { note: null, continuation: `Packing slip ${data.orderNumber}` });
  return renderPdf(doc);
}
