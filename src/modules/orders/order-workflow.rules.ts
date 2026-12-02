/**
 * Order workflow rules (pure, client-safe): which variants can be sold, which manual status changes
 * are offered, which fields an update may change in each status and when returns can be recorded.
 * Complements orders.rules.ts (state machine, editability groups, totals). See docs/lifecycles.md §1, §5.
 */
import {
  MANUAL_STATUS_TARGETS,
  ORDER_TRANSITIONS,
  orderEditability,
  type ManualStatusTarget,
  type OrderEditability,
  type OrderStatusValue,
} from "./orders.rules";

export type ProductStatusValue = "DRAFT" | "ACTIVE" | "INACTIVE" | "ARCHIVED";
export type VariantStatusValue = "ACTIVE" | "INACTIVE" | "ARCHIVED";

/** Product statuses that may be sold on manual orders (DRAFT and ARCHIVED products cannot). */
export const SELLABLE_PRODUCT_STATUSES: readonly ProductStatusValue[] = ["ACTIVE", "INACTIVE"];
/** Variant statuses that may be sold on manual orders. */
export const SELLABLE_VARIANT_STATUSES: readonly VariantStatusValue[] = ["ACTIVE"];

/** True when a variant may be added to an order or confirmed. */
export function isSellable(productStatus: ProductStatusValue, variantStatus: VariantStatusValue): boolean {
  return SELLABLE_PRODUCT_STATUSES.includes(productStatus) && SELLABLE_VARIANT_STATUSES.includes(variantStatus);
}

export const ORDER_STATUS_LABELS: Record<OrderStatusValue, string> = {
  PENDING: "Pending",
  AWAITING_PAYMENT: "Awaiting payment",
  CONFIRMED: "Confirmed",
  PACKED: "Packed",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  RETURNED: "Returned",
};

/** Lower-case status label for sentences ("is confirmed"). */
export function statusPhrase(status: OrderStatusValue): string {
  return ORDER_STATUS_LABELS[status].toLowerCase();
}

/**
 * Why a website cash on delivery order cannot be packed or handed to a courier yet: the website does not
 * verify phone numbers yet, so the owner calls the customer first (storefront plan §6).
 */
export function phoneCheckMessage(orderNumber: string, customerName: string, customerPhone: string): string {
  return `Call ${customerName} on ${customerPhone} to check cash on delivery order ${orderNumber} first (the website does not verify phone numbers yet), then press "Phone checked".`;
}

/**
 * Manual targets that an active (non-cancelled) shipment controls: SHIPPED/DELIVERED come from the
 * shipment's tracking, and the order cannot be cancelled until the shipment is cancelled.
 */
export const TARGETS_BLOCKED_BY_ACTIVE_SHIPMENT: readonly ManualStatusTarget[] = ["SHIPPED", "DELIVERED", "CANCELLED"];

/**
 * Status changes the admin may request through POST /orders/{id}/status right now: the state-machine
 * successors minus RETURNED (returns workflow only) and minus the shipment-controlled targets while an
 * active shipment exists.
 */
export function allowedManualTransitions(
  status: OrderStatusValue,
  options: { hasActiveShipment: boolean },
): ManualStatusTarget[] {
  // Only the customer's payment confirms an order waiting for its online payment; it can be cancelled.
  if (status === "AWAITING_PAYMENT") return ["CANCELLED"];
  const manual: readonly string[] = MANUAL_STATUS_TARGETS;
  return ORDER_TRANSITIONS[status].filter(
    (target): target is ManualStatusTarget =>
      manual.includes(target) &&
      !(options.hasActiveShipment && TARGETS_BLOCKED_BY_ACTIVE_SHIPMENT.includes(target as ManualStatusTarget)),
  );
}

// ───────────── Updates ─────────────

export const ORDER_UPDATE_FIELDS = [
  "items",
  "orderDiscount",
  "shippingCharge",
  "codFee",
  "source",
  "paymentMode",
  "placedAt",
  "shippingAddress",
  "billingAddress",
  "customerNotes",
  "internalNotes",
] as const;
export type OrderUpdateField = (typeof ORDER_UPDATE_FIELDS)[number];

/** Editability group (see orderEditability) that governs each updatable field. */
export const ORDER_UPDATE_FIELD_GROUP: Record<OrderUpdateField, keyof OrderEditability> = {
  items: "items",
  orderDiscount: "items",
  shippingCharge: "items",
  codFee: "items",
  source: "items",
  paymentMode: "items",
  placedAt: "items",
  shippingAddress: "addresses",
  billingAddress: "addresses",
  customerNotes: "addresses",
  internalNotes: "internalNotes",
};

export const ORDER_UPDATE_FIELD_LABELS: Record<OrderUpdateField, string> = {
  items: "items",
  orderDiscount: "order discount",
  shippingCharge: "shipping charge",
  codFee: "cash on delivery fee",
  source: "order source",
  paymentMode: "payment mode",
  placedAt: "order date",
  shippingAddress: "shipping address",
  billingAddress: "billing address",
  customerNotes: "customer notes",
  internalNotes: "internal notes",
};

/** Fields whose change makes the server recompute all order totals from current catalogue prices. */
export const PRICING_UPDATE_FIELDS: readonly OrderUpdateField[] = [
  "items",
  "orderDiscount",
  "shippingCharge",
  "codFee",
];

/** The subset of `fields` that may NOT be changed while the order has `status`. */
export function disallowedUpdateFields(
  status: OrderStatusValue,
  fields: readonly OrderUpdateField[],
): OrderUpdateField[] {
  const editability = orderEditability(status);
  return fields.filter((field) => !editability[ORDER_UPDATE_FIELD_GROUP[field]]);
}

function joinList(parts: string[]): string {
  if (parts.length <= 1) return parts.join("");
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** Friendly explanation for a rejected update. */
export function describeDisallowedUpdate(status: OrderStatusValue, fields: readonly OrderUpdateField[]): string {
  const labels = fields.map((field) => ORDER_UPDATE_FIELD_LABELS[field]);
  const subject = `The ${joinList(labels)} cannot be changed because the order is ${statusPhrase(status)}.`;
  const editability = orderEditability(status);
  if (editability.addresses) {
    return `${subject} Only the shipping and billing addresses, customer notes and internal notes can be changed after confirmation.`;
  }
  return `${subject} Only internal notes can be changed now.`;
}

// ───────────── Returns ─────────────

export type ReturnTypeValue = "CUSTOMER_RETURN" | "RTO";

/** Order status required to record each type of return. */
export const RETURN_REQUIRED_STATUS: Record<ReturnTypeValue, OrderStatusValue> = {
  CUSTOMER_RETURN: "DELIVERED",
  RTO: "SHIPPED",
};

/** Which return types can be recorded now (for the order detail page). */
export function returnOptions(
  status: OrderStatusValue,
  hasReturnableUnits: boolean,
): { customerReturn: boolean; rto: boolean } {
  return {
    customerReturn: hasReturnableUnits && status === RETURN_REQUIRED_STATUS.CUSTOMER_RETURN,
    rto: hasReturnableUnits && status === RETURN_REQUIRED_STATUS.RTO,
  };
}
