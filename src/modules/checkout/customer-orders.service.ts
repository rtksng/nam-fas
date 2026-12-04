import "server-only";

import { randomUUID } from "node:crypto";

import { getEnv } from "@/config/env";
import type { Prisma } from "@/generated/prisma/client";
import { type Paginated, pageMeta, pageToSkipTake } from "@/lib/api/pagination";
import { db } from "@/lib/db";
import { AppError, BusinessRuleError, NotFoundError, ProviderError, ValidationError } from "@/lib/errors";
import type { IdempotencyContext } from "@/lib/idempotency";
import { logger } from "@/lib/logger";
import { getRazorpayCheckoutConfig, getRazorpayConfig, verifyCheckoutSignature } from "@/lib/payments/razorpay";
import { sha256Hex } from "@/lib/security/request";
import { verifyTurnstile } from "@/lib/security/turnstile";
import { runsWorkers } from "@/lib/surface";
import type { CustomerPrincipal } from "@/modules/customer-accounts/customer-accounts.types";
import { renderInvoiceDocument } from "@/modules/invoices/invoices.pdf";
import { invoicePdfFilename, parseInvoiceSnapshot } from "@/modules/invoices/invoices.rules";
import type { PdfFile } from "@/modules/invoices/invoices.types";
import { itemDisplayName } from "@/modules/orders/orders.core";
import { parseAddressSnapshot } from "@/modules/orders/orders.lines";
import { CHECKOUT_VERIFIED_EVENT } from "@/modules/razorpay/razorpay.rules";
import { parseRequestItems, returnWindowEnd } from "@/modules/return-requests/return-requests.rules";
import { requestWebhookProcessing, storeWebhookEvent } from "@/modules/webhooks/webhook-events.service";

import {
  CHECKOUT_MESSAGES,
  MY_ORDERS_MESSAGES,
  MY_ORDERS_PAGE_SIZE,
  NOTHING_ORDERED,
  PAYMENT_CONFIRM_WAIT_MS,
} from "./checkout.rules";
import type { CancelMyOrder, PlaceOrder, VerifyPayment } from "./checkout.schemas";
import type {
  CheckoutPaymentDto,
  CustomerOrderDto,
  CustomerOrderStepDto,
  CustomerOrderSummaryDto,
  PlacedOrderDto,
} from "./checkout.types";
import { fileOrderRequest, rejectionError, waitForOrderRequest } from "./order-requests.service";

/**
 * The website's order endpoints (`/api/customer/orders`), in the shop app. It reads the customer's own
 * orders column by column (never a cost, SKU, tax detail, internal note or the owner's words), checks
 * Razorpay Checkout's signature, and files everything that changes an order for the admin app
 * (order-requests.service.ts): placing, starting a payment, cancelling.
 */

const NO_CUSTOMER = "Add your name and phone number first.";

function requireCustomer(principal: CustomerPrincipal): string {
  if (!principal.customerId) throw new BusinessRuleError(NO_CUSTOMER);
  return principal.customerId;
}

const myOrderSelect = {
  id: true,
  orderNumber: true,
  source: true,
  status: true,
  paymentMode: true,
  paymentStatus: true,
  placedAt: true,
  confirmedAt: true,
  packedAt: true,
  shippedAt: true,
  deliveredAt: true,
  cancelledAt: true,
  returnedAt: true,
  paymentDueAt: true,
  paymentExpiredAt: true,
  itemsSubtotal: true,
  orderDiscountAmount: true,
  shippingCharge: true,
  codFee: true,
  grandTotal: true,
  amountPaid: true,
  amountRefunded: true,
  shippingAddress: true,
  customerNotes: true,
  gatewayOrderId: true,
  customerName: true,
  customerPhone: true,
  customerEmail: true,
  items: {
    select: {
      id: true,
      productName: true,
      variantName: true,
      quantity: true,
      unitMrp: true,
      unitFinalPrice: true,
      lineTotal: true,
    },
    orderBy: { id: "asc" },
  },
} satisfies Prisma.OrderSelect;

type MyOrderRow = Prisma.OrderGetPayload<{ select: typeof myOrderSelect }>;

async function readMyOrder(customerId: string, orderId: string): Promise<MyOrderRow> {
  const order = await db.order.findFirst({ where: { id: orderId, customerId }, select: myOrderSelect });
  if (!order) throw new NotFoundError("Order");
  return order;
}

/** What else the customer sees about an order: the delivery, invoice, returns, requests and refunds. */
async function readExtras(order: MyOrderRow) {
  const [shipment, invoice, returns, requests, refunding, settings] = await Promise.all([
    db.shipment.findUnique({
      where: { activeForOrderId: order.id },
      select: { courierName: true, awbNumber: true, trackingUrl: true, status: true },
    }),
    db.invoice.findUnique({
      where: { activeForOrderId: order.id },
      select: { invoiceNumber: true, issuedAt: true },
    }),
    db.orderReturn.findMany({
      where: { orderId: order.id },
      select: {
        id: true,
        type: true,
        status: true,
        requestedAt: true,
        receivedAt: true,
        items: { select: { orderItemId: true, quantity: true } },
      },
      orderBy: { requestedAt: "asc" },
    }),
    db.returnRequest.findMany({
      where: { orderId: order.id },
      select: {
        id: true,
        status: true,
        reason: true,
        details: true,
        items: true,
        decisionNote: true,
        createdAt: true,
        decidedAt: true,
        photos: { select: { id: true }, orderBy: { createdAt: "asc" } },
      },
      orderBy: { createdAt: "asc" },
    }),
    db.gatewayRefund.aggregate({
      where: { orderId: order.id, status: { in: ["REQUESTED", "PENDING"] } },
      _sum: { amount: true },
    }),
    db.businessSettings.findUnique({ where: { id: 1 }, select: { returnWindowDays: true } }),
  ]);
  return { shipment, invoice, returns, requests, refunding: refunding._sum.amount ?? 0, settings };
}

function timelineOf(order: MyOrderRow): CustomerOrderStepDto[] {
  const steps: [CustomerOrderStepDto["step"], Date | null][] = [
    ["PLACED", order.placedAt],
    ["CONFIRMED", order.confirmedAt],
    ["PACKED", order.packedAt],
    ["SHIPPED", order.shippedAt],
    ["DELIVERED", order.deliveredAt],
    ["CANCELLED", order.cancelledAt],
    ["RETURNED", order.returnedAt],
  ];
  return steps
    .filter((entry): entry is [CustomerOrderStepDto["step"], Date] => entry[1] !== null)
    .sort((a, b) => a[1].getTime() - b[1].getTime())
    .map(([step, at]) => ({ step, at: at.toISOString() }));
}

function toCustomerOrderDto(
  order: MyOrderRow,
  extras: Awaited<ReturnType<typeof readExtras>>,
  now: Date = new Date(),
): CustomerOrderDto {
  const website = order.source === "WEBSITE";
  const windowEnd = website ? returnWindowEnd(order.deliveredAt, extras.settings?.returnWindowDays ?? 0) : null;
  const pending = extras.requests.find((request) => request.status === "PENDING") ?? null;
  // Units already in a return (not cancelled) or in the waiting request cannot be asked for again.
  const taken = new Map<string, number>();
  for (const record of extras.returns) {
    if (record.status === "CANCELLED") continue;
    for (const item of record.items) taken.set(item.orderItemId, (taken.get(item.orderItemId) ?? 0) + item.quantity);
  }
  if (pending) {
    for (const item of parseRequestItems(pending.items)) {
      taken.set(item.orderItemId, (taken.get(item.orderItemId) ?? 0) + item.quantity);
    }
  }
  const returnsOpen = website && order.status === "DELIVERED" && windowEnd !== null && now <= windowEnd;
  const items = order.items.map((item) => ({
    id: item.id,
    productName: item.productName,
    variantName: item.variantName,
    quantity: item.quantity,
    unitMrp: item.unitMrp,
    unitPrice: item.unitFinalPrice,
    lineTotal: item.lineTotal,
    returnableQuantity: returnsOpen ? Math.max(0, item.quantity - (taken.get(item.id) ?? 0)) : 0,
  }));
  return {
    id: order.id,
    orderNumber: order.orderNumber,
    status: order.status,
    paymentMode: order.paymentMode,
    paymentStatus: order.paymentStatus,
    website,
    placedAt: order.placedAt.toISOString(),
    paymentDueAt: order.status === "AWAITING_PAYMENT" ? (order.paymentDueAt?.toISOString() ?? null) : null,
    paymentExpired: order.paymentExpiredAt !== null,
    items,
    totals: {
      items: order.itemsSubtotal,
      discount: order.orderDiscountAmount,
      delivery: order.shippingCharge,
      codFee: order.codFee,
      total: order.grandTotal,
      paid: order.amountPaid,
      refunded: order.amountRefunded,
      refunding: extras.refunding,
    },
    shippingAddress: parseAddressSnapshot(order.shippingAddress),
    customerNotes: order.customerNotes,
    timeline: timelineOf(order),
    shipment: extras.shipment
      ? {
          courierName: extras.shipment.courierName,
          trackingNumber: extras.shipment.awbNumber,
          trackingUrl: extras.shipment.trackingUrl,
          status: extras.shipment.status,
        }
      : null,
    invoice: extras.invoice
      ? { invoiceNumber: extras.invoice.invoiceNumber, issuedAt: extras.invoice.issuedAt.toISOString() }
      : null,
    returns: extras.returns
      .filter((record) => record.type === "CUSTOMER_RETURN")
      .map((record) => ({
        id: record.id,
        status: record.status,
        requestedAt: record.requestedAt.toISOString(),
        receivedAt: record.receivedAt?.toISOString() ?? null,
        items: record.items.map((item) => ({ orderItemId: item.orderItemId, quantity: item.quantity })),
      })),
    returnRequests: extras.requests.map((request) => ({
      id: request.id,
      status: request.status,
      reason: request.reason,
      details: request.details,
      items: parseRequestItems(request.items),
      decisionNote: request.decisionNote,
      createdAt: request.createdAt.toISOString(),
      decidedAt: request.decidedAt?.toISOString() ?? null,
      photoIds: request.photos.map((photo) => photo.id),
    })),
    actions: {
      canPay: order.status === "AWAITING_PAYMENT" && (order.paymentDueAt?.getTime() ?? 0) > now.getTime(),
      canCancel:
        website && (order.status === "AWAITING_PAYMENT" || (order.status === "CONFIRMED" && extras.shipment === null)),
      canRequestReturn: returnsOpen && !pending && items.some((item) => item.returnableQuantity > 0),
      returnWindowEndsAt: returnsOpen && windowEnd ? windowEnd.toISOString() : null,
    },
  };
}

/** The full view of one of the customer's orders. */
async function myOrderView(customerId: string, orderId: string): Promise<CustomerOrderDto> {
  const order = await readMyOrder(customerId, orderId);
  return toCustomerOrderDto(order, await readExtras(order));
}

/** What Razorpay Checkout needs for an order waiting for its payment (null without a Razorpay order). */
async function checkoutPaymentFor(order: MyOrderRow): Promise<CheckoutPaymentDto | null> {
  const config = getRazorpayCheckoutConfig();
  if (!config || order.status !== "AWAITING_PAYMENT" || !order.gatewayOrderId || !order.paymentDueAt) return null;
  const settings = await db.businessSettings.findUnique({ where: { id: 1 }, select: { shopName: true } });
  return {
    keyId: config.keyId,
    razorpayOrderId: order.gatewayOrderId,
    amount: order.grandTotal - order.amountPaid,
    currency: "INR",
    name: settings?.shopName ?? "",
    description: `Order ${order.orderNumber}`,
    prefill: { name: order.customerName, email: order.customerEmail, contact: order.customerPhone },
    dueAt: order.paymentDueAt.toISOString(),
  };
}

/** GET /api/customer/orders: the customer's orders, newest first (not those never paid in time). */
export async function listMyOrders(
  principal: CustomerPrincipal,
  page: number,
): Promise<Paginated<CustomerOrderSummaryDto>> {
  if (!principal.customerId) return { data: [], meta: pageMeta(page, MY_ORDERS_PAGE_SIZE, 0) };
  const where = { customerId: principal.customerId, paymentExpiredAt: null } satisfies Prisma.OrderWhereInput;
  const { skip, take } = pageToSkipTake(page, MY_ORDERS_PAGE_SIZE);
  const [total, rows] = await Promise.all([
    db.order.count({ where }),
    db.order.findMany({
      where,
      orderBy: [{ placedAt: "desc" }, { id: "desc" }],
      skip,
      take,
      select: {
        id: true,
        orderNumber: true,
        source: true,
        status: true,
        paymentMode: true,
        paymentStatus: true,
        placedAt: true,
        paymentDueAt: true,
        grandTotal: true,
        items: { select: { productName: true, variantName: true, quantity: true }, orderBy: { id: "asc" } },
      },
    }),
  ]);
  return {
    data: rows.map((row) => {
      const first = row.items[0];
      return {
        id: row.id,
        orderNumber: row.orderNumber,
        status: row.status,
        paymentMode: row.paymentMode,
        paymentStatus: row.paymentStatus,
        website: row.source === "WEBSITE",
        placedAt: row.placedAt.toISOString(),
        paymentDueAt: row.status === "AWAITING_PAYMENT" ? (row.paymentDueAt?.toISOString() ?? null) : null,
        total: row.grandTotal,
        itemCount: row.items.reduce((sum, item) => sum + item.quantity, 0),
        firstItemName: first ? itemDisplayName(first.productName, first.variantName) : "",
        moreItems: Math.max(0, row.items.length - 1),
      };
    }),
    meta: pageMeta(page, MY_ORDERS_PAGE_SIZE, total),
  };
}

/**
 * The same answer, marked as saying for certain that no order was placed (NOTHING_ORDERED), so the
 * checkout page asks again under a new key instead of getting this answer back.
 */
function nothingOrdered(error: AppError): AppError {
  const details = error.details;
  const kept =
    details === undefined
      ? {}
      : typeof details === "object" && details !== null && !Array.isArray(details)
        ? details
        : { reasons: details };
  return new AppError(error.code, error.status, error.message, {
    details: { ...kept, ...NOTHING_ORDERED },
    ...(error.headers && { headers: error.headers }),
    cause: error,
  });
}

/** POST /api/customer/orders: filed for the admin app, which places it; answers with the order. */
export async function placeMyOrder(
  principal: CustomerPrincipal,
  input: PlaceOrder,
  idempotency: IdempotencyContext,
  botCheck: { token: string | null; ip: string | null } = { token: null, ip: null },
): Promise<{ data: PlacedOrderDto; replayed: boolean }> {
  const customerId = requireCustomer(principal);
  // Every website order holds stock (an unpaid one for a while, a COD one costs a courier trip if it is
  // fake): a person must have solved the bot check.
  if (!(await verifyTurnstile(botCheck.token, botCheck.ip))) {
    throw new ValidationError(CHECKOUT_MESSAGES.botCheck, [{ path: "captcha", message: CHECKOUT_MESSAGES.botCheck }]);
  }
  // Cheap checks first (the admin app checks everything again).
  const address = await db.customerAddress.findFirst({
    where: { id: input.addressId, customerId },
    select: { id: true },
  });
  if (!address) throw new BusinessRuleError(CHECKOUT_MESSAGES.noAddress);
  if (input.paymentMode === "PREPAID" && !getRazorpayCheckoutConfig()) {
    throw new BusinessRuleError(CHECKOUT_MESSAGES.onlinePaymentOff, { details: { reason: "ONLINE_PAYMENT_OFF" } });
  }
  const filed = await fileOrderRequest({
    kind: "PLACE",
    accountId: principal.userId,
    customerId,
    idempotencyKey: idempotency.key,
    requestHash: idempotency.requestHash,
    payload: input as unknown as Prisma.InputJsonValue,
  });
  let answer: Awaited<ReturnType<typeof waitForOrderRequest>>;
  try {
    answer = await waitForOrderRequest(filed.id);
  } catch (error) {
    // Given up before it started: nothing was ordered ("taking longer" stays unmarked: it may still be).
    if (error instanceof ProviderError && error.message === CHECKOUT_MESSAGES.notPlaced) throw nothingOrdered(error);
    throw error;
  }
  if (answer.status === "REJECTED") throw nothingOrdered(rejectionError(answer.result));
  if (!answer.orderId) throw rejectionError(answer.result);
  const order = await readMyOrder(customerId, answer.orderId);
  return {
    data: { order: toCustomerOrderDto(order, await readExtras(order)), payment: await checkoutPaymentFor(order) },
    replayed: !filed.created,
  };
}

/** GET /api/customer/orders/{id}: one of the customer's own orders, with what can be done with it. */
export async function getMyOrder(principal: CustomerPrincipal, orderId: string): Promise<CustomerOrderDto> {
  return myOrderView(requireCustomer(principal), orderId);
}

/**
 * POST /api/customer/orders/{id}/pay: what Checkout needs to pay an order waiting for its payment. When
 * its Razorpay order could not be made at placing time, the admin app is asked to make it now.
 */
export async function startMyPayment(principal: CustomerPrincipal, orderId: string): Promise<CheckoutPaymentDto> {
  const customerId = requireCustomer(principal);
  if (!getRazorpayCheckoutConfig()) throw new BusinessRuleError(CHECKOUT_MESSAGES.onlinePaymentOff);
  let order = await readMyOrder(customerId, orderId);
  if (order.status !== "AWAITING_PAYMENT") {
    throw new BusinessRuleError(order.paymentExpiredAt ? CHECKOUT_MESSAGES.tooLate : CHECKOUT_MESSAGES.notWaiting);
  }
  if (!order.paymentDueAt || order.paymentDueAt.getTime() <= Date.now()) {
    throw new BusinessRuleError(CHECKOUT_MESSAGES.tooLate);
  }
  if (!order.gatewayOrderId) {
    const filed = await fileOrderRequest({
      kind: "PAY",
      accountId: principal.userId,
      customerId,
      idempotencyKey: `pay-${orderId}-${randomUUID()}`,
      requestHash: sha256Hex(`PAY ${orderId}`),
      payload: { orderId },
      orderId,
    });
    const answer = await waitForOrderRequest(filed.id);
    if (answer.status === "REJECTED") throw rejectionError(answer.result);
    order = await readMyOrder(customerId, orderId);
  }
  const payment = await checkoutPaymentFor(order);
  if (!payment) throw new BusinessRuleError(CHECKOUT_MESSAGES.paymentNotReady);
  return payment;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * POST /api/customer/orders/{id}/pay/verify: Razorpay Checkout's success data, for the Razorpay order
 * stored on our side (never the one the browser sent). It is stored for the admin app's worker, which
 * checks Razorpay's signature with the key secret (the shop app has none; one app for both checks it
 * here too, and refuses a wrong one at once), then reads the payment from Razorpay and confirms the
 * order. Waits a few seconds for that; the order may still be AWAITING_PAYMENT ("confirming") when it
 * answers.
 */
export async function verifyMyPayment(
  principal: CustomerPrincipal,
  orderId: string,
  input: VerifyPayment,
): Promise<CustomerOrderDto> {
  const customerId = requireCustomer(principal);
  if (!getRazorpayCheckoutConfig()) throw new BusinessRuleError(CHECKOUT_MESSAGES.onlinePaymentOff);
  const order = await readMyOrder(customerId, orderId);
  if (!order.gatewayOrderId || order.gatewayOrderId !== input.razorpayOrderId) {
    throw new ValidationError(CHECKOUT_MESSAGES.wrongPayment);
  }
  const api = getRazorpayConfig();
  if (
    api &&
    !verifyCheckoutSignature(order.gatewayOrderId, input.razorpayPaymentId, input.razorpaySignature, api.keySecret)
  ) {
    logger.warn("checkout signature refused", { orderId, razorpayPaymentId: input.razorpayPaymentId });
    throw new ValidationError(CHECKOUT_MESSAGES.badSignature);
  }
  await storeWebhookEvent({
    provider: "RAZORPAY",
    // With part of the signature: a wrong one sent first (the shop app cannot check it) must not stop
    // the right one from being stored for the same payment.
    eventId: `checkout-${input.razorpayPaymentId}-${input.razorpaySignature.slice(0, 16).toLowerCase()}`,
    eventType: CHECKOUT_VERIFIED_EVENT,
    payload: {
      orderId: order.gatewayOrderId,
      paymentId: input.razorpayPaymentId,
      signature: input.razorpaySignature.toLowerCase(),
    },
  });
  // One app for both (development, tests): settle it here while the customer waits.
  if (runsWorkers(getEnv().APP_SURFACE)) void requestWebhookProcessing();
  if (order.status === "AWAITING_PAYMENT") {
    const deadline = Date.now() + PAYMENT_CONFIRM_WAIT_MS;
    while (Date.now() < deadline) {
      const now = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
      if (now?.status !== "AWAITING_PAYMENT") break;
      await sleep(250);
    }
  }
  return myOrderView(customerId, orderId);
}

/**
 * POST /api/customer/orders/{id}/cancel: a website order not packed yet (or still unpaid) is cancelled
 * by the admin app; an online payment is refunded in full through Razorpay. Asking again answers the
 * same way (one cancellation per order).
 */
export async function cancelMyOrder(
  principal: CustomerPrincipal,
  orderId: string,
  input: CancelMyOrder,
): Promise<CustomerOrderDto> {
  const customerId = requireCustomer(principal);
  const view = await myOrderView(customerId, orderId);
  if (view.status === "CANCELLED") return view;
  if (!view.actions.canCancel) {
    throw new BusinessRuleError(view.website ? MY_ORDERS_MESSAGES.tooLateToCancel : MY_ORDERS_MESSAGES.notWebsite);
  }
  // One cancellation per order; a request that never got through (not started in time, or a passing
  // failure on our side) may be asked again, under a new key.
  const earlier = await db.orderRequest.findMany({
    where: { accountId: principal.userId, kind: "CANCEL", orderId },
    select: { status: true, result: true },
  });
  const failedBefore = earlier.filter(
    (request) =>
      request.status === "ABANDONED" || (request.status === "REJECTED" && rejectionError(request.result).status >= 500),
  ).length;
  const filed = await fileOrderRequest({
    kind: "CANCEL",
    accountId: principal.userId,
    customerId,
    idempotencyKey: `cancel-${orderId}-${failedBefore}`,
    requestHash: sha256Hex(`CANCEL ${orderId} ${failedBefore}`),
    payload: { orderId, ...(input.reason && { reason: input.reason }) },
    orderId,
  });
  let answer: Awaited<ReturnType<typeof waitForOrderRequest>>;
  try {
    answer = await waitForOrderRequest(filed.id);
  } catch (error) {
    // The waiting words are about placing an order: say it about cancelling.
    if (error instanceof ProviderError) {
      throw new ProviderError(
        error.message === CHECKOUT_MESSAGES.slow ? MY_ORDERS_MESSAGES.cancelSlow : MY_ORDERS_MESSAGES.cancelNotDone,
        { unavailable: true },
      );
    }
    throw error;
  }
  if (answer.status === "REJECTED") throw rejectionError(answer.result);
  return myOrderView(customerId, orderId);
}

/** GET /api/customer/orders/{id}/invoice: the order's issued invoice as a PDF (from its stored snapshot). */
export async function myInvoicePdf(principal: CustomerPrincipal, orderId: string): Promise<PdfFile> {
  const customerId = requireCustomer(principal);
  const order = await db.order.findFirst({ where: { id: orderId, customerId }, select: { id: true } });
  if (!order) throw new NotFoundError("Order");
  const invoice = await db.invoice.findUnique({
    where: { activeForOrderId: order.id },
    select: { invoiceNumber: true, status: true, data: true },
  });
  if (!invoice) throw new NotFoundError("Invoice");
  const bytes = await renderInvoiceDocument({
    snapshot: parseInvoiceSnapshot(invoice.data),
    status: invoice.status,
    cancelledAt: null,
    cancellationReason: null,
  });
  return { bytes, filename: invoicePdfFilename(invoice.invoiceNumber) };
}
