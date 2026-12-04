import "server-only";

import { type InvoiceStatus, Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { pageMeta, pageToSkipTake, type Paginated } from "@/lib/api/pagination";
import { endOfZonedDayExclusive, startOfZonedDay } from "@/lib/datetime";
import { db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, ConflictError, InvalidStateTransitionError, NotFoundError } from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { containsLikePattern } from "@/lib/like-pattern";
import { type IdempotencyContext, type IdempotentResult, runIdempotent } from "@/lib/idempotency";
import { formatINR } from "@/lib/money";
import { nextSequenceValue } from "@/lib/sequences";
import { recordAudit } from "@/modules/audit/audit.service";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { isUuid, lockOrder } from "@/modules/orders/orders.core";
import { parseAddressSnapshot } from "@/modules/orders/orders.lines";
import { getBusinessStateName, getSettings } from "@/modules/settings/settings.service";

import { renderInvoiceDocument, renderPackingSlipDocument } from "./invoices.pdf";
import {
  buildInvoiceSnapshot,
  describeInvoiceItem,
  formatInvoiceNumber,
  invoiceBlockedReason,
  invoiceNumberingPeriod,
  invoicePdfFilename,
  InvoiceRuleError,
  type InvoiceSnapshot,
  packingSlipBlockedReason,
  packingSlipFilename,
  parseInvoiceSnapshot,
} from "./invoices.rules";
import type { CancelInvoice, ListInvoicesQuery } from "./invoices.schemas";
import type { InvoiceDto, InvoiceListRowDto, InvoiceSummaryDto, PdfFile } from "./invoices.types";

/**
 * Invoices (project.md §13): issue an immutable invoice snapshot with a gap-free number per Indian
 * financial year, cancel it (numbers are never reused; a new invoice can then be issued), list/read
 * invoices and render invoice PDFs and packing slips. Writes lock the order row first (same lock order
 * everywhere), re-check the state inside the transaction and are audited.
 */

const invoiceSummarySelect = {
  id: true,
  invoiceNumber: true,
  orderId: true,
  status: true,
  issuedAt: true,
  financialYear: true,
  gstApplicable: true,
  taxTotal: true,
  grandTotal: true,
  cancelledAt: true,
  cancellationReason: true,
  createdAt: true,
} satisfies Prisma.InvoiceSelect;

const invoiceSelect = {
  ...invoiceSummarySelect,
  itemsSubtotal: true,
  discountTotal: true,
  shippingCharge: true,
  codFee: true,
  taxableTotal: true,
  cgstTotal: true,
  sgstTotal: true,
  igstTotal: true,
  data: true,
  order: { select: { orderNumber: true } },
} satisfies Prisma.InvoiceSelect;

type InvoiceSummaryRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSummarySelect }>;
type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof invoiceSelect }>;

/** The order's own snapshots — the only order data an invoice is built from. */
const orderSnapshotSelect = {
  id: true,
  orderNumber: true,
  placedAt: true,
  customerName: true,
  customerPhone: true,
  customerEmail: true,
  shippingAddress: true,
  billingAddress: true,
  gstApplicable: true,
  itemsSubtotal: true,
  orderDiscountAmount: true,
  shippingCharge: true,
  codFee: true,
  taxTotal: true,
  grandTotal: true,
  items: {
    select: {
      productName: true,
      variantName: true,
      sku: true,
      hsnCode: true,
      quantity: true,
      unitFinalPrice: true,
      orderDiscountShare: true,
      lineTotal: true,
      taxRateBps: true,
      taxableValue: true,
      taxAmount: true,
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderSelect;

function toSummaryDto(row: InvoiceSummaryRow, orderNumber: string): InvoiceSummaryDto {
  return {
    id: row.id,
    invoiceNumber: row.invoiceNumber,
    orderId: row.orderId,
    orderNumber,
    status: row.status,
    issuedAt: row.issuedAt.toISOString(),
    financialYear: row.financialYear,
    gstApplicable: row.gstApplicable,
    taxTotal: row.taxTotal,
    grandTotal: row.grandTotal,
    cancelledAt: row.cancelledAt?.toISOString() ?? null,
    cancellationReason: row.cancellationReason,
    createdAt: row.createdAt.toISOString(),
  };
}

function toInvoiceDto(row: InvoiceRow): InvoiceDto {
  return {
    ...toSummaryDto(row, row.order.orderNumber),
    itemsSubtotal: row.itemsSubtotal,
    discountTotal: row.discountTotal,
    shippingCharge: row.shippingCharge,
    codFee: row.codFee,
    taxableTotal: row.taxableTotal,
    cgstTotal: row.cgstTotal,
    sgstTotal: row.sgstTotal,
    igstTotal: row.igstTotal,
    data: parseInvoiceSnapshot(row.data),
  };
}

/** Runs pure invoice rules, turning their violations into BusinessRuleErrors (422). */
function applyRules<T>(build: () => T): T {
  try {
    return build();
  } catch (error) {
    if (error instanceof InvoiceRuleError) throw new BusinessRuleError(error.message);
    throw error;
  }
}

/**
 * Maps a unique-index race at the invoice insert to a friendly 409. The order lock makes the
 * active-invoice race practically impossible and the sequence makes numbers unique, so these surface
 * only if the data was changed outside this service; the transaction has been rolled back by then.
 */
function mapIssueConflict(error: unknown): unknown {
  if (isUniqueViolation(error, "active_for_order_id") || isUniqueViolation(error, "activeForOrderId")) {
    return new ConflictError("This order already has an issued invoice. Refresh the order to see it.", {
      cause: error,
    });
  }
  if (isUniqueViolation(error, "invoice_number") || isUniqueViolation(error, "invoiceNumber")) {
    return new ConflictError(
      "The next invoice number is already used by another invoice, so no invoice was issued. The invoice numbering must be corrected before more invoices can be issued.",
      { cause: error },
    );
  }
  return error;
}

async function issueInvoiceTx(tx: Tx, orderId: string, ctx: ServiceContext): Promise<InvoiceDto> {
  const locked = await lockOrder(tx, orderId);
  const blocked = invoiceBlockedReason(locked.status, locked.orderNumber);
  if (blocked) throw new BusinessRuleError(blocked);

  const active = await tx.invoice.findUnique({
    where: { activeForOrderId: locked.id },
    select: { invoiceNumber: true },
  });
  if (active) {
    throw new ConflictError(
      `Order ${locked.orderNumber} already has invoice ${active.invoiceNumber}. Cancel that invoice first if a corrected one is needed.`,
      { details: { invoiceNumber: active.invoiceNumber } },
    );
  }

  const order = await tx.order.findUniqueOrThrow({ where: { id: locked.id }, select: orderSnapshotSelect });
  const settings = await getSettings(tx);
  if (order.gstApplicable && !settings.gstin) {
    throw new BusinessRuleError(
      `Order ${order.orderNumber} includes GST, so its tax invoice must show the business GSTIN. Add the GSTIN in Settings, then issue the invoice.`,
    );
  }
  const shippingAddress = parseAddressSnapshot(order.shippingAddress);
  if (!shippingAddress) {
    throw new BusinessRuleError(`Order ${order.orderNumber} has no shipping address, so it cannot be invoiced.`);
  }

  // Take the number as late as possible: the sequence row stays locked until this transaction ends.
  const issuedAt = new Date();
  const period = invoiceNumberingPeriod(issuedAt, settings.timeZone);
  const sequence = await nextSequenceValue(tx, period.sequenceKey);
  const snapshot: InvoiceSnapshot = applyRules(() =>
    buildInvoiceSnapshot({
      invoiceNumber: formatInvoiceNumber(settings.invoicePrefix, period.financialYearShort, sequence),
      issuedAt,
      timeZone: settings.timeZone,
      order: {
        orderNumber: order.orderNumber,
        placedAt: order.placedAt,
        customerName: order.customerName,
        customerPhone: order.customerPhone,
        customerEmail: order.customerEmail,
        shippingAddress,
        billingAddress: parseAddressSnapshot(order.billingAddress),
        gstApplicable: order.gstApplicable,
        itemsSubtotal: order.itemsSubtotal,
        orderDiscountAmount: order.orderDiscountAmount,
        shippingCharge: order.shippingCharge,
        codFee: order.codFee,
        taxTotal: order.taxTotal,
        grandTotal: order.grandTotal,
        items: order.items,
      },
      seller: {
        shopName: settings.shopName,
        address: settings.businessAddress ?? settings.pickupAddress,
        phone: settings.businessPhone,
        email: settings.businessEmail,
        // Tax invoices always show the GSTIN; plain ones only while the business is GST-registered (the
        // GSTIN is kept when registration is turned off: the owner's choice, 30 Nov 2026).
        gstin: order.gstApplicable || settings.gstRegistered ? settings.gstin : null,
        state: getBusinessStateName(settings),
      },
    }),
  );

  const { totals } = snapshot;
  const created = await tx.invoice.create({
    data: {
      invoiceNumber: snapshot.invoiceNumber,
      orderId: order.id,
      activeForOrderId: order.id,
      status: "ISSUED",
      issuedAt,
      financialYear: snapshot.financialYear,
      gstApplicable: snapshot.gstApplicable,
      itemsSubtotal: totals.itemsSubtotal,
      discountTotal: totals.discountTotal,
      shippingCharge: totals.shippingCharge,
      codFee: totals.codFee,
      taxableTotal: totals.taxableTotal,
      taxTotal: totals.taxTotal,
      cgstTotal: totals.cgstTotal,
      sgstTotal: totals.sgstTotal,
      igstTotal: totals.igstTotal,
      grandTotal: totals.grandTotal,
      data: snapshot,
    },
    select: invoiceSelect,
  });

  await recordAudit(tx, ctx, {
    action: "invoice.issued",
    entityType: "invoice",
    entityId: created.id,
    summary: `Issued invoice ${snapshot.invoiceNumber} for order ${order.orderNumber} (${formatINR(totals.grandTotal)})`,
    changes: {
      orderId: order.id,
      invoiceNumber: snapshot.invoiceNumber,
      financialYear: snapshot.financialYear,
      gstApplicable: snapshot.gstApplicable,
      supplyType: snapshot.supplyType,
      grandTotal: totals.grandTotal,
      taxTotal: totals.taxTotal,
    },
  });
  return toInvoiceDto(created);
}

/**
 * Issues the invoice of a CONFIRMED, PACKED, SHIPPED or DELIVERED order: one ISSUED invoice per order,
 * numbered `${prefix}/${fy}/${00001}` from a gap-free counter per Indian financial year, built only
 * from the order's snapshots and the current business settings. Idempotent with an Idempotency-Key
 * (scope "invoices.issue").
 */
export async function issueInvoice(
  orderId: string,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<InvoiceDto>> {
  try {
    return await withTransaction((tx) =>
      runIdempotent(tx, opts.idempotency, async () => {
        const invoice = await issueInvoiceTx(tx, orderId, ctx);
        await queueOrderEmail(tx, {
          type: "INVOICE_ISSUED",
          orderId: invoice.orderId,
          keyParts: [invoice.id],
          payload: { invoiceId: invoice.id },
        });
        return invoice;
      }),
    );
  } catch (error) {
    throw mapIssueConflict(error);
  }
}

/** Locks an invoice row (callers lock its order first) and returns its current state. */
async function lockInvoice(tx: Tx, invoiceId: string): Promise<{ status: InvoiceStatus; invoiceNumber: string }> {
  const rows = await tx.$queryRaw<{ status: InvoiceStatus; invoice_number: string }[]>`
    SELECT status::text AS status, invoice_number FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
  const row = rows[0];
  if (!row) throw new NotFoundError("Invoice");
  return { status: row.status, invoiceNumber: row.invoice_number };
}

/**
 * ISSUED → CANCELLED (with a reason). The snapshot and number stay untouched and the number is never
 * reused; the order can then be invoiced again under a new number.
 */
export async function cancelInvoice(invoiceId: string, input: CancelInvoice, ctx: ServiceContext): Promise<InvoiceDto> {
  if (!isUuid(invoiceId)) throw new NotFoundError("Invoice");
  return withTransaction(async (tx) => {
    const target = await tx.invoice.findUnique({ where: { id: invoiceId }, select: { orderId: true } });
    if (!target) throw new NotFoundError("Invoice");
    const order = await lockOrder(tx, target.orderId);
    const current = await lockInvoice(tx, invoiceId);
    if (current.status === "CANCELLED") {
      throw new InvalidStateTransitionError(`Invoice ${current.invoiceNumber} is already cancelled.`);
    }

    const cancelled = await tx.invoice.update({
      where: { id: invoiceId },
      data: { status: "CANCELLED", activeForOrderId: null, cancelledAt: new Date(), cancellationReason: input.reason },
      select: invoiceSelect,
    });
    await recordAudit(tx, ctx, {
      action: "invoice.cancelled",
      entityType: "invoice",
      entityId: invoiceId,
      summary: `Cancelled invoice ${current.invoiceNumber} of order ${order.orderNumber}`,
      changes: {
        orderId: order.id,
        invoiceNumber: current.invoiceNumber,
        status: { from: "ISSUED", to: "CANCELLED" },
        reason: input.reason,
      },
    });
    return toInvoiceDto(cancelled);
  });
}

/**
 * The list's invoices as (id, issued_at) rows, for paging and counting. A search matches the invoice
 * number, or the order number or customer name of its order: index searches put together (trigram
 * indexes on both tables), never a pass over every invoice and order.
 */
async function invoiceListRows(query: ListInvoicesQuery): Promise<Prisma.Sql> {
  const filters: Prisma.Sql[] = [];
  if (query.status) filters.push(Prisma.sql`i.status = ${query.status}::"InvoiceStatus"`);
  if (query.from || query.to) {
    const { timeZone } = await getSettings();
    if (query.from) {
      filters.push(Prisma.sql`i.issued_at >= ${startOfZonedDay(query.from, timeZone).toISOString()}::timestamptz`);
    }
    if (query.to) {
      filters.push(Prisma.sql`i.issued_at < ${endOfZonedDayExclusive(query.to, timeZone).toISOString()}::timestamptz`);
    }
  }
  const where = (match?: Prisma.Sql) => {
    const all = match ? [...filters, match] : filters;
    return all.length > 0 ? Prisma.join(all, " AND ") : Prisma.sql`TRUE`;
  };
  if (!query.search) return Prisma.sql`SELECT i.id, i.issued_at FROM invoices i WHERE ${where()}`;
  const pattern = containsLikePattern(query.search);
  return Prisma.sql`
    SELECT i.id, i.issued_at FROM invoices i WHERE ${where(Prisma.sql`i.invoice_number ILIKE ${pattern}`)}
    UNION
    SELECT i.id, i.issued_at FROM invoices i JOIN orders o ON o.id = i.order_id
     WHERE ${where(Prisma.sql`(o.order_number ILIKE ${pattern} OR o.customer_name ILIKE ${pattern})`)}`;
}

/**
 * Every invoice, a page at a time, newest first (GET /invoices without `orderId`): by status, issue
 * date (business days, inclusive) and invoice number, order number or customer name.
 */
export async function listAllInvoices(query: ListInvoicesQuery): Promise<Paginated<InvoiceListRowDto>> {
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const rows = await invoiceListRows(query);
  const [countRows, idRows] = await Promise.all([
    db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM (${rows}) found`,
    db.$queryRaw<{ id: string }[]>`
      SELECT found.id FROM (${rows}) found
      ORDER BY found.issued_at DESC, found.id DESC
      LIMIT ${take} OFFSET ${skip}`,
  ]);
  const meta = pageMeta(query.page, query.pageSize, Number(countRows[0]?.total ?? 0));
  const ids = idRows.map((row) => row.id);
  if (ids.length === 0) return { data: [], meta };
  const found = await db.invoice.findMany({
    where: { id: { in: ids } },
    select: { ...invoiceSummarySelect, order: { select: { orderNumber: true, customerName: true } } },
  });
  const byId = new Map(found.map((row) => [row.id, row]));
  return {
    data: ids.flatMap((id) => {
      const row = byId.get(id);
      return row ? [{ ...toSummaryDto(row, row.order.orderNumber), customerName: row.order.customerName }] : [];
    }),
    meta,
  };
}

/** Invoices of an order (issued and cancelled), newest first. */
export async function listInvoices(query: { orderId: string }): Promise<InvoiceSummaryDto[]> {
  if (!isUuid(query.orderId)) throw new NotFoundError("Order");
  const order = await db.order.findUnique({
    where: { id: query.orderId },
    select: {
      orderNumber: true,
      invoices: { select: invoiceSummarySelect, orderBy: [{ issuedAt: "desc" }, { id: "desc" }] },
    },
  });
  if (!order) throw new NotFoundError("Order");
  return order.invoices.map((row) => toSummaryDto(row, order.orderNumber));
}

/** One invoice with its stored totals and the immutable snapshot. */
export async function getInvoice(invoiceId: string): Promise<InvoiceDto> {
  if (!isUuid(invoiceId)) throw new NotFoundError("Invoice");
  const row = await db.invoice.findUnique({ where: { id: invoiceId }, select: invoiceSelect });
  if (!row) throw new NotFoundError("Invoice");
  return toInvoiceDto(row);
}

/** Invoice PDF generated from the stored snapshot only (cancelled invoices carry a CANCELLED stamp). */
export async function renderInvoicePdf(invoiceId: string): Promise<PdfFile> {
  if (!isUuid(invoiceId)) throw new NotFoundError("Invoice");
  const row = await db.invoice.findUnique({
    where: { id: invoiceId },
    select: { invoiceNumber: true, status: true, data: true, cancelledAt: true, cancellationReason: true },
  });
  if (!row) throw new NotFoundError("Invoice");
  const bytes = await renderInvoiceDocument({
    snapshot: parseInvoiceSnapshot(row.data),
    status: row.status,
    cancelledAt: row.cancelledAt,
    cancellationReason: row.cancellationReason,
  });
  return { bytes, filename: invoicePdfFilename(row.invoiceNumber) };
}

/**
 * Packing slip (no prices) from the live order: current shipping address, items, customer notes and
 * the pickup address. Only for CONFIRMED, PACKED, SHIPPED and DELIVERED orders.
 */
export async function renderPackingSlipPdf(orderId: string): Promise<PdfFile> {
  if (!isUuid(orderId)) throw new NotFoundError("Order");
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: {
      orderNumber: true,
      status: true,
      placedAt: true,
      shippingAddress: true,
      customerNotes: true,
      items: { select: { productName: true, variantName: true, sku: true, quantity: true }, orderBy: { id: "asc" } },
    },
  });
  if (!order) throw new NotFoundError("Order");
  const blocked = packingSlipBlockedReason(order.status, order.orderNumber);
  if (blocked) throw new BusinessRuleError(blocked);
  const shipTo = parseAddressSnapshot(order.shippingAddress);
  if (!shipTo) throw new BusinessRuleError(`Order ${order.orderNumber} has no shipping address to print.`);

  const settings = await getSettings();
  const bytes = await renderPackingSlipDocument({
    orderNumber: order.orderNumber,
    placedAt: order.placedAt,
    timeZone: settings.timeZone,
    shopName: settings.shopName,
    shopPhone: settings.businessPhone,
    fromAddress: settings.pickupAddress ?? settings.businessAddress,
    shipTo,
    items: order.items.map((item) => ({
      description: describeInvoiceItem(item.productName, item.variantName),
      sku: item.sku,
      quantity: item.quantity,
    })),
    customerNotes: order.customerNotes,
  });
  return { bytes, filename: packingSlipFilename(order.orderNumber) };
}
