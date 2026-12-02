/**
 * How the website names an order's state for its customer (pure, client-safe): plain words, never the
 * admin's internal terms.
 */
import type { OrderStatus, PaymentStatus, ReturnStatus, ShipmentStatus } from "@/generated/prisma/enums";
import type { CustomerOrderStepDto } from "@/modules/checkout/checkout.types";

export const ORDER_STATUS_TEXT: Record<OrderStatus, string> = {
  PENDING: "Placed",
  AWAITING_PAYMENT: "Waiting for payment",
  CONFIRMED: "Confirmed",
  PACKED: "Packed",
  SHIPPED: "On its way",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  RETURNED: "Returned",
};

/** Badge colours by state (Tailwind classes). */
export const ORDER_STATUS_TONE: Record<OrderStatus, string> = {
  PENDING: "bg-muted text-foreground",
  AWAITING_PAYMENT: "bg-amber-100 text-amber-900",
  CONFIRMED: "bg-sky-50 text-sky-800",
  PACKED: "bg-sky-50 text-sky-800",
  SHIPPED: "bg-violet-50 text-violet-800",
  DELIVERED: "bg-emerald-50 text-emerald-800",
  CANCELLED: "bg-stone-100 text-stone-700",
  RETURNED: "bg-stone-100 text-stone-700",
};

export const PAYMENT_STATUS_TEXT: Record<PaymentStatus, string> = {
  UNPAID: "Not paid yet",
  PARTIALLY_PAID: "Partly paid",
  PAID: "Paid",
  FAILED: "Payment failed",
  PARTIALLY_REFUNDED: "Partly refunded",
  REFUNDED: "Refunded",
};

export const SHIPMENT_STATUS_TEXT: Record<ShipmentStatus, string> = {
  PENDING: "Being prepared",
  BOOKED: "Booked with the courier",
  READY_FOR_PICKUP: "Ready for the courier",
  PICKED_UP: "Picked up by the courier",
  IN_TRANSIT: "In transit",
  OUT_FOR_DELIVERY: "Out for delivery",
  DELIVERED: "Delivered",
  DELIVERY_FAILED: "Delivery attempt failed",
  RTO_INITIATED: "Returning to us",
  RTO_IN_TRANSIT: "Returning to us",
  RTO_DELIVERED: "Returned to us",
  CANCELLED: "Cancelled",
};

export const RETURN_STATUS_TEXT: Record<ReturnStatus, string> = {
  REQUESTED: "Return on its way back",
  RECEIVED: "Return received",
  CANCELLED: "Return cancelled",
};

export const STEP_TEXT: Record<CustomerOrderStepDto["step"], string> = {
  PLACED: "Order placed",
  CONFIRMED: "Confirmed",
  PACKED: "Packed",
  SHIPPED: "Shipped",
  DELIVERED: "Delivered",
  CANCELLED: "Cancelled",
  RETURNED: "Returned",
};
