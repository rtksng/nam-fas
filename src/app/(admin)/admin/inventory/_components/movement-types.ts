/**
 * Plain labels, explanations and badge tones for every inventory movement type (pure, client-safe).
 * `Record<InventoryMovementType, …>` makes TypeScript flag any new movement type without a label.
 */
import { InventoryMovementType } from "@/generated/prisma/enums";

export type MovementTone = "positive" | "negative" | "reserve" | "release" | "damage" | "count" | "neutral";

export interface MovementTypeInfo {
  label: string;
  description: string;
  tone: MovementTone;
}

export const MOVEMENT_TYPE_INFO: Record<InventoryMovementType, MovementTypeInfo> = {
  OPENING_STOCK: {
    label: "Opening stock",
    description: "Stock entered when the product or variant was created.",
    tone: "positive",
  },
  REPLENISHMENT: {
    label: "Stock added",
    description: "New stock received and added to on hand.",
    tone: "positive",
  },
  ORDER_RESERVATION: {
    label: "Reserved for order",
    description: "Units set aside when an order was confirmed.",
    tone: "reserve",
  },
  RESERVATION_RELEASE: {
    label: "Reservation released",
    description: "A confirmed order was cancelled before shipping; its units are available again.",
    tone: "release",
  },
  ORDER_SHIPMENT: {
    label: "Handed over",
    description: "Units left the shop: the parcel was handed to the courier or the customer.",
    tone: "negative",
  },
  CUSTOMER_RETURN: {
    label: "Customer return",
    description:
      "Units a customer sent back, added after inspection (good units to on hand, damaged units to damaged).",
    tone: "positive",
  },
  RETURN_TO_ORIGIN: {
    label: "Courier return (RTO)",
    description: "An undelivered parcel came back from the courier and was inspected.",
    tone: "positive",
  },
  DAMAGED: {
    label: "Marked damaged",
    description: "Sellable units moved to damaged; they will not be sold.",
    tone: "damage",
  },
  MANUAL_ADJUSTMENT: {
    label: "Manual change",
    description: "A correction of the on-hand count, or damaged units written off.",
    tone: "neutral",
  },
  RECONCILIATION: {
    label: "Physical count",
    description: "On hand was set to the number of units counted on the shelf.",
    tone: "count",
  },
};

/** Every movement type in declaration order. */
export const MOVEMENT_TYPES = Object.values(InventoryMovementType) as InventoryMovementType[];

/** Filter options (value + plain label). */
export const MOVEMENT_TYPE_OPTIONS = MOVEMENT_TYPES.map((type) => ({
  value: type,
  label: MOVEMENT_TYPE_INFO[type].label,
}));

/** Narrows a URL value to a movement type. */
export function isMovementType(value: string | undefined | null): value is InventoryMovementType {
  return typeof value === "string" && (MOVEMENT_TYPES as string[]).includes(value);
}

/** "Stock added"; unknown values fall back to a humanised label. */
export function movementTypeLabel(type: string): string {
  if (isMovementType(type)) return MOVEMENT_TYPE_INFO[type].label;
  const words = type.replace(/_/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}
