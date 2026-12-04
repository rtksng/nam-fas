import "server-only";

import { type OrderSource, type PaymentMode, Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { type Paginated, pageMeta, pageToSkipTake } from "@/lib/api/pagination";
import { endOfZonedDayExclusive, startOfZonedDay, zonedYear } from "@/lib/datetime";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, InvalidStateTransitionError, NotFoundError, ValidationError } from "@/lib/errors";
import { type IdempotencyContext, type IdempotentResult, runIdempotent } from "@/lib/idempotency";
import { formatINR } from "@/lib/money";
import { nextSequenceValue } from "@/lib/sequences";
import type { RecipientAddress } from "@/lib/validation/address";
import { escapeLikePattern } from "@/lib/like-pattern";
import { normalizePhone } from "@/lib/validation/phone";
import { recordAudit } from "@/modules/audit/audit.service";
import { addCustomerAddressRecord, createCustomerRecord } from "@/modules/customers/customers.core";
import { queueOrderEmail } from "@/modules/notifications/notifications.queue";
import { balanceDue, derivePaymentStatus, summarizePayments } from "@/modules/payments/payments.rules";
import { findOpenPaymentLink, OPEN_LINK_MESSAGES } from "@/modules/razorpay/payment-links.core";
import { getSettings } from "@/modules/settings/settings.service";
import { shippingChargeFor, shopRulesFrom, type ShopRules } from "@/modules/settings/shop-rules";

import {
  allowedManualTransitions,
  describeDisallowedUpdate,
  disallowedUpdateFields,
  ORDER_UPDATE_FIELD_LABELS,
  type OrderUpdateField,
  PRICING_UPDATE_FIELDS,
  returnOptions,
  statusPhrase,
} from "./order-workflow.rules";
import {
  cancelOrderStep,
  confirmOrderStep,
  deliverOrderStep,
  findActiveShipment,
  isUuid,
  itemDisplayName,
  type LockedOrder,
  lockOrder,
  packOrderStep,
  shipOrderStep,
} from "./orders.core";
import {
  addressKey,
  assertLinesSellable,
  buildItemRows,
  parseAddressSnapshot,
  priceWithShopRules,
  resolveLines,
  toAddressSnapshot,
  totalsToOrderFields,
  type ResolvedLine,
} from "./orders.lines";
import {
  canTransition,
  formatOrderNumber,
  goodsTotal,
  MANUAL_STATUS_TARGETS,
  orderEditability,
  orderSequenceKey,
  type ComputedOrderTotals,
} from "./orders.rules";
import {
  COD_FEE_ONLY_FOR_COD,
  type CreateOrder,
  type ListOrdersQuery,
  type OrderDiscountInput,
  type OrderStatusChange,
  type QuoteOrder,
  type UpdateOrder,
} from "./orders.schemas";
import type {
  AddressSnapshot,
  OrderDetailDto,
  OrderListRowDto,
  OrderQuoteDto,
  OrderQuoteWarningDto,
} from "./orders.types";
import { returnSelect, toReturnDto } from "./returns.core";
import { computeReturnState, hasReturnableUnits } from "./returns.rules";

export {
  markOrderDeliveredTx,
  markOrderShippedTx,
  openRtoReturnTx,
  setOrderShipmentStatusTx,
} from "./orders.fulfillment";

/**
 * Order management (docs/lifecycles.md §1): quote, create, edit, status transitions, list and detail.
 * Prices always come from the catalogue; every write runs in one transaction that locks the order row.
 */

const NO_DISCOUNT: OrderDiscountInput = { type: "NONE", value: 0 };

// ───────────── Detail ─────────────

const orderDetailSelect = {
  id: true,
  orderNumber: true,
  paymentDueAt: true,
  paymentExpiredAt: true,
  phoneCheckRequired: true,
  phoneCheckedAt: true,
  customerId: true,
  customerName: true,
  customerPhone: true,
  customerEmail: true,
  shippingAddress: true,
  billingAddress: true,
  source: true,
  status: true,
  paymentStatus: true,
  paymentMode: true,
  shipmentStatus: true,
  itemsSubtotal: true,
  orderDiscountType: true,
  orderDiscountValue: true,
  orderDiscountAmount: true,
  shippingCharge: true,
  codFee: true,
  taxTotal: true,
  grandTotal: true,
  totalCost: true,
  amountPaid: true,
  amountRefunded: true,
  gstApplicable: true,
  customerNotes: true,
  internalNotes: true,
  cancellationReason: true,
  placedAt: true,
  confirmedAt: true,
  packedAt: true,
  shippedAt: true,
  deliveredAt: true,
  cancelledAt: true,
  returnedAt: true,
  createdAt: true,
  updatedAt: true,
  items: {
    select: {
      id: true,
      productId: true,
      variantId: true,
      productName: true,
      variantName: true,
      sku: true,
      hsnCode: true,
      quantity: true,
      unitMrp: true,
      unitPrice: true,
      unitDiscount: true,
      unitFinalPrice: true,
      unitCost: true,
      lineSubtotal: true,
      orderDiscountShare: true,
      lineTotal: true,
      taxRateBps: true,
      taxableValue: true,
      taxAmount: true,
    },
    orderBy: { id: "asc" },
  },
  statusHistory: {
    select: { id: true, fromStatus: true, toStatus: true, note: true, adminId: true, createdAt: true },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
  },
  returns: { select: returnSelect, orderBy: [{ createdAt: "desc" }, { id: "desc" }] },
} satisfies Prisma.OrderSelect;

const iso = (value: Date | null): string | null => value?.toISOString() ?? null;

function emptyAddress(): AddressSnapshot {
  return { name: "", phone: "", line1: "", city: "", state: "", pincode: "", country: "India" };
}

async function readOrderDetail(client: Db, orderId: string): Promise<OrderDetailDto> {
  if (!isUuid(orderId)) throw new NotFoundError("Order");
  const order = await client.order.findUnique({ where: { id: orderId }, select: orderDetailSelect });
  if (!order) throw new NotFoundError("Order");
  // Sequential on purpose: `client` may be an interactive transaction (one connection).
  const activeShipment = await findActiveShipment(client, order.id);
  const failedPayment = await client.payment.findFirst({
    where: { orderId: order.id, status: "FAILED" },
    select: { id: true },
  });
  const invoice = await client.invoice.findUnique({
    where: { activeForOrderId: order.id },
    select: { id: true, invoiceNumber: true, issuedAt: true },
  });
  const returnRequests = await client.returnRequest.findMany({
    where: { orderId: order.id },
    select: { status: true },
  });

  const returnState = computeReturnState(
    order.items,
    order.returns.flatMap((record) =>
      record.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.quantity, status: record.status })),
    ),
  );
  const hasFailedAttempt = failedPayment !== null;

  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentStatus: order.paymentStatus,
    paymentMode: order.paymentMode,
    shipmentStatus: order.shipmentStatus,
    source: order.source,
    customer: {
      id: order.customerId,
      name: order.customerName,
      phone: order.customerPhone,
      email: order.customerEmail,
    },
    shippingAddress: parseAddressSnapshot(order.shippingAddress) ?? emptyAddress(),
    billingAddress: parseAddressSnapshot(order.billingAddress),
    itemsSubtotal: order.itemsSubtotal,
    orderDiscountType: order.orderDiscountType,
    orderDiscountValue: order.orderDiscountValue,
    orderDiscountAmount: order.orderDiscountAmount,
    shippingCharge: order.shippingCharge,
    codFee: order.codFee,
    taxTotal: order.taxTotal,
    grandTotal: order.grandTotal,
    totalCost: order.totalCost,
    amountPaid: order.amountPaid,
    amountRefunded: order.amountRefunded,
    gstApplicable: order.gstApplicable,
    customerNotes: order.customerNotes,
    internalNotes: order.internalNotes,
    cancellationReason: order.cancellationReason,
    paymentDueAt: iso(order.paymentDueAt),
    paymentExpiredAt: iso(order.paymentExpiredAt),
    phoneCheck: order.phoneCheckRequired ? { checkedAt: iso(order.phoneCheckedAt) } : null,
    returnRequests: {
      total: returnRequests.length,
      pending: returnRequests.filter((request) => request.status === "PENDING").length,
    },
    placedAt: order.placedAt.toISOString(),
    confirmedAt: iso(order.confirmedAt),
    packedAt: iso(order.packedAt),
    shippedAt: iso(order.shippedAt),
    deliveredAt: iso(order.deliveredAt),
    cancelledAt: iso(order.cancelledAt),
    returnedAt: iso(order.returnedAt),
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    items: order.items.map((item) => {
      const state = returnState.get(item.id);
      return {
        ...item,
        returnedQuantity: state?.received ?? 0,
        pendingReturnQuantity: state?.requested ?? 0,
        returnableQuantity: state?.returnable ?? item.quantity,
      };
    }),
    statusHistory: order.statusHistory.map((entry) => ({
      id: entry.id,
      fromStatus: entry.fromStatus,
      toStatus: entry.toStatus,
      note: entry.note,
      adminId: entry.adminId,
      createdAt: entry.createdAt.toISOString(),
    })),
    returns: order.returns.map(toReturnDto),
    paymentSummary: {
      ...summarizePayments({
        grandTotal: order.grandTotal,
        paid: order.amountPaid,
        refunded: order.amountRefunded,
        hasFailedAttempt,
        orderStatus: order.status,
      }),
      hasFailedAttempt,
    },
    activeShipment: activeShipment
      ? {
          id: activeShipment.id,
          status: activeShipment.status,
          provider: activeShipment.provider,
          courierName: activeShipment.courierName,
          awbNumber: activeShipment.awbNumber,
          trackingUrl: activeShipment.trackingUrl,
          codAmount: activeShipment.codAmount,
        }
      : null,
    invoice: invoice
      ? { id: invoice.id, invoiceNumber: invoice.invoiceNumber, issuedAt: invoice.issuedAt.toISOString() }
      : null,
    // A website COD order whose phone is not checked yet can only be cancelled (packing and handing over wait).
    allowedTransitions: allowedManualTransitions(order.status, { hasActiveShipment: activeShipment !== null }).filter(
      (target) => !(order.phoneCheckRequired && !order.phoneCheckedAt) || target === "CANCELLED",
    ),
    editability: orderEditability(order.status),
    returnOptions: returnOptions(order.status, hasReturnableUnits(returnState)),
  };
}

/** Full order detail: items (with return quantities), history, returns, payment/shipment/invoice summaries. */
export async function getOrder(orderId: string): Promise<OrderDetailDto> {
  return readOrderDetail(db, orderId);
}

// ───────────── List ─────────────

/** Digits to look for in customer_phone when the search text looks like (part of) a phone number. */
function phoneSearchFragment(search: string): string | null {
  if (!/^[+\d\s().-]+$/.test(search)) return null;
  const normalized = normalizePhone(search);
  if (normalized) return normalized.slice(1);
  const digits = search.replace(/\D/g, "").replace(/^0+/, "");
  return digits.length >= 3 ? digits : null;
}

const ORDER_SORT_SQL: Record<ListOrdersQuery["sort"], Prisma.Sql> = {
  placed_desc: Prisma.sql`o.placed_at DESC, o.id DESC`,
  placed_asc: Prisma.sql`o.placed_at ASC, o.id ASC`,
  total_desc: Prisma.sql`o.grand_total DESC, o.placed_at DESC, o.id DESC`,
};

/**
 * Without a status filter the list shows the orders to work on: not website orders still waiting for
 * their online payment, nor those cancelled for not being paid in time (choose their status to see
 * them). Written with literal values on purpose: the partial index orders_working_placed_at_idx has this
 * very condition, so the list and its count read that index instead of every order.
 */
const WORKING_ORDERS_SQL = Prisma.sql`o.status <> 'AWAITING_PAYMENT' AND o.payment_expired_at IS NULL`;

/** WHERE conditions (alias `o` = orders) of the orders list. */
async function orderListConditions(query: ListOrdersQuery): Promise<Prisma.Sql> {
  const conditions: Prisma.Sql[] = [
    query.status ? Prisma.sql`o.status = ${query.status}::"OrderStatus"` : WORKING_ORDERS_SQL,
  ];
  if (query.paymentStatus) conditions.push(Prisma.sql`o.payment_status = ${query.paymentStatus}::"PaymentStatus"`);
  if (query.source) conditions.push(Prisma.sql`o.source = ${query.source}::"OrderSource"`);
  if (query.customerId) conditions.push(Prisma.sql`o.customer_id = ${query.customerId}::uuid`);
  if (query.from || query.to) {
    const { timeZone } = await getSettings();
    if (query.from)
      conditions.push(Prisma.sql`o.placed_at >= ${startOfZonedDay(query.from, timeZone).toISOString()}::timestamptz`);
    if (query.to)
      conditions.push(
        Prisma.sql`o.placed_at < ${endOfZonedDayExclusive(query.to, timeZone).toISOString()}::timestamptz`,
      );
  }
  if (query.search) {
    // Trigram indexes (orders_*_trgm_idx) serve these "contains" matches.
    const phone = phoneSearchFragment(query.search);
    const pattern = `%${escapeLikePattern(query.search)}%`;
    const matches = [Prisma.sql`o.order_number ILIKE ${pattern}`, Prisma.sql`o.customer_name ILIKE ${pattern}`];
    if (phone) matches.push(Prisma.sql`o.customer_phone LIKE ${`%${phone}%`}`);
    conditions.push(Prisma.sql`(${Prisma.join(matches, " OR ")})`);
  }
  return Prisma.join(conditions, " AND ");
}

/**
 * Orders list. `search` matches the order number or customer name (case-insensitive) or digits of the
 * customer phone; `from`/`to` are business-local dates (inclusive) on the order date. The page's ids and
 * the count come from one set of SQL conditions; the rows are then read by id.
 */
export async function listOrders(query: ListOrdersQuery): Promise<Paginated<OrderListRowDto>> {
  const where = await orderListConditions(query);
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const [countRows, idRows] = await Promise.all([
    db.$queryRaw<{ total: number }[]>`SELECT count(*)::int AS total FROM orders o WHERE ${where}`,
    db.$queryRaw<{ id: string }[]>`
      SELECT o.id FROM orders o WHERE ${where} ORDER BY ${ORDER_SORT_SQL[query.sort]} LIMIT ${take} OFFSET ${skip}`,
  ]);
  const meta = pageMeta(query.page, query.pageSize, Number(countRows[0]?.total ?? 0));
  const ids = idRows.map((row) => row.id);
  if (ids.length === 0) return { data: [], meta };

  const [found, counts] = await Promise.all([
    db.order.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        orderNumber: true,
        customerId: true,
        customerName: true,
        customerPhone: true,
        status: true,
        paymentStatus: true,
        shipmentStatus: true,
        paymentMode: true,
        source: true,
        grandTotal: true,
        amountPaid: true,
        placedAt: true,
        phoneCheckRequired: true,
        phoneCheckedAt: true,
        returnRequests: { where: { status: "PENDING" }, select: { id: true }, take: 1 },
      },
    }),
    db.orderItem.groupBy({
      by: ["orderId"],
      where: { orderId: { in: ids } },
      _sum: { quantity: true },
      _count: { _all: true },
    }),
  ]);
  const byId = new Map(found.map((row) => [row.id, row]));
  // In the page's order (an order that vanished between the two reads cannot happen: orders are never deleted).
  const rows = ids.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  const countByOrder = new Map(counts.map((entry) => [entry.orderId, entry]));

  return {
    data: rows.map((row) => {
      const count = countByOrder.get(row.id);
      return {
        id: row.id,
        orderNumber: row.orderNumber,
        customer: { id: row.customerId, name: row.customerName, phone: row.customerPhone },
        status: row.status,
        paymentStatus: row.paymentStatus,
        shipmentStatus: row.shipmentStatus,
        paymentMode: row.paymentMode,
        source: row.source,
        itemCount: count?._sum.quantity ?? 0,
        lineCount: count?._count._all ?? 0,
        grandTotal: row.grandTotal,
        amountPaid: row.amountPaid,
        balanceDue: balanceDue(row.grandTotal, row.amountPaid, row.status),
        placedAt: row.placedAt.toISOString(),
        phoneCheckPending: row.phoneCheckRequired && !row.phoneCheckedAt && row.status === "CONFIRMED",
        returnRequestPending: row.returnRequests.length > 0,
      };
    }),
    meta,
  };
}

// ───────────── Quote ─────────────

/**
 * Server-calculated totals preview for the order form (no writes): per-line catalogue prices, names,
 * SKUs and available stock, plus warnings for unsellable lines and lines exceeding available stock.
 */
export async function quoteOrder(input: QuoteOrder): Promise<OrderQuoteDto> {
  const settings = await getSettings();
  const rules = shopRulesFrom(settings);
  const lines = await resolveLines(db, input.items);
  const totals = priceWithShopRules(
    lines,
    {
      orderDiscount: input.orderDiscount ?? NO_DISCOUNT,
      shippingCharge: input.shippingCharge,
      paymentMode: input.paymentMode ?? "PREPAID",
      codFee: input.codFee,
      gstApplicable: settings.gstRegistered,
    },
    rules,
  );

  const warnings: OrderQuoteWarningDto[] = [];
  for (const line of lines) {
    const name = itemDisplayName(line.productName, line.variantName);
    const base = { variantId: line.variantId, sku: line.sku, requested: line.quantity, available: line.availableStock };
    if (!line.sellable) {
      warnings.push({ ...base, code: "NOT_SELLABLE", message: `"${name}" is not available for sale.` });
    } else if (line.quantity > line.availableStock) {
      warnings.push({
        ...base,
        code: "INSUFFICIENT_STOCK",
        message: `Only ${line.availableStock} unit(s) of "${name}" are available (requested ${line.quantity}).`,
      });
    }
  }

  return {
    lines: lines.map((line, index) => {
      const computed = totals.lines[index]!;
      return {
        variantId: line.variantId,
        productId: line.productId,
        productName: line.productName,
        variantName: line.variantName,
        sku: line.sku,
        quantity: computed.quantity,
        unitMrp: computed.unitMrp,
        unitPrice: computed.unitPrice,
        unitDiscount: computed.unitDiscount,
        unitFinalPrice: computed.unitFinalPrice,
        unitCost: computed.unitCost,
        lineSubtotal: computed.lineSubtotal,
        orderDiscountShare: computed.orderDiscountShare,
        lineTotal: computed.lineTotal,
        taxRateBps: computed.taxRateBps,
        taxableValue: computed.taxableValue,
        taxAmount: computed.taxAmount,
        availableStock: line.availableStock,
        sellable: line.sellable,
      };
    }),
    itemsSubtotal: totals.itemsSubtotal,
    orderDiscountType: totals.orderDiscountType,
    orderDiscountValue: totals.orderDiscountValue,
    orderDiscountAmount: totals.orderDiscountAmount,
    shippingCharge: totals.shippingCharge,
    codFee: totals.codFee,
    taxTotal: totals.taxTotal,
    grandTotal: totals.grandTotal,
    totalCost: totals.totalCost,
    gstApplicable: settings.gstRegistered,
    rules: {
      shippingCharge: shippingChargeFor(goodsTotal(totals), rules),
      usualShippingCharge: rules.shippingCharge,
      freeShippingFrom: rules.freeShippingFrom,
      codEnabled: rules.codEnabled,
      codFee: rules.codFee,
    },
    warnings,
  };
}

// ───────────── Create ─────────────

export interface OrderCustomer {
  id: string;
  name: string;
  phone: string;
  email: string | null;
}

async function resolveCustomer(tx: Tx, input: CreateOrder, ctx: ServiceContext): Promise<OrderCustomer> {
  if (input.customerId) {
    const customer = await tx.customer.findUnique({
      where: { id: input.customerId },
      select: { id: true, name: true, phone: true, email: true },
    });
    if (!customer) throw new NotFoundError("Customer");
    return customer;
  }
  if (!input.newCustomer) {
    throw new ValidationError("Choose an existing customer or enter a new customer.", [
      { path: "customerId", message: "Choose an existing customer or enter a new customer." },
    ]);
  }
  const customer = await createCustomerRecord(tx, {
    name: input.newCustomer.name,
    phone: input.newCustomer.phone,
    email: input.newCustomer.email ?? null,
    allowDuplicate: input.newCustomer.allowDuplicate,
  });
  await recordAudit(tx, ctx, {
    action: "customer.created",
    entityType: "customer",
    entityId: customer.id,
    summary: "Created a customer while creating an order",
    changes: { duplicateAllowed: input.newCustomer.allowDuplicate },
  });
  return customer;
}

/** Stores the shipping address on the customer unless an identical address is already saved. */
async function saveCustomerAddress(tx: Tx, customerId: string, address: RecipientAddress): Promise<void> {
  const snapshot = toAddressSnapshot(address);
  const existing = await tx.customerAddress.findFirst({
    where: {
      customerId,
      name: snapshot.name,
      phone: snapshot.phone,
      line1: snapshot.line1,
      line2: snapshot.line2 ?? null,
      landmark: snapshot.landmark ?? null,
      city: snapshot.city,
      state: snapshot.state,
      pincode: snapshot.pincode,
      country: snapshot.country,
    },
    select: { id: true },
  });
  if (existing) return;
  await addCustomerAddressRecord(tx, customerId, { ...snapshot, line2: snapshot.line2, landmark: snapshot.landmark });
}

const COD_SWITCHED_OFF =
  "Cash on delivery is switched off in Settings → Shop rules. Choose prepaid, or switch cash on delivery on again.";

/** New COD orders (and orders switched to COD) need cash on delivery switched on in the shop rules. */
function assertCodEnabled(rules: ShopRules): void {
  if (!rules.codEnabled)
    throw new ValidationError(COD_SWITCHED_OFF, [{ path: "paymentMode", message: COD_SWITCHED_OFF }]);
}

/**
 * Creates an order (status PENDING) with catalogue-priced, snapshotted items and an order number for
 * the business-local year of `placedAt`. `newCustomer` creates the customer (409 DUPLICATE_CUSTOMER
 * unless `allowDuplicate`). With `confirm`, the order is confirmed (stock reserved) atomically.
 */
export async function createOrder(
  input: CreateOrder,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<OrderDetailDto>> {
  return withTransaction((tx) =>
    runIdempotent(tx, opts.idempotency, async () => {
      const settings = await getSettings(tx);
      const rules = shopRulesFrom(settings);
      if (input.paymentMode === "COD") assertCodEnabled(rules);
      const placedAt = input.placedAt ?? new Date();

      const lines = await resolveLines(tx, input.items);
      assertLinesSellable(lines);
      const totals = priceWithShopRules(
        lines,
        {
          orderDiscount: input.orderDiscount ?? NO_DISCOUNT,
          shippingCharge: input.shippingCharge,
          paymentMode: input.paymentMode,
          codFee: input.codFee,
          gstApplicable: settings.gstRegistered,
        },
        rules,
      );

      const customer = await resolveCustomer(tx, input, ctx);
      if (input.saveAddress) await saveCustomerAddress(tx, customer.id, input.shippingAddress);

      const { id: createdId, orderNumber } = await insertOrderTx(
        tx,
        {
          customer,
          shippingAddress: input.shippingAddress,
          billingAddress: input.billingAddress ?? null,
          source: input.source,
          paymentMode: input.paymentMode,
          lines,
          totals,
          gstApplicable: settings.gstRegistered,
          timeZone: settings.timeZone,
          customerNotes: input.customerNotes ?? null,
          internalNotes: input.internalNotes ?? null,
          placedAt,
          historyNote: "Order created",
          audit: { action: "order.created", verb: "Created", changes: { confirm: input.confirm } },
        },
        ctx,
      );
      const created = { id: createdId };

      if (input.confirm) {
        const order: LockedOrder = { id: created.id, orderNumber, status: "PENDING" };
        // Queues the "order confirmed" email (the customer does not also get "order received").
        await confirmOrderStep(tx, order, { ctx, note: "Confirmed when the order was created" });
      } else {
        await queueOrderEmail(tx, { type: "ORDER_RECEIVED", orderId: created.id });
      }
      return readOrderDetail(tx, created.id);
    }),
  );
}

interface NewOrderRow {
  customer: OrderCustomer;
  shippingAddress: RecipientAddress;
  billingAddress: RecipientAddress | null;
  source: OrderSource;
  paymentMode: PaymentMode;
  lines: ResolvedLine[];
  totals: ComputedOrderTotals;
  gstApplicable: boolean;
  timeZone: string;
  customerNotes: string | null;
  internalNotes: string | null;
  placedAt: Date;
  phoneCheckRequired?: boolean;
  historyNote: string;
  audit: { action: "order.created" | "order.placed_online"; verb: string; changes?: Record<string, unknown> };
}

/**
 * Inserts an order as PENDING with its numbered, catalogue-priced and snapshotted items, its first status
 * history row and an audit entry (admin orders and website orders alike); the caller moves it on.
 */
async function insertOrderTx(
  tx: Tx,
  row: NewOrderRow,
  ctx: ServiceContext,
): Promise<{ id: string; orderNumber: string }> {
  const year = zonedYear(row.placedAt, row.timeZone);
  const orderNumber = formatOrderNumber(year, await nextSequenceValue(tx, orderSequenceKey(year)));
  const created = await tx.order.create({
    data: {
      orderNumber,
      customerId: row.customer.id,
      customerName: row.customer.name,
      customerPhone: row.customer.phone,
      customerEmail: row.customer.email,
      shippingAddress: toAddressSnapshot(row.shippingAddress),
      billingAddress: row.billingAddress ? toAddressSnapshot(row.billingAddress) : Prisma.DbNull,
      source: row.source,
      paymentMode: row.paymentMode,
      ...totalsToOrderFields(row.totals),
      gstApplicable: row.gstApplicable,
      customerNotes: row.customerNotes,
      internalNotes: row.internalNotes,
      placedAt: row.placedAt,
      phoneCheckRequired: row.phoneCheckRequired ?? false,
      items: { createMany: { data: buildItemRows(row.lines, row.totals) } },
      statusHistory: {
        create: { fromStatus: null, toStatus: "PENDING", note: row.historyNote, adminId: ctx.adminId },
      },
    },
    select: { id: true },
  });
  const units = row.lines.reduce((sum, line) => sum + line.quantity, 0);
  await recordAudit(tx, ctx, {
    action: row.audit.action,
    entityType: "order",
    entityId: created.id,
    summary: `${row.audit.verb} order ${orderNumber}: ${units} unit(s), total ${formatINR(row.totals.grandTotal)}`,
    changes: {
      source: row.source,
      paymentMode: row.paymentMode,
      lineCount: row.lines.length,
      units,
      grandTotal: row.totals.grandTotal,
      ...row.audit.changes,
    },
  });
  return { id: created.id, orderNumber };
}

export interface WebsiteOrderInput {
  customer: OrderCustomer;
  address: RecipientAddress;
  paymentMode: PaymentMode;
  lines: ResolvedLine[];
  totals: ComputedOrderTotals;
  gstApplicable: boolean;
  timeZone: string;
  customerNotes: string | null;
}

/**
 * A website order (storefront step 6), as PENDING: the checkout then confirms it (cash on delivery) or
 * moves it to AWAITING_PAYMENT. The customer is the audit actor (`ctx.customerId`). A cash on delivery
 * order needs its phone checked by the owner before packing: the website does not verify phones yet.
 */
export function insertWebsiteOrderTx(
  tx: Tx,
  input: WebsiteOrderInput,
  ctx: ServiceContext,
): Promise<{ id: string; orderNumber: string }> {
  return insertOrderTx(
    tx,
    {
      customer: input.customer,
      shippingAddress: input.address,
      billingAddress: null,
      source: "WEBSITE",
      paymentMode: input.paymentMode,
      lines: input.lines,
      totals: input.totals,
      gstApplicable: input.gstApplicable,
      timeZone: input.timeZone,
      customerNotes: input.customerNotes,
      internalNotes: null,
      placedAt: new Date(),
      phoneCheckRequired: input.paymentMode === "COD",
      historyNote: "Placed on the website",
      audit: { action: "order.placed_online", verb: "Placed (website)" },
    },
    ctx,
  );
}

// ───────────── Update ─────────────

const updateSelect = {
  orderNumber: true,
  status: true,
  source: true,
  paymentMode: true,
  placedAt: true,
  shippingAddress: true,
  billingAddress: true,
  customerNotes: true,
  internalNotes: true,
  orderDiscountType: true,
  orderDiscountValue: true,
  shippingCharge: true,
  codFee: true,
  gstApplicable: true,
  grandTotal: true,
  amountPaid: true,
  amountRefunded: true,
  paymentStatus: true,
  items: { select: { variantId: true, quantity: true }, orderBy: { id: "asc" } },
} satisfies Prisma.OrderSelect;

type OrderForUpdate = Prisma.OrderGetPayload<{ select: typeof updateSelect }>;

function itemsKey(items: readonly { variantId: string; quantity: number }[]): string {
  return items
    .map((item) => `${item.variantId}:${item.quantity}`)
    .sort()
    .join("|");
}

/**
 * The COD fee after an update: as given; cleared when the order stops being COD; the shop rules fee when
 * it becomes COD; otherwise unchanged.
 */
function codFeeAfterUpdate(current: OrderForUpdate, input: UpdateOrder, rules: ShopRules): number {
  const paymentMode = input.paymentMode ?? current.paymentMode;
  if (paymentMode !== "COD") {
    if (input.codFee !== undefined && input.codFee > 0) {
      throw new ValidationError(COD_FEE_ONLY_FOR_COD, [{ path: "codFee", message: COD_FEE_ONLY_FOR_COD }]);
    }
    return 0;
  }
  if (input.codFee !== undefined) return input.codFee;
  return current.paymentMode === "COD" ? current.codFee : rules.codFee;
}

/** Fields of the update whose value differs from the order (unchanged values are ignored). */
function changedUpdateFields(current: OrderForUpdate, input: UpdateOrder, codFee: number): OrderUpdateField[] {
  const changed: OrderUpdateField[] = [];
  if (input.items !== undefined && itemsKey(input.items) !== itemsKey(current.items)) changed.push("items");
  if (
    input.orderDiscount !== undefined &&
    (input.orderDiscount.type !== current.orderDiscountType || input.orderDiscount.value !== current.orderDiscountValue)
  ) {
    changed.push("orderDiscount");
  }
  if (input.shippingCharge !== undefined && input.shippingCharge !== current.shippingCharge)
    changed.push("shippingCharge");
  if (codFee !== current.codFee) changed.push("codFee");
  if (input.source !== undefined && input.source !== current.source) changed.push("source");
  if (input.paymentMode !== undefined && input.paymentMode !== current.paymentMode) changed.push("paymentMode");
  if (input.placedAt !== undefined && input.placedAt.getTime() !== current.placedAt.getTime()) changed.push("placedAt");
  if (
    input.shippingAddress !== undefined &&
    addressKey(toAddressSnapshot(input.shippingAddress)) !== addressKey(parseAddressSnapshot(current.shippingAddress))
  ) {
    changed.push("shippingAddress");
  }
  if (
    input.billingAddress !== undefined &&
    addressKey(input.billingAddress ? toAddressSnapshot(input.billingAddress) : null) !==
      addressKey(parseAddressSnapshot(current.billingAddress))
  ) {
    changed.push("billingAddress");
  }
  if (input.customerNotes !== undefined && (input.customerNotes ?? null) !== current.customerNotes)
    changed.push("customerNotes");
  if (input.internalNotes !== undefined && (input.internalNotes ?? null) !== current.internalNotes)
    changed.push("internalNotes");
  return changed;
}

/**
 * Edits an order within the limits of its status: PENDING — everything (items re-priced from the
 * current catalogue, totals recalculated, never below the amount already paid); CONFIRMED/PACKED —
 * addresses and notes; later — internal notes only. Values equal to the current ones are ignored.
 */
export async function updateOrder(orderId: string, input: UpdateOrder, ctx: ServiceContext): Promise<OrderDetailDto> {
  return withTransaction(async (tx) => {
    const locked = await lockOrder(tx, orderId);
    const current = await tx.order.findUniqueOrThrow({ where: { id: locked.id }, select: updateSelect });
    const rules = shopRulesFrom(await getSettings(tx));
    const codFee = codFeeAfterUpdate(current, input, rules);
    const changed = changedUpdateFields(current, input, codFee);
    if (changed.length === 0) return readOrderDetail(tx, locked.id);

    const disallowed = disallowedUpdateFields(current.status, changed);
    if (disallowed.length > 0) {
      throw new BusinessRuleError(describeDisallowedUpdate(current.status, disallowed), {
        details: { fields: disallowed },
      });
    }
    if (changed.includes("paymentMode") && input.paymentMode === "COD") assertCodEnabled(rules);
    // An open payment link asks for the current total: it must not change under it.
    const openLink = await findOpenPaymentLink(tx, locked.id);
    if (openLink && changed.includes("paymentMode")) {
      throw new BusinessRuleError(OPEN_LINK_MESSAGES.changeTotal(openLink.amount));
    }

    const data: Prisma.OrderUpdateInput = {};
    const auditChanges: Record<string, unknown> = { fields: changed };

    if (changed.some((field) => PRICING_UPDATE_FIELDS.includes(field))) {
      const lines = await resolveLines(tx, input.items ?? current.items);
      assertLinesSellable(lines);
      // An edit keeps the stored shipping charge unless a new one is given (the rules only fill gaps).
      const totals = priceWithShopRules(
        lines,
        {
          orderDiscount: input.orderDiscount ?? { type: current.orderDiscountType, value: current.orderDiscountValue },
          shippingCharge: input.shippingCharge ?? current.shippingCharge,
          paymentMode: input.paymentMode ?? current.paymentMode,
          codFee,
          gstApplicable: current.gstApplicable,
        },
        rules,
      );
      if (openLink && totals.grandTotal !== current.grandTotal) {
        throw new BusinessRuleError(OPEN_LINK_MESSAGES.changeTotal(openLink.amount));
      }
      if (current.amountPaid > totals.grandTotal) {
        // amount_paid counts every successful payment (refunds are tracked separately and do not lower
        // it), so only voiding the payment can make room for a smaller total.
        throw new BusinessRuleError(
          `The new order total (${formatINR(totals.grandTotal)}) would be less than the ${formatINR(current.amountPaid)} already paid. Keep the total at or above the amount paid, or void the payment and record it again with the correct amount.`,
          { details: { grandTotal: totals.grandTotal, amountPaid: current.amountPaid } },
        );
      }
      await tx.orderItem.deleteMany({ where: { orderId: locked.id } });
      await tx.orderItem.createMany({
        data: buildItemRows(lines, totals).map((row) => ({ ...row, orderId: locked.id })),
      });
      Object.assign(data, totalsToOrderFields(totals));

      const failedPayment = await tx.payment.findFirst({
        where: { orderId: locked.id, status: "FAILED" },
        select: { id: true },
      });
      const paymentStatus = derivePaymentStatus({
        grandTotal: totals.grandTotal,
        paid: current.amountPaid,
        refunded: current.amountRefunded,
        hasFailedAttempt: failedPayment !== null,
      });
      if (paymentStatus !== current.paymentStatus) data.paymentStatus = paymentStatus;
      if (totals.grandTotal !== current.grandTotal)
        auditChanges.grandTotal = { from: current.grandTotal, to: totals.grandTotal };
    }
    if (changed.includes("source") && input.source) data.source = input.source;
    if (changed.includes("paymentMode") && input.paymentMode) data.paymentMode = input.paymentMode;
    if (changed.includes("placedAt") && input.placedAt) data.placedAt = input.placedAt;
    if (changed.includes("shippingAddress") && input.shippingAddress) {
      data.shippingAddress = toAddressSnapshot(input.shippingAddress);
    }
    if (changed.includes("billingAddress")) {
      data.billingAddress = input.billingAddress ? toAddressSnapshot(input.billingAddress) : Prisma.DbNull;
    }
    if (changed.includes("customerNotes")) data.customerNotes = input.customerNotes ?? null;
    if (changed.includes("internalNotes")) data.internalNotes = input.internalNotes ?? null;

    await tx.order.update({ where: { id: locked.id }, data, select: { id: true } });
    await recordAudit(tx, ctx, {
      action: "order.updated",
      entityType: "order",
      entityId: locked.id,
      summary: `Updated order ${current.orderNumber}: ${changed.map((field) => ORDER_UPDATE_FIELD_LABELS[field]).join(", ")}`,
      changes: auditChanges,
    });
    return readOrderDetail(tx, locked.id);
  });
}

// ───────────── Status ─────────────

async function applyManualTransition(
  tx: Tx,
  order: LockedOrder,
  input: OrderStatusChange,
  ctx: ServiceContext,
): Promise<void> {
  const target = input.status;
  // The schema admits only manual targets, but the service is also called directly (future storefront):
  // anything else (RETURNED, PENDING) would otherwise fall through the switch below as a silent no-op.
  if (!(MANUAL_STATUS_TARGETS as readonly string[]).includes(target)) {
    throw new InvalidStateTransitionError(
      "Only confirm, pack, ship, deliver and cancel can be applied to an order; it becomes returned when its returns are received.",
    );
  }
  if (order.status === target) {
    throw new InvalidStateTransitionError(`Order ${order.orderNumber} is already ${statusPhrase(target)}.`);
  }
  if (!canTransition(order.status, target)) {
    throw new InvalidStateTransitionError(
      `Order ${order.orderNumber} is ${statusPhrase(order.status)} and cannot be changed to ${statusPhrase(target)}.`,
    );
  }
  // An online order waiting for its payment is confirmed by the payment itself: confirming it by hand
  // would ship it unpaid (and the expiry job would no longer cancel it).
  if (order.status === "AWAITING_PAYMENT" && target === "CONFIRMED") {
    const { paymentStatus } = await tx.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { paymentStatus: true },
    });
    if (paymentStatus !== "PAID") {
      throw new InvalidStateTransitionError(
        `Order ${order.orderNumber} is waiting for its online payment: it is confirmed by itself once paid. Cancel it instead, if needed.`,
      );
    }
  }
  const activeShipment = await findActiveShipment(tx, order.id);
  if (activeShipment && (target === "SHIPPED" || target === "DELIVERED")) {
    throw new InvalidStateTransitionError("This order has an active shipment. Update the shipment status instead.");
  }
  if (activeShipment && target === "CANCELLED") {
    throw new InvalidStateTransitionError(
      "This order has an active shipment. Cancel the shipment before cancelling the order.",
    );
  }

  const step = { ctx, note: input.note ?? null };
  switch (target) {
    case "CONFIRMED":
      await confirmOrderStep(tx, order, step);
      return;
    case "PACKED":
      await packOrderStep(tx, order, step);
      return;
    case "SHIPPED":
      await shipOrderStep(tx, order, step);
      return;
    case "DELIVERED":
      // In-person handover from CONFIRMED/PACKED: deduct stock (SHIPPED) and deliver, two history rows.
      if (order.status !== "SHIPPED") {
        await shipOrderStep(tx, order, { ctx, note: "Handed over to the customer in person" });
      }
      await deliverOrderStep(tx, order, step);
      return;
    case "CANCELLED":
      await cancelOrderStep(tx, order, { ...step, reason: input.reason ?? "" });
      return;
  }
}

/**
 * Manual status change (confirm / pack / ship / deliver / cancel). Confirming reserves stock
 * (409 INSUFFICIENT_STOCK when short); shipping or in-person delivery deducts it; cancelling releases
 * reservations. Orders with an active shipment get SHIPPED/DELIVERED from the shipment only and must
 * have the shipment cancelled before the order can be cancelled.
 */
export async function transitionOrder(
  orderId: string,
  input: OrderStatusChange,
  ctx: ServiceContext,
  opts: { idempotency?: IdempotencyContext } = {},
): Promise<IdempotentResult<OrderDetailDto>> {
  return withTransaction((tx) =>
    runIdempotent(
      tx,
      opts.idempotency,
      async () => {
        const order = await lockOrder(tx, orderId);
        await applyManualTransition(tx, order, input, ctx);
        return readOrderDetail(tx, order.id);
      },
      200,
    ),
  );
}

// ───────────── Phone check (website cash on delivery) ─────────────

/**
 * POST /orders/{id}/phone-check: the owner called the customer of a website cash on delivery order (the
 * website does not verify phone numbers yet), so it may now be packed and handed to a courier.
 */
export async function markPhoneChecked(orderId: string, ctx: ServiceContext): Promise<OrderDetailDto> {
  return withTransaction(async (tx) => {
    const order = await lockOrder(tx, orderId);
    const row = await tx.order.findUniqueOrThrow({
      where: { id: order.id },
      select: { phoneCheckRequired: true, phoneCheckedAt: true, customerPhone: true },
    });
    if (!row.phoneCheckRequired) throw new BusinessRuleError("This order does not need a phone check.");
    if (row.phoneCheckedAt) return readOrderDetail(tx, order.id);
    if (order.status !== "CONFIRMED") {
      throw new InvalidStateTransitionError(
        `Order ${order.orderNumber} is ${statusPhrase(order.status)}; only a confirmed order needs its phone checked.`,
      );
    }
    if (!ctx.adminId) throw new BusinessRuleError("Only the admin can mark a phone as checked.");
    await tx.order.update({
      where: { id: order.id },
      data: { phoneCheckedAt: new Date(), phoneCheckedBy: ctx.adminId },
      select: { id: true },
    });
    await recordAudit(tx, ctx, {
      action: "order.phone_checked",
      entityType: "order",
      entityId: order.id,
      summary: `Checked the phone of cash on delivery order ${order.orderNumber} with the customer`,
    });
    return readOrderDetail(tx, order.id);
  });
}
