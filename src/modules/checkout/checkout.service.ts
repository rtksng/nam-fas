import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { db, type Tx, withTransaction } from "@/lib/db";
import { AppError, BusinessRuleError, InsufficientStockError, NotFoundError, ProviderError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import {
  createRazorpayOrder,
  findRazorpayOrdersByReceipt,
  getRazorpayConfig,
  RazorpayError,
  type RazorpayOrder,
} from "@/lib/payments/razorpay";
import type { RecipientAddress } from "@/lib/validation/address";
import { zodToValidationError } from "@/lib/validation/zod-errors";
import { isChargeable } from "@/modules/catalog/catalog.rules";
import { awaitPaymentStep, confirmOrderStep, type LockedOrder } from "@/modules/orders/orders.core";
import { priceWithShopRules, resolveLines, type ResolvedLine } from "@/modules/orders/orders.lines";
import { insertWebsiteOrderTx } from "@/modules/orders/orders.service";
import { razorpayFailure } from "@/modules/razorpay/razorpay.errors";
import { getSettings } from "@/modules/settings/settings.service";
import { shopRulesFrom } from "@/modules/settings/shop-rules";

import {
  CHECKOUT_LINE_MESSAGES,
  CHECKOUT_MESSAGES,
  type CheckoutLineProblem,
  codRefusal,
  OPEN_COD_STATUSES,
  UNPAID_COOLDOWN,
  unpaidCooldownRefusal,
  unpaidLimitRefusal,
} from "./checkout.rules";
import { payRequestPayloadSchema, type PlaceOrder, placeOrderSchema } from "./checkout.schemas";
import type { ClaimedOrderRequest, OrderRequestOutcome } from "./order-requests.service";

/**
 * Placing website orders (storefront plan §6), in the admin app, for the order requests the shop app
 * files (order-requests.service.ts):
 * - Prices, the delivery charge and the COD fee come from the catalogue and the shop rules, never from
 *   the browser; only what the website shows can be ordered (active products of active categories).
 * - Cash on delivery: allowed while switched on, up to the shop rules' total and open-order limits; the
 *   order is confirmed at once (stock reserved, "order confirmed" email) and marked for a phone check
 *   before packing, since the website does not verify phone numbers yet.
 * - Online payment: the order waits for its payment (AWAITING_PAYMENT) with the stock reserved until the
 *   unpaid-hold shop rule runs out, and a Razorpay order for exactly its total is made for Checkout.
 * The customer is the audit actor. A customer's placements run one at a time (their open-order limits).
 */

const LATE_RAZORPAY = "the Razorpay order could not be made yet; the customer can start the payment again";

function checkoutContext(request: ClaimedOrderRequest): ServiceContext {
  return { adminId: null, customerId: request.customerId, requestId: `order-request-${request.id}` };
}

interface LineProblem {
  variantId: string;
  problem: CheckoutLineProblem;
  message: string;
}

function lineProblemsError(problems: LineProblem[]): BusinessRuleError {
  return new BusinessRuleError("Some items in your cart cannot be ordered as they are. Please check your cart.", {
    details: { items: problems },
  });
}

/** The lines the website cannot sell as they are (hidden, unpriced, sold out or short), never with counts. */
async function websiteLineProblems(tx: Tx, lines: readonly ResolvedLine[]): Promise<LineProblem[]> {
  const variants = await tx.productVariant.findMany({
    where: { id: { in: lines.map((line) => line.variantId) } },
    select: { id: true, status: true, product: { select: { status: true, category: { select: { status: true } } } } },
  });
  const byId = new Map(variants.map((variant) => [variant.id, variant]));
  const problems: LineProblem[] = [];
  for (const line of lines) {
    const variant = byId.get(line.variantId);
    const shown =
      variant !== undefined &&
      variant.status === "ACTIVE" &&
      variant.product.status === "ACTIVE" &&
      variant.product.category.status === "ACTIVE" &&
      isChargeable({ sellingPrice: line.unitPrice, discountPerUnit: line.unitDiscount, mrp: line.unitMrp });
    const problem: CheckoutLineProblem | null = !shown
      ? "UNAVAILABLE"
      : line.availableStock <= 0
        ? "SOLD_OUT"
        : line.availableStock < line.quantity
          ? "NOT_ENOUGH_STOCK"
          : null;
    if (problem) problems.push({ variantId: line.variantId, problem, message: CHECKOUT_LINE_MESSAGES[problem] });
  }
  return problems;
}

/** Stock that ran out between the check and the reservation, worded for the customer (no counts). */
function soldOutMeanwhile(error: InsufficientStockError): BusinessRuleError {
  const shortages = (error.details as { shortages?: { variantId?: string; available?: number }[] } | undefined)
    ?.shortages;
  return lineProblemsError(
    (shortages ?? []).map((shortage) => {
      const problem: CheckoutLineProblem = (shortage.available ?? 0) <= 0 ? "SOLD_OUT" : "NOT_ENOUGH_STOCK";
      return { variantId: shortage.variantId ?? "", problem, message: CHECKOUT_LINE_MESSAGES[problem] };
    }),
  );
}

/** The order of a PLACE request, in the caller's transaction (which also links it to the request). */
async function placeWebsiteOrderTx(
  tx: Tx,
  request: ClaimedOrderRequest,
  input: PlaceOrder,
): Promise<{ id: string; orderNumber: string }> {
  // One customer's orders are placed one at a time, so the open-order limits hold.
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`checkout:${request.customerId}`}, 0))`;
  const settings = await getSettings(tx);
  const rules = shopRulesFrom(settings);
  const customer = await tx.customer.findUnique({
    where: { id: request.customerId },
    select: { id: true, name: true, phone: true, email: true },
  });
  if (!customer) throw new NotFoundError("Customer");
  const saved = await tx.customerAddress.findFirst({
    where: { id: input.addressId, customerId: customer.id },
    select: {
      name: true,
      phone: true,
      line1: true,
      line2: true,
      landmark: true,
      city: true,
      state: true,
      pincode: true,
      country: true,
    },
  });
  if (!saved) throw new BusinessRuleError(CHECKOUT_MESSAGES.noAddress);
  const address: RecipientAddress = {
    ...saved,
    line2: saved.line2 ?? undefined,
    landmark: saved.landmark ?? undefined,
  };

  const lines = await resolveLines(tx, input.items);
  const problems = await websiteLineProblems(tx, lines);
  if (problems.length > 0) throw lineProblemsError(problems);
  const totals = priceWithShopRules(
    lines,
    {
      orderDiscount: { type: "NONE", value: 0 },
      paymentMode: input.paymentMode,
      gstApplicable: settings.gstRegistered,
    },
    rules,
  );

  if (input.paymentMode === "COD") {
    const openCodOrders = await tx.order.count({
      where: { customerId: customer.id, paymentMode: "COD", status: { in: [...OPEN_COD_STATUSES] } },
    });
    const refusal = codRefusal({
      codEnabled: rules.codEnabled,
      total: totals.grandTotal,
      maxTotal: rules.codMaxOrderTotal,
      openCodOrders,
      maxOpenOrders: rules.codMaxOpenOrders,
    });
    if (refusal) throw new BusinessRuleError(refusal, { details: { reason: "COD_NOT_AVAILABLE" } });
  } else {
    if (!getRazorpayConfig()) {
      throw new BusinessRuleError(CHECKOUT_MESSAGES.onlinePaymentOff, { details: { reason: "ONLINE_PAYMENT_OFF" } });
    }
    const openUnpaid = await tx.order.count({ where: { customerId: customer.id, status: "AWAITING_PAYMENT" } });
    const refusal = unpaidLimitRefusal(openUnpaid, rules.unpaidMaxOpenOrders, rules.unpaidHoldMinutes);
    if (refusal) throw new BusinessRuleError(refusal, { details: { reason: "TOO_MANY_UNPAID" } });
    const expiredRecently = await tx.order.count({
      where: {
        customerId: customer.id,
        paymentExpiredAt: { gte: new Date(Date.now() - UNPAID_COOLDOWN.hours * 60 * 60_000) },
      },
    });
    const cooldown = unpaidCooldownRefusal(expiredRecently);
    if (cooldown) throw new BusinessRuleError(cooldown, { details: { reason: "UNPAID_COOLDOWN" } });
  }

  const ctx = checkoutContext(request);
  const placed = await insertWebsiteOrderTx(
    tx,
    {
      customer,
      address,
      paymentMode: input.paymentMode,
      lines,
      totals,
      gstApplicable: settings.gstRegistered,
      timeZone: settings.timeZone,
      customerNotes: input.customerNotes ?? null,
    },
    ctx,
  );
  const order: LockedOrder = { id: placed.id, orderNumber: placed.orderNumber, status: "PENDING" };
  try {
    if (input.paymentMode === "COD") {
      await confirmOrderStep(tx, order, {
        ctx,
        note: "Placed on the website: cash on delivery (call the customer before packing)",
      });
    } else {
      await awaitPaymentStep(tx, order, {
        ctx,
        note: "Placed on the website: waiting for the online payment",
        dueAt: new Date(Date.now() + rules.unpaidHoldMinutes * 60_000),
      });
    }
  } catch (error) {
    if (error instanceof InsufficientStockError) throw soldOutMeanwhile(error);
    throw error;
  }
  return placed;
}

/** PLACE: the order (once, even when the request is carried out again), then its Razorpay order. */
export async function carryOutPlaceRequest(request: ClaimedOrderRequest): Promise<OrderRequestOutcome> {
  let orderId = request.orderId;
  if (!orderId) {
    const parsed = placeOrderSchema.safeParse(request.payload);
    if (!parsed.success) throw zodToValidationError(parsed.error);
    orderId = await withTransaction(async (tx) => {
      const placed = await placeWebsiteOrderTx(tx, request, parsed.data);
      await tx.orderRequest.update({ where: { id: request.id }, data: { orderId: placed.id }, select: { id: true } });
      return placed.id;
    });
  }
  // The order exists from here on: nothing below may turn the answer into an error.
  try {
    const order = await db.order.findUnique({ where: { id: orderId }, select: { status: true } });
    if (order?.status === "AWAITING_PAYMENT") await ensureRazorpayOrder(orderId);
  } catch (error) {
    logger.warn(LATE_RAZORPAY, { orderId, error });
  }
  return { orderId, result: { orderId } };
}

/** PAY: the Razorpay order of an unpaid website order whose first try could not reach Razorpay. */
export async function carryOutPayRequest(request: ClaimedOrderRequest): Promise<OrderRequestOutcome> {
  const parsed = payRequestPayloadSchema.safeParse(request.payload);
  if (!parsed.success) throw zodToValidationError(parsed.error);
  const { orderId } = parsed.data;
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { customerId: true, status: true, paymentDueAt: true },
  });
  if (!order || order.customerId !== request.customerId) throw new NotFoundError("Order");
  if (order.status !== "AWAITING_PAYMENT") throw new BusinessRuleError(CHECKOUT_MESSAGES.notWaiting);
  if (!order.paymentDueAt || order.paymentDueAt.getTime() <= Date.now()) {
    throw new BusinessRuleError(CHECKOUT_MESSAGES.tooLate);
  }
  const gatewayOrderId = await ensureRazorpayOrder(orderId);
  if (!gatewayOrderId) throw new ProviderError(CHECKOUT_MESSAGES.paymentNotReady, { unavailable: true });
  return { orderId, result: { orderId, gatewayOrderId } };
}

/** The `order_id` note we give each Razorpay order (to recognise one whose answer was lost). */
export function razorpayOrderNoteId(remote: RazorpayOrder): string | null {
  const notes = remote.notes;
  if (typeof notes !== "object" || notes === null || Array.isArray(notes)) return null;
  const value = (notes as Record<string, unknown>).order_id;
  return typeof value === "string" ? value : null;
}

/**
 * The Razorpay order a website order is paid with, made once for exactly what it owes, with our order
 * number as its receipt. When Razorpay's answer is lost, the order it may have made all the same is
 * found by its receipt before anything else is tried. Null when the order no longer waits for payment.
 */
export async function ensureRazorpayOrder(orderId: string): Promise<string | null> {
  const config = getRazorpayConfig();
  if (!config) throw new BusinessRuleError(CHECKOUT_MESSAGES.onlinePaymentOff);
  const order = await db.order.findUnique({
    where: { id: orderId },
    select: { id: true, orderNumber: true, status: true, grandTotal: true, amountPaid: true, gatewayOrderId: true },
  });
  if (!order) throw new NotFoundError("Order");
  if (order.gatewayOrderId) return order.gatewayOrderId;
  if (order.status !== "AWAITING_PAYMENT") return null;
  const amount = order.grandTotal - order.amountPaid;
  let remote: RazorpayOrder;
  try {
    remote = await createRazorpayOrder(config, {
      amount,
      receipt: order.orderNumber,
      notes: { order_id: order.id, order_number: order.orderNumber },
    });
  } catch (error) {
    if (!(error instanceof RazorpayError) || error.kind !== "uncertain")
      throw razorpayFailure(error, "start the payment");
    const found = await findRazorpayOrdersByReceipt(config, order.orderNumber).catch(() => []);
    const made = found.find((candidate) => candidate.amount === amount && razorpayOrderNoteId(candidate) === order.id);
    if (!made) throw razorpayFailure(error, "start the payment");
    remote = made;
  }
  await db.order.updateMany({ where: { id: order.id, gatewayOrderId: null }, data: { gatewayOrderId: remote.id } });
  const saved = await db.order.findUniqueOrThrow({ where: { id: order.id }, select: { gatewayOrderId: true } });
  return saved.gatewayOrderId;
}

/** True for an error the customer should see as it is (business rules, missing things). */
export function isCustomerFacing(error: unknown): error is AppError {
  return error instanceof AppError && error.status < 500;
}
