/**
 * Order lifecycle and money rules (pure, client-safe). See docs/lifecycles.md.
 */
import { MONEY_LIMITS } from "@/config/constants";
import { allocateProportionally, applyBps, BPS_DENOMINATOR, includedTax } from "@/lib/money";

export const ORDER_STATUSES = [
  "PENDING",
  "AWAITING_PAYMENT",
  "CONFIRMED",
  "PACKED",
  "SHIPPED",
  "DELIVERED",
  "CANCELLED",
  "RETURNED",
] as const;
export type OrderStatusValue = (typeof ORDER_STATUSES)[number];

/**
 * Allowed transitions. Mirrored by the `guard_order_status_transition` trigger in the database.
 * RETURNED is reached only through the returns workflow (not via the status endpoint). AWAITING_PAYMENT
 * is a website order waiting for its online payment: only the payment confirms it (or it is cancelled).
 */
export const ORDER_TRANSITIONS: Record<OrderStatusValue, readonly OrderStatusValue[]> = {
  PENDING: ["AWAITING_PAYMENT", "CONFIRMED", "CANCELLED"],
  AWAITING_PAYMENT: ["CONFIRMED", "CANCELLED"],
  CONFIRMED: ["PACKED", "SHIPPED", "DELIVERED", "CANCELLED"],
  PACKED: ["SHIPPED", "DELIVERED", "CANCELLED"],
  SHIPPED: ["DELIVERED", "RETURNED"],
  DELIVERED: ["RETURNED"],
  CANCELLED: [],
  RETURNED: [],
};

/** Targets the admin may request through POST /orders/{id}/status. */
export const MANUAL_STATUS_TARGETS = ["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED"] as const;
export type ManualStatusTarget = (typeof MANUAL_STATUS_TARGETS)[number];

export function canTransition(from: OrderStatusValue, to: OrderStatusValue): boolean {
  return ORDER_TRANSITIONS[from].includes(to);
}

/**
 * Statuses in which stock is reserved for the order: confirmed but not yet handed over, or a website
 * order waiting for its online payment (stock is held while the customer pays).
 */
export function holdsReservation(status: OrderStatusValue): boolean {
  return status === "AWAITING_PAYMENT" || status === "CONFIRMED" || status === "PACKED";
}

/** Statuses after the parcel left the shop (stock already deducted). */
export function isPostHandover(status: OrderStatusValue): boolean {
  return status === "SHIPPED" || status === "DELIVERED" || status === "RETURNED";
}

export function isTerminal(status: OrderStatusValue): boolean {
  return status === "CANCELLED" || status === "RETURNED";
}

/** Why the admin takes no payment for a website order waiting for its online payment. */
export const AWAITING_ONLINE_PAYMENT =
  "The customer is paying for this order online on the website: their payment is recorded by itself.";

/** Statuses counted as sales on the dashboard. */
export const SALES_STATUSES: readonly OrderStatusValue[] = ["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED"];

export interface OrderEditability {
  /** Items, quantities, discounts, shipping charge, source, payment mode, placedAt */
  items: boolean;
  /** Shipping & billing addresses, customer notes */
  addresses: boolean;
  /** Internal notes */
  internalNotes: boolean;
}

export function orderEditability(status: OrderStatusValue): OrderEditability {
  switch (status) {
    case "PENDING":
      return { items: true, addresses: true, internalNotes: true };
    // The amount of an order waiting for its online payment is what the customer is paying.
    case "AWAITING_PAYMENT":
    case "CONFIRMED":
    case "PACKED":
      return { items: false, addresses: true, internalNotes: true };
    case "SHIPPED":
    case "DELIVERED":
    case "RETURNED":
    case "CANCELLED":
      return { items: false, addresses: false, internalNotes: true };
  }
}

// ───────────── Totals ─────────────

export type OrderDiscountKind = "NONE" | "PERCENTAGE" | "FIXED";

export interface OrderLineInput {
  /** Caller-defined key (e.g. variant id) echoed in the result. */
  key: string;
  quantity: number;
  unitMrp: number;
  /** Selling price before product discount (GST-inclusive). */
  unitPrice: number;
  /** Product discount per unit. */
  unitDiscount: number;
  unitCost: number;
  /** GST rate (bps); ignored when GST does not apply. */
  taxRateBps: number;
}

export interface OrderTotalsInput {
  lines: OrderLineInput[];
  orderDiscount: { type: OrderDiscountKind; value: number };
  shippingCharge: number;
  /** Cash on delivery fee (COD orders only; 0 by default). Like shipping, it carries no separate GST. */
  codFee?: number;
  gstApplicable: boolean;
}

export interface ComputedOrderLine {
  key: string;
  quantity: number;
  unitMrp: number;
  unitPrice: number;
  unitDiscount: number;
  unitFinalPrice: number;
  unitCost: number;
  lineSubtotal: number;
  orderDiscountShare: number;
  lineTotal: number;
  taxRateBps: number;
  taxableValue: number;
  taxAmount: number;
}

export interface ComputedOrderTotals {
  lines: ComputedOrderLine[];
  itemsSubtotal: number;
  orderDiscountType: OrderDiscountKind;
  orderDiscountValue: number;
  orderDiscountAmount: number;
  shippingCharge: number;
  codFee: number;
  taxTotal: number;
  grandTotal: number;
  totalCost: number;
}

export class OrderTotalsError extends Error {
  constructor(
    message: string,
    readonly field?: string,
  ) {
    super(message);
    this.name = "OrderTotalsError";
  }
}

/**
 * Computes all order money fields from server-side prices. Throws OrderTotalsError for invalid input.
 * The result satisfies every CHECK constraint on `orders` / `order_items`.
 */
export function computeOrderTotals(input: OrderTotalsInput): ComputedOrderTotals {
  if (input.lines.length === 0) throw new OrderTotalsError("An order needs at least one item.", "items");
  const keys = new Set<string>();

  const base = input.lines.map((line) => {
    if (keys.has(line.key)) throw new OrderTotalsError("The same item appears more than once.", "items");
    keys.add(line.key);
    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0)
      throw new OrderTotalsError("Quantities must be positive whole numbers.", "items");
    if (line.unitPrice <= 0 || line.unitPrice > line.unitMrp)
      throw new OrderTotalsError("Unit price must be positive and not exceed the MRP.", "items");
    if (line.unitDiscount < 0 || line.unitDiscount >= line.unitPrice)
      throw new OrderTotalsError("Invalid product discount.", "items");
    const unitFinalPrice = line.unitPrice - line.unitDiscount;
    const lineSubtotal = unitFinalPrice * line.quantity;
    return { line, unitFinalPrice, lineSubtotal };
  });

  const itemsSubtotal = base.reduce((sum, entry) => sum + entry.lineSubtotal, 0);

  const { type, value } = input.orderDiscount;
  let orderDiscountAmount = 0;
  let orderDiscountValue = 0;
  if (type === "PERCENTAGE") {
    if (!Number.isSafeInteger(value) || value <= 0 || value >= BPS_DENOMINATOR) {
      throw new OrderTotalsError(
        "Order discount percentage must be greater than 0% and less than 100%.",
        "orderDiscount",
      );
    }
    orderDiscountValue = value;
    orderDiscountAmount = applyBps(itemsSubtotal, value);
  } else if (type === "FIXED") {
    if (!Number.isSafeInteger(value) || value <= 0)
      throw new OrderTotalsError("Order discount must be greater than zero.", "orderDiscount");
    if (value >= itemsSubtotal)
      throw new OrderTotalsError("Order discount must be less than the items subtotal.", "orderDiscount");
    orderDiscountValue = value;
    orderDiscountAmount = value;
  } else if (value !== 0) {
    throw new OrderTotalsError("Order discount value must be 0 when there is no discount.", "orderDiscount");
  }

  if (
    !Number.isSafeInteger(input.shippingCharge) ||
    input.shippingCharge < 0 ||
    input.shippingCharge > MONEY_LIMITS.maxShippingCharge
  ) {
    throw new OrderTotalsError("Invalid shipping charge.", "shippingCharge");
  }
  const codFee = input.codFee ?? 0;
  if (!Number.isSafeInteger(codFee) || codFee < 0 || codFee > MONEY_LIMITS.maxCodFee) {
    throw new OrderTotalsError("Invalid cash on delivery fee.", "codFee");
  }

  const shares = allocateProportionally(
    orderDiscountAmount,
    base.map((entry) => entry.lineSubtotal),
  );

  const lines: ComputedOrderLine[] = base.map((entry, index) => {
    const share = shares[index] ?? 0;
    const lineTotal = entry.lineSubtotal - share;
    const taxRateBps = input.gstApplicable ? entry.line.taxRateBps : 0;
    const taxAmount = input.gstApplicable ? includedTax(lineTotal, taxRateBps) : 0;
    return {
      key: entry.line.key,
      quantity: entry.line.quantity,
      unitMrp: entry.line.unitMrp,
      unitPrice: entry.line.unitPrice,
      unitDiscount: entry.line.unitDiscount,
      unitFinalPrice: entry.unitFinalPrice,
      unitCost: entry.line.unitCost,
      lineSubtotal: entry.lineSubtotal,
      orderDiscountShare: share,
      lineTotal,
      taxRateBps,
      taxableValue: lineTotal - taxAmount,
      taxAmount,
    };
  });

  const grandTotal = itemsSubtotal - orderDiscountAmount + input.shippingCharge + codFee;
  if (grandTotal > MONEY_LIMITS.maxOrderTotal) throw new OrderTotalsError("The order total is too large.", "items");

  return {
    lines,
    itemsSubtotal,
    orderDiscountType: type,
    orderDiscountValue,
    orderDiscountAmount,
    shippingCharge: input.shippingCharge,
    codFee,
    taxTotal: lines.reduce((sum, line) => sum + line.taxAmount, 0),
    grandTotal,
    totalCost: lines.reduce((sum, line) => sum + line.unitCost * line.quantity, 0),
  };
}

/**
 * What the goods come to: the items after product and order discounts, before shipping and the COD fee.
 * Free shipping looks at this amount.
 */
export function goodsTotal(totals: Pick<ComputedOrderTotals, "itemsSubtotal" | "orderDiscountAmount">): number {
  return totals.itemsSubtotal - totals.orderDiscountAmount;
}

/** Order number: ORD-<business-local year>-<5+ digit sequence>. */
export function formatOrderNumber(year: number, sequence: number): string {
  return `ORD-${year}-${String(sequence).padStart(5, "0")}`;
}

export function orderSequenceKey(year: number): string {
  return `order:${year}`;
}
