/**
 * Shipment status ordering and event application rules (pure, client-safe). See docs/lifecycles.md §4.
 */

export const SHIPMENT_STATUSES = [
  "PENDING",
  "BOOKED",
  "READY_FOR_PICKUP",
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "DELIVERY_FAILED",
  "RTO_INITIATED",
  "RTO_IN_TRANSIT",
  "RTO_DELIVERED",
  "CANCELLED",
] as const;
export type ShipmentStatusValue = (typeof SHIPMENT_STATUSES)[number];

/**
 * Lifecycle rank used to resolve out-of-order events: a status never moves to a lower rank, except
 * that OUT_FOR_DELIVERY ↔ DELIVERY_FAILED alternate on re-attempts (same rank band, decided by time).
 */
export const SHIPMENT_STATUS_RANK: Record<ShipmentStatusValue, number> = {
  PENDING: 0,
  BOOKED: 10,
  READY_FOR_PICKUP: 20,
  PICKED_UP: 30,
  IN_TRANSIT: 40,
  OUT_FOR_DELIVERY: 50,
  DELIVERY_FAILED: 50,
  DELIVERED: 100,
  RTO_INITIATED: 60,
  RTO_IN_TRANSIT: 70,
  RTO_DELIVERED: 100,
  CANCELLED: 100,
};

export const TERMINAL_SHIPMENT_STATUSES: readonly ShipmentStatusValue[] = ["DELIVERED", "RTO_DELIVERED", "CANCELLED"];

/** Statuses meaning the parcel has been handed over to the courier (stock leaves the shop). */
export const POST_HANDOVER_STATUSES: readonly ShipmentStatusValue[] = [
  "PICKED_UP",
  "IN_TRANSIT",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "DELIVERY_FAILED",
  "RTO_INITIATED",
  "RTO_IN_TRANSIT",
  "RTO_DELIVERED",
];

/** Shipments can be cancelled only before pickup. */
export const CANCELLABLE_SHIPMENT_STATUSES: readonly ShipmentStatusValue[] = ["PENDING", "BOOKED", "READY_FOR_PICKUP"];

export function isTerminalShipmentStatus(status: ShipmentStatusValue): boolean {
  return TERMINAL_SHIPMENT_STATUSES.includes(status);
}

export function isPostHandoverStatus(status: ShipmentStatusValue): boolean {
  return POST_HANDOVER_STATUSES.includes(status);
}

const RTO_STATUSES: readonly ShipmentStatusValue[] = ["RTO_INITIATED", "RTO_IN_TRANSIT", "RTO_DELIVERED"];

/**
 * Decides whether an incoming event should change the shipment's current status.
 * - Terminal statuses never change (the event is still stored as history).
 * - Once in an RTO status, forward-delivery statuses are ignored.
 * - Otherwise the event applies if it ranks higher, or ranks equal and is not older than the last
 *   applied event (handles OUT_FOR_DELIVERY ↔ DELIVERY_FAILED re-attempts).
 * - CANCELLED events from providers apply only before pickup.
 */
export function shouldApplyShipmentEvent(params: {
  current: ShipmentStatusValue;
  incoming: ShipmentStatusValue;
  lastEventAt: Date | null;
  occurredAt: Date;
}): boolean {
  const { current, incoming, lastEventAt, occurredAt } = params;
  if (incoming === current) return false;
  if (isTerminalShipmentStatus(current)) return false;
  if (incoming === "CANCELLED") return CANCELLABLE_SHIPMENT_STATUSES.includes(current);
  if (RTO_STATUSES.includes(current) && !RTO_STATUSES.includes(incoming)) return false;
  const currentRank = SHIPMENT_STATUS_RANK[current];
  const incomingRank = SHIPMENT_STATUS_RANK[incoming];
  if (incomingRank > currentRank) return true;
  if (incomingRank === currentRank) return !lastEventAt || occurredAt.getTime() >= lastEventAt.getTime();
  return false;
}

export const SHIPMENT_STATUS_LABELS: Record<ShipmentStatusValue, string> = {
  PENDING: "Pending",
  BOOKED: "Booked",
  READY_FOR_PICKUP: "Ready for pickup",
  PICKED_UP: "Picked up",
  IN_TRANSIT: "In transit",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  DELIVERY_FAILED: "Delivery failed",
  RTO_INITIATED: "RTO initiated",
  RTO_IN_TRANSIT: "RTO in transit",
  RTO_DELIVERED: "RTO delivered",
  CANCELLED: "Cancelled",
};
