/**
 * Pure helpers for the order detail page (client-safe, unit-tested): which actions to offer and what
 * they do, sensible next shipment statuses, return-quantity maths and form → API payload mapping.
 * The server stays authoritative for every money and stock decision; these helpers only shape the UI.
 */
import type { z } from "zod";

import type { PaymentMode, ShipmentStatus, ShippingProvider } from "@/generated/prisma/enums";
import { isApiError } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import type { RecipientAddressInput } from "@/lib/validation/address";
import {
  AWAITING_ONLINE_PAYMENT,
  holdsReservation,
  type ManualStatusTarget,
  type OrderStatusValue,
} from "@/modules/orders/orders.rules";
import type { CreateReturnInput, ReceiveReturnInput, UpdateOrderInput } from "@/modules/orders/orders.schemas";
import type { OrderDetailDto, OrderItemDto } from "@/modules/orders/orders.types";
import { DEFAULT_PARCEL, type ParcelDefaults, parcelFor } from "@/modules/settings/parcel";
import {
  isPostHandoverStatus,
  SHIPMENT_STATUS_LABELS,
  type ShipmentStatusValue,
} from "@/modules/shipping/shipping.rules";
import type {
  CreateShipmentInput,
  MANUAL_EVENT_STATUSES,
  ManualShipmentEventInput,
  UpdateShipmentInput,
} from "@/modules/shipping/shipping.schemas";

/** JSON form of a DTO: `Date` fields arrive from the API as ISO strings. */
export type Serialized<T> = T extends Date
  ? string
  : T extends readonly (infer U)[]
    ? Serialized<U>[]
    : T extends object
      ? { [K in keyof T]: Serialized<T[K]> }
      : T;

export type ManualEventStatus = (typeof MANUAL_EVENT_STATUSES)[number];

// ───────────── Small formatting helpers ─────────────

export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

export function totalUnits(items: readonly { quantity: number }[]): number {
  return items.reduce((sum, item) => sum + item.quantity, 0);
}

/** "Kanjivaram Silk – Red" (variant name only for named variants). */
export function itemTitle(item: { productName: string; variantName: string | null }): string {
  return item.variantName ? `${item.productName} – ${item.variantName}` : item.productName;
}

/** True for any 8-4-4-4-12 hexadecimal id (UUID v4/v7…); other values cannot be an order id. */
export function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

/** 404, or a 400 for a malformed id: the order cannot be shown ("not found" state). */
export function isNotFoundError(error: unknown): boolean {
  return isApiError(error) && (error.status === 404 || (error.status === 400 && error.code === "VALIDATION_ERROR"));
}

// ───────────── Header status actions ─────────────

const STATUS_ACTION_ORDER: readonly ManualStatusTarget[] = ["CONFIRMED", "PACKED", "SHIPPED", "DELIVERED", "CANCELLED"];

export interface StatusActionPlan {
  /** Next-step buttons shown directly in the header. */
  primary: ManualStatusTarget[];
  /** Less common or destructive changes, offered in the "More actions" menu. */
  menu: ManualStatusTarget[];
}

/**
 * Splits the server's `allowedTransitions` into header buttons and menu items. Confirm and pack are the
 * natural next steps; "delivered" is the next step only for an order shipped without a tracked
 * shipment. Shipping/delivering without a courier and cancelling stay in the menu.
 */
export function planStatusActions(status: OrderStatusValue, allowed: readonly ManualStatusTarget[]): StatusActionPlan {
  const plan: StatusActionPlan = { primary: [], menu: [] };
  for (const target of STATUS_ACTION_ORDER) {
    if (!allowed.includes(target)) continue;
    const isPrimary = target === "CONFIRMED" || target === "PACKED" || (target === "DELIVERED" && status === "SHIPPED");
    plan[isPrimary ? "primary" : "menu"].push(target);
  }
  return plan;
}

export type StatusCopyOrder = Pick<OrderDetailDto, "orderNumber" | "status" | "items" | "paymentSummary" | "invoice">;

export interface StatusActionCopy {
  /** Button or menu label. */
  label: string;
  title: string;
  description: string;
  /** What will happen, in plain language. */
  consequences: string[];
  confirmLabel: string;
  pendingLabel: string;
  cancelLabel: string;
  success: string;
  destructive: boolean;
  /** CANCELLED requires a reason; every other change takes an optional note for the history. */
  input: { kind: "reason" | "note"; label: string; placeholder: string };
}

const NOTE_INPUT = {
  kind: "note",
  label: "Note for the order history",
  placeholder: "Optional, e.g. packed by Meena",
} as const;

/** Labels, consequences and messages for a manual status change. */
export function statusActionCopy(target: ManualStatusTarget, order: StatusCopyOrder): StatusActionCopy {
  const units = plural(totalUnits(order.items), "unit");
  const lines = plural(order.items.length, "item");
  const due = order.paymentSummary.balanceDue;
  const dueNote =
    due > 0
      ? `${formatINR(due)} is still due. Money collected at handover is not recorded automatically — record it in Payments.`
      : null;
  const base = { cancelLabel: "Cancel", destructive: false, input: NOTE_INPUT };

  switch (target) {
    case "CONFIRMED":
      return {
        ...base,
        label: "Confirm order",
        title: `Confirm order ${order.orderNumber}?`,
        description: "Confirming reserves stock so these items cannot be sold to anyone else.",
        consequences: [
          `${units} will be reserved across ${lines}.`,
          "If any item does not have enough available stock, nothing is reserved and you will see which items are short.",
          "After confirming, only the addresses and notes can be changed — not the items or prices.",
        ],
        confirmLabel: "Confirm order",
        pendingLabel: "Confirming…",
        success: `Order ${order.orderNumber} confirmed. Stock is reserved.`,
      };
    case "PACKED":
      return {
        ...base,
        label: "Mark as packed",
        title: `Mark ${order.orderNumber} as packed?`,
        description: "Use this once the parcel is packed and ready to hand over.",
        consequences: [
          "Stock stays reserved until the parcel is handed over.",
          "Next, create a shipment for the courier — or hand the parcel over in person.",
        ],
        confirmLabel: "Mark as packed",
        pendingLabel: "Saving…",
        success: `Order ${order.orderNumber} marked as packed.`,
      };
    case "SHIPPED":
      return {
        ...base,
        label: "Mark as shipped (without courier tracking)",
        title: `Mark ${order.orderNumber} as shipped?`,
        description:
          "Use this only if the parcel was handed over without recording a shipment here. To track a courier parcel with its AWB number, use “Create shipment” instead.",
        consequences: [`${units} will be deducted from your stock.`, "You can mark the order as delivered later."],
        confirmLabel: "Mark as shipped",
        pendingLabel: "Saving…",
        success: `Order ${order.orderNumber} marked as shipped. Stock was deducted.`,
      };
    case "DELIVERED": {
      const inPerson = order.status !== "SHIPPED";
      return {
        ...base,
        label: inPerson ? "Mark as delivered (handed over in person)" : "Mark as delivered",
        title: `Mark ${order.orderNumber} as delivered?`,
        description: inPerson
          ? "Use this when the customer collected the order or you delivered it yourself."
          : "Use this when the customer has received the parcel.",
        consequences: [
          ...(inPerson ? [`${units} will be deducted from your stock.`] : []),
          inPerson
            ? "The order will be completed (shipped and delivered in one step)."
            : "The order will be completed.",
          ...(dueNote ? [dueNote] : []),
        ],
        confirmLabel: "Mark as delivered",
        pendingLabel: "Saving…",
        success: `Order ${order.orderNumber} marked as delivered.`,
      };
    }
    case "CANCELLED": {
      const reserved = holdsReservation(order.status);
      const paid = order.paymentSummary.netPaid;
      return {
        label: "Cancel order",
        title: `Cancel order ${order.orderNumber}?`,
        description: "Cancelling cannot be undone.",
        consequences: [
          reserved
            ? `The ${units} reserved for this order will be released back to available stock.`
            : "No stock has been reserved for this order, so stock levels do not change.",
          ...(paid > 0
            ? [
                `${formatINR(paid)} has been paid. Payments are not refunded automatically: refund them in Payments (Razorpay payments through Razorpay).`,
              ]
            : []),
          ...(order.invoice
            ? [
                `Invoice ${order.invoice.invoiceNumber} will be cancelled with the order (if it was already in a GST return you filed, your CA may need a credit note).`,
              ]
            : []),
        ],
        confirmLabel: "Cancel order",
        pendingLabel: "Cancelling…",
        cancelLabel: "Keep order",
        success: reserved
          ? `Order ${order.orderNumber} cancelled. Reserved stock was released.`
          : `Order ${order.orderNumber} cancelled.`,
        destructive: true,
        input: { kind: "reason", label: "Reason for cancelling", placeholder: "e.g. Customer changed their mind" },
      };
    }
  }
}

/** Body of POST /orders/{id}/status for a confirmed dialog. */
export function statusChangePayload(
  target: ManualStatusTarget,
  text: string,
): { status: ManualStatusTarget; note?: string; reason?: string } {
  const value = text.trim();
  if (target === "CANCELLED") return { status: target, reason: value };
  return value ? { status: target, note: value } : { status: target };
}

// ───────────── Insufficient stock (409) ─────────────

export interface StockShortageLine {
  key: string;
  name: string;
  sku: string | null;
  requested: number;
  available: number;
}

/** The items that are short, from a 409 INSUFFICIENT_STOCK error (empty for any other error). */
export function stockShortagesFromError(error: unknown): StockShortageLine[] {
  if (!isApiError(error, "INSUFFICIENT_STOCK")) return [];
  const details = error.details as { shortages?: unknown } | undefined;
  if (!details || !Array.isArray(details.shortages)) return [];
  return details.shortages.flatMap((entry, index): StockShortageLine[] => {
    if (typeof entry !== "object" || entry === null) return [];
    const row = entry as Record<string, unknown>;
    const requested = typeof row.requested === "number" ? row.requested : null;
    const available = typeof row.available === "number" ? row.available : null;
    if (requested === null || available === null) return [];
    const sku = typeof row.sku === "string" && row.sku ? row.sku : null;
    const name = typeof row.name === "string" && row.name ? row.name : (sku ?? "An item");
    const key = typeof row.variantId === "string" ? row.variantId : String(index);
    return [{ key, name, sku, requested, available }];
  });
}

// ───────────── Order totals ─────────────

/** Internal margin figures: sales after discounts and included GST, minus the cost of the goods. */
export function marginSummary(
  order: Pick<OrderDetailDto, "itemsSubtotal" | "orderDiscountAmount" | "taxTotal" | "totalCost">,
): {
  cost: number;
  margin: number;
  /** Margin as a percentage of net sales (one decimal), null when there are no net sales. */
  percent: number | null;
} {
  const netSales = order.itemsSubtotal - order.orderDiscountAmount - order.taxTotal;
  const margin = netSales - order.totalCost;
  return {
    cost: order.totalCost,
    margin,
    percent: netSales > 0 ? Math.round((margin / netSales) * 1000) / 10 : null,
  };
}

/** Product discount per unit and total for an order line. */
export function lineDiscounts(item: Pick<OrderItemDto, "unitDiscount" | "quantity" | "orderDiscountShare">): {
  productDiscountTotal: number;
  orderDiscountShare: number;
} {
  return { productDiscountTotal: item.unitDiscount * item.quantity, orderDiscountShare: item.orderDiscountShare };
}

// ───────────── Address editing ─────────────

export type AddressFormValues = {
  name: string;
  phone: string;
  line1: string;
  line2: string;
  landmark: string;
  city: string;
  state: string;
  pincode: string;
  country: string;
};

type AddressLike = {
  name: string;
  phone: string;
  line1: string;
  line2?: string | null;
  landmark?: string | null;
  city: string;
  state: string;
  pincode: string;
  country?: string | null;
};

/** Order snapshot → editable form values (optional lines become ""). */
export function addressToFormValues(address: AddressLike | null | undefined): AddressFormValues {
  return {
    name: address?.name ?? "",
    phone: address?.phone ?? "",
    line1: address?.line1 ?? "",
    line2: address?.line2 ?? "",
    landmark: address?.landmark ?? "",
    city: address?.city ?? "",
    state: address?.state ?? "",
    pincode: address?.pincode ?? "",
    country: address?.country || "India",
  };
}

function addressPayload(values: AddressFormValues): RecipientAddressInput {
  const trimmed = (value: string) => value.trim();
  return {
    name: trimmed(values.name),
    phone: trimmed(values.phone),
    line1: trimmed(values.line1),
    ...(trimmed(values.line2) ? { line2: trimmed(values.line2) } : {}),
    ...(trimmed(values.landmark) ? { landmark: trimmed(values.landmark) } : {}),
    city: trimmed(values.city),
    state: trimmed(values.state),
    pincode: trimmed(values.pincode),
    country: trimmed(values.country) || "India",
  };
}

export interface OrderEditFormValues {
  shippingAddress: AddressFormValues;
  billingSameAsShipping: boolean;
  billingAddress: AddressFormValues;
  customerNotes: string;
  internalNotes: string;
}

/** True when two addresses are the same after trimming (the country defaults to India). */
export function sameAddress(a: AddressFormValues, b: AddressFormValues): boolean {
  const left = addressPayload(a);
  const right = addressPayload(b);
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]) as Set<keyof RecipientAddressInput>;
  return [...keys].every(
    (key) => (left[key] ?? "").toString().toLowerCase() === (right[key] ?? "").toString().toLowerCase(),
  );
}

/**
 * PATCH /orders/{id} body for the edit dialog: only the field groups the order status allows
 * (addresses + customer notes after confirmation, internal notes always). Empty notes clear the note.
 * A billing address identical to the shipping address is stored as "same as shipping" (null).
 */
export function buildOrderUpdatePayload(
  values: OrderEditFormValues,
  editability: { addresses: boolean; internalNotes: boolean },
): UpdateOrderInput {
  const payload: UpdateOrderInput = {};
  if (editability.addresses) {
    payload.shippingAddress = addressPayload(values.shippingAddress);
    payload.billingAddress =
      values.billingSameAsShipping || sameAddress(values.billingAddress, values.shippingAddress)
        ? null
        : addressPayload(values.billingAddress);
    payload.customerNotes = values.customerNotes.trim() || null;
  }
  if (editability.internalNotes) payload.internalNotes = values.internalNotes.trim() || null;
  return payload;
}

// ───────────── Payments ─────────────

/** Shipment states in which the courier will still collect the cash-on-delivery amount. */
const STILL_COLLECTING: ReadonlySet<ShipmentStatus> = new Set<ShipmentStatus>([
  "PENDING",
  "BOOKED",
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERY_FAILED",
]);

/**
 * A payment recorded on a COD order after its shipment was booked (an advance, say) does not lower what
 * the courier collects: that amount was fixed at booking. Returns what the courier will still collect,
 * what is due after this payment, and how much too much the customer would pay (0: nothing to warn
 * about). The owner chose a warning, not a refusal (30 Nov 2026).
 */
export function codOverCollection(
  order: Pick<OrderDetailDto, "paymentMode" | "activeShipment">,
  balanceDue: number,
  received: number,
): { courierCollects: number; dueAfter: number; overCollection: number } {
  const shipment = order.activeShipment;
  const courierCollects =
    order.paymentMode === "COD" && shipment && STILL_COLLECTING.has(shipment.status) ? shipment.codAmount : 0;
  const paid = Number.isFinite(received) && received > 0 ? received : 0;
  const dueAfter = Math.max(balanceDue - paid, 0);
  const overCollection = courierCollects > 0 && paid > 0 && dueAfter < courierCollects ? courierCollects - dueAfter : 0;
  return { courierCollects, dueAfter, overCollection };
}

/** Why "Record payment" is unavailable (null when it can be used). */
export function recordPaymentBlockedReason(
  orderStatus: OrderStatusValue,
  balanceDue: number,
  hasOpenPaymentLink = false,
): string | null {
  if (orderStatus === "CANCELLED") return "Payments cannot be recorded for a cancelled order.";
  if (orderStatus === "RETURNED") return "Payments cannot be recorded for a returned order.";
  if (orderStatus === "AWAITING_PAYMENT") return AWAITING_ONLINE_PAYMENT;
  if (balanceDue <= 0) return "Nothing is due — this order is fully paid.";
  if (hasOpenPaymentLink) {
    return "A payment link is waiting to be paid. If the customer paid another way, cancel the link first, so they cannot pay twice.";
  }
  return null;
}

// ───────────── Shipping ─────────────

const FORWARD_PATH: readonly ManualEventStatus[] = [
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
];
const RTO_PATH: readonly ManualEventStatus[] = ["RTO_INITIATED", "RTO_IN_TRANSIT", "RTO_DELIVERED"];

/**
 * Tracking statuses that make sense as the next manual update (docs/lifecycles.md §4): later steps of
 * the delivery path (skipping steps is allowed — e.g. a hand-delivered parcel goes straight to
 * Delivered), a failed attempt while out for delivery, re-attempts after a failure and the
 * return-to-origin path once the parcel is in transit or a delivery failed. Terminal statuses have none.
 */
export function nextShipmentStatuses(current: ShipmentStatusValue): ManualEventStatus[] {
  switch (current) {
    case "PENDING":
    case "BOOKED":
      return [...FORWARD_PATH];
    case "READY_FOR_PICKUP":
      return FORWARD_PATH.slice(1);
    case "PICKED_UP":
      return FORWARD_PATH.slice(2);
    case "IN_TRANSIT":
      return ["OUT_FOR_DELIVERY", "DELIVERED", ...RTO_PATH];
    case "OUT_FOR_DELIVERY":
      return ["DELIVERED", "DELIVERY_FAILED"];
    case "DELIVERY_FAILED":
      return ["OUT_FOR_DELIVERY", "DELIVERED", ...RTO_PATH];
    case "RTO_INITIATED":
      return ["RTO_IN_TRANSIT", "RTO_DELIVERED"];
    case "RTO_IN_TRANSIT":
      return ["RTO_DELIVERED"];
    case "DELIVERED":
    case "RTO_DELIVERED":
    case "CANCELLED":
      return [];
  }
}

export interface TrackingEffectsInput {
  orderStatus: OrderStatusValue;
  shipment: { status: ShipmentStatusValue; paymentMode: PaymentMode; codAmount: number };
  target: ManualEventStatus;
  units: number;
}

/** Plain-language consequences of recording a tracking update. */
export function trackingUpdateEffects({ orderStatus, shipment, target, units }: TrackingEffectsInput): string[] {
  const effects: string[] = [];
  const firstHandover = isPostHandoverStatus(target) && !isPostHandoverStatus(shipment.status);
  if (firstHandover && holdsReservation(orderStatus)) {
    effects.push(
      `“${SHIPMENT_STATUS_LABELS[target]}” means the parcel has left the shop: ${plural(units, "unit")} will be deducted from stock and the order becomes Shipped.`,
    );
  }
  switch (target) {
    case "DELIVERED":
      effects.push("The order will be marked as Delivered.");
      if (shipment.paymentMode === "COD" && shipment.codAmount > 0) {
        effects.push(
          "A cash-on-delivery payment is recorded automatically and added to COD settlements — the courier still has to send you the money.",
        );
      }
      break;
    case "DELIVERY_FAILED":
      effects.push("This records a failed delivery attempt. Add another update when the courier tries again.");
      break;
    case "RTO_INITIATED":
    case "RTO_IN_TRANSIT":
      effects.push("The parcel is coming back to you. Stock does not change until you receive and inspect it.");
      break;
    case "RTO_DELIVERED":
      effects.push(
        "A return-to-origin entry is opened in Returns for every item. Stock is restored only after you receive and inspect the parcel there.",
      );
      break;
    default:
      break;
  }
  return effects;
}

export interface TrackingFormValues {
  status: ManualEventStatus;
  occurredAt?: string;
  location: string;
  description: string;
  codCollectedAmount?: number;
}

/** POST /shipping/shipments/{id}/events body; the COD amount is sent only for a COD delivery. */
export function buildTrackingEventPayload(
  values: TrackingFormValues,
  shipment: { paymentMode: PaymentMode; codAmount: number },
): ManualShipmentEventInput {
  const isCodDelivery = values.status === "DELIVERED" && shipment.paymentMode === "COD" && shipment.codAmount > 0;
  return {
    status: values.status,
    ...(values.occurredAt ? { occurredAt: values.occurredAt } : {}),
    ...(values.location.trim() ? { location: values.location.trim() } : {}),
    ...(values.description.trim() ? { description: values.description.trim() } : {}),
    ...(isCodDelivery && typeof values.codCollectedAmount === "number"
      ? { codCollectedAmount: values.codCollectedAmount }
      : {}),
  };
}

/**
 * Starting package values for a new shipment: the shop's usual parcel (Settings → Parcels) for this many
 * sarees (each adds its weight and a little height). Without the setting: 500 g and a 35 × 25 × 5 cm box.
 */
export function defaultPackage(
  units: number,
  parcel: ParcelDefaults = DEFAULT_PARCEL,
): {
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
} {
  return parcelFor(units, parcel);
}

/**
 * A courier tracking link that is safe to open: absolute http(s) URLs only (never `javascript:`,
 * `data:` or relative values, whatever a courier API or an old record contains). Null otherwise.
 */
export function safeExternalUrl(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  if (!trimmed || !/^https?:\/\//i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * True when POST /shipping/shipments failed because the courier rejected the booking (502
 * PROVIDER_ERROR). The server had already recorded (and then released) the shipment under the request's
 * Idempotency-Key, so a retry with the same key would only replay that stale result: use a new key.
 */
export function courierRejectedBooking(error: unknown): boolean {
  return isApiError(error, "PROVIDER_ERROR");
}

/** Providers the admin can book with: manual always; courier APIs only when configured. */
export function selectableProviders<T extends { code: ShippingProvider; configured: boolean }>(
  providers: readonly T[],
): T[] {
  return providers.filter((provider) => provider.code === "MANUAL" || provider.configured);
}

/**
 * The courier a new shipment starts with, from the providers the admin can book with: Delhivery once it is
 * set up (the shop's courier, chosen on 2 Dec 2026), otherwise Manual. Manual stays one click away.
 */
export function preferredShippingProvider(providers: readonly { code: ShippingProvider }[]): ShippingProvider {
  return providers.some((provider) => provider.code === "DELHIVERY") ? "DELHIVERY" : "MANUAL";
}

/** Why a shipment cannot be created now (null when it can). */
export function createShipmentBlockedReason(
  orderStatus: OrderStatusValue,
  hasActiveShipment: boolean,
  phoneCheckPending = false,
): string | null {
  if (hasActiveShipment) return "This order already has an active shipment. Cancel it first to create a new one.";
  if (phoneCheckPending) return "Call the customer first, then press “Phone checked” at the top of the page.";
  switch (orderStatus) {
    case "PENDING":
      return "Confirm the order before creating a shipment.";
    case "AWAITING_PAYMENT":
      return "The order is waiting for the customer's online payment.";
    case "CONFIRMED":
    case "PACKED":
      return null;
    case "CANCELLED":
      return "This order was cancelled, so it cannot be shipped.";
    default:
      return "A shipment can only be created for confirmed or packed orders.";
  }
}

export interface CreateShipmentFormValues {
  provider: ShippingProvider;
  courierName: string;
  awbNumber: string;
  trackingUrl: string;
  weightGrams: number;
  lengthCm: number;
  widthCm: number;
  heightCm: number;
  actualCourierCost?: number | null;
  estimatedDeliveryDate?: string | null;
  deliveryNotes: string;
}

/** POST /shipping/shipments body. Courier name, AWB and tracking URL apply to manual shipments only. */
export function buildCreateShipmentPayload(orderId: string, values: CreateShipmentFormValues): CreateShipmentInput {
  const manual = values.provider === "MANUAL";
  const text = (value: string) => value.trim() || undefined;
  return {
    orderId,
    provider: values.provider,
    ...(manual && text(values.courierName) ? { courierName: text(values.courierName) } : {}),
    ...(manual && text(values.awbNumber) ? { awbNumber: text(values.awbNumber) } : {}),
    ...(manual && text(values.trackingUrl) ? { trackingUrl: text(values.trackingUrl) } : {}),
    weightGrams: values.weightGrams,
    lengthCm: values.lengthCm,
    widthCm: values.widthCm,
    heightCm: values.heightCm,
    ...(typeof values.actualCourierCost === "number" ? { actualCourierCost: values.actualCourierCost } : {}),
    ...(values.estimatedDeliveryDate ? { estimatedDeliveryDate: values.estimatedDeliveryDate } : {}),
    ...(text(values.deliveryNotes) ? { deliveryNotes: text(values.deliveryNotes) } : {}),
  };
}

export interface ShipmentEditSource {
  provider: ShippingProvider;
  courierName: string;
  awbNumber: string | null;
  trackingUrl: string | null;
  actualCourierCost: number | null;
  rtoCharges: number | null;
  estimatedDeliveryDate: string | null;
  deliveryNotes: string | null;
}

export interface UpdateShipmentFormValues {
  courierName: string;
  awbNumber: string;
  trackingUrl: string;
  actualCourierCost?: number | null;
  rtoCharges?: number | null;
  estimatedDeliveryDate?: string | null;
  deliveryNotes: string;
}

export function shipmentToFormValues(shipment: ShipmentEditSource): UpdateShipmentFormValues {
  return {
    courierName: shipment.courierName,
    awbNumber: shipment.awbNumber ?? "",
    trackingUrl: shipment.trackingUrl ?? "",
    actualCourierCost: shipment.actualCourierCost,
    rtoCharges: shipment.rtoCharges,
    estimatedDeliveryDate: shipment.estimatedDeliveryDate,
    deliveryNotes: shipment.deliveryNotes ?? "",
  };
}

/**
 * PATCH /shipping/shipments/{id} body with only the changed fields (cleared values become null).
 * Courier name and AWB are editable for manual shipments only; the courier name cannot be emptied.
 */
export function buildShipmentUpdatePayload(
  shipment: ShipmentEditSource,
  values: UpdateShipmentFormValues,
): UpdateShipmentInput {
  const manual = shipment.provider === "MANUAL";
  const text = (value: string) => value.trim() || null;
  const money = (value: number | null | undefined) => (typeof value === "number" ? value : null);
  const payload: UpdateShipmentInput = {};
  if (manual) {
    const courierName = values.courierName.trim();
    if (courierName && courierName !== shipment.courierName) payload.courierName = courierName;
    const awb = text(values.awbNumber);
    if (awb !== (shipment.awbNumber ?? null)) payload.awbNumber = awb;
  }
  const trackingUrl = text(values.trackingUrl);
  // API couriers fill in their own tracking link; only send it when the admin actually typed one.
  if (trackingUrl !== (shipment.trackingUrl ?? null) && (manual || trackingUrl !== null))
    payload.trackingUrl = trackingUrl;
  const cost = money(values.actualCourierCost);
  if (cost !== shipment.actualCourierCost) payload.actualCourierCost = cost;
  const rto = money(values.rtoCharges);
  if (rto !== shipment.rtoCharges) payload.rtoCharges = rto;
  const edd = values.estimatedDeliveryDate || null;
  if (edd !== shipment.estimatedDeliveryDate) payload.estimatedDeliveryDate = edd;
  const notes = text(values.deliveryNotes);
  if (notes !== (shipment.deliveryNotes ?? null)) payload.deliveryNotes = notes;
  return payload;
}

// ───────────── Returns ─────────────

export interface ReturnLineFormValues {
  orderItemId: string;
  /** Units to return (0 = not part of this return). */
  quantity?: number;
  /** Units found damaged when inspected now. */
  damaged?: number;
}

export interface CreateReturnFormValues {
  reason: string;
  notes: string;
  receiveNow: boolean;
  lines: ReturnLineFormValues[];
}

/** Items that can still be returned, with the starting quantity for the form (all units for an RTO). */
export function returnFormLines(
  items: readonly Pick<OrderItemDto, "id" | "returnableQuantity">[],
  type: "CUSTOMER_RETURN" | "RTO",
): ReturnLineFormValues[] {
  return items
    .filter((item) => item.returnableQuantity > 0)
    .map((item) => ({ orderItemId: item.id, quantity: type === "RTO" ? item.returnableQuantity : 0, damaged: 0 }));
}

export interface ReturnLineIssue {
  index: number;
  field: "quantity" | "damaged";
  message: string;
}

/**
 * Client-side checks for the return form: quantities within what each item can still return, at least
 * one unit, and (when inspected now) damaged units within the returned quantity.
 */
export function validateReturnLines(
  lines: readonly ReturnLineFormValues[],
  returnable: ReadonlyMap<string, number>,
  receiveNow: boolean,
): { issues: ReturnLineIssue[]; nothingSelected: boolean } {
  const issues: ReturnLineIssue[] = [];
  let selected = 0;
  lines.forEach((line, index) => {
    const max = returnable.get(line.orderItemId) ?? 0;
    const quantity = line.quantity;
    if (typeof quantity !== "number" || !Number.isInteger(quantity) || quantity < 0) {
      issues.push({ index, field: "quantity", message: "Enter a whole number (0 if not returned)." });
      return;
    }
    if (quantity > max) {
      issues.push({ index, field: "quantity", message: `Only ${plural(max, "unit")} can be returned.` });
      return;
    }
    if (quantity === 0) return;
    selected += 1;
    if (!receiveNow) return;
    const damaged = line.damaged;
    if (typeof damaged !== "number" || !Number.isInteger(damaged) || damaged < 0) {
      issues.push({ index, field: "damaged", message: "Enter the number of damaged units (0 if none)." });
    } else if (damaged > quantity) {
      issues.push({ index, field: "damaged", message: `At most ${plural(quantity, "unit")} can be damaged.` });
    }
  });
  return { issues, nothingSelected: selected === 0 };
}

/** POST /orders/{id}/returns body: only items with a quantity; inspection split when received now. */
export function buildCreateReturnPayload(
  type: "CUSTOMER_RETURN" | "RTO",
  values: CreateReturnFormValues,
): CreateReturnInput {
  const selected = values.lines.filter((line) => (line.quantity ?? 0) > 0);
  const notes = values.notes.trim();
  return {
    type,
    reason: values.reason.trim(),
    items: selected.map((line) => ({ orderItemId: line.orderItemId, quantity: line.quantity ?? 0 })),
    ...(notes ? { notes } : {}),
    ...(values.receiveNow
      ? {
          receive: {
            items: selected.map((line) => inspectionLine(line.orderItemId, line.quantity ?? 0, line.damaged ?? 0)),
          },
        }
      : {}),
  };
}

/** Every returned unit is either back in stock (restocked) or recorded as damaged. */
export function inspectionLine(
  orderItemId: string,
  quantity: number,
  damaged: number,
): { orderItemId: string; restockedQuantity: number; damagedQuantity: number } {
  const damagedQuantity = Math.min(Math.max(0, damaged), quantity);
  return { orderItemId, restockedQuantity: quantity - damagedQuantity, damagedQuantity };
}

export interface ReceiveFormValues {
  notes: string;
  lines: { orderItemId: string; quantity: number; damaged?: number }[];
}

/** POST /orders/{id}/returns/{returnId}/receive body. */
export function buildReceivePayload(values: ReceiveFormValues): ReceiveReturnInput {
  const notes = values.notes.trim();
  return {
    items: values.lines.map((line) => inspectionLine(line.orderItemId, line.quantity, line.damaged ?? 0)),
    ...(notes ? { notes } : {}),
  };
}

/** Totals of an inspection, for messages ("3 back in stock, 1 damaged"). */
export function inspectionSummary(items: readonly { restockedQuantity: number; damagedQuantity: number }[]): string {
  const restocked = items.reduce((sum, item) => sum + item.restockedQuantity, 0);
  const damaged = items.reduce((sum, item) => sum + item.damagedQuantity, 0);
  const parts = [`${plural(restocked, "unit")} back in stock`];
  if (damaged > 0) parts.push(`${plural(damaged, "unit")} recorded as damaged`);
  return parts.join(", ");
}

// ───────────── Queries ─────────────

/**
 * Removes keys already covered by a shorter key prefix (["orders"] covers ["orders", "detail", id]),
 * so one invalidation does not refetch the same query twice.
 */
export function collapseQueryKeys(keys: readonly (readonly unknown[])[]): (readonly unknown[])[] {
  const isPrefix = (prefix: readonly unknown[], key: readonly unknown[]) =>
    prefix.length <= key.length && prefix.every((part, index) => Object.is(part, key[index]));
  const unique: (readonly unknown[])[] = [];
  for (const key of keys) {
    if (unique.some((existing) => isPrefix(existing, key))) continue;
    for (let index = unique.length - 1; index >= 0; index -= 1) {
      if (isPrefix(key, unique[index]!)) unique.splice(index, 1);
    }
    unique.push(key);
  }
  return unique;
}

/** Copies Zod issues from a nested parse onto a form-level refinement context. */
export function addParseIssues(
  ctx: z.RefinementCtx,
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
  prefix: readonly (string | number)[] = [],
): void {
  for (const issue of issues) {
    ctx.addIssue({
      code: "custom",
      path: [...prefix, ...issue.path.filter((part): part is string | number => typeof part !== "symbol")],
      message: issue.message,
    });
  }
}
