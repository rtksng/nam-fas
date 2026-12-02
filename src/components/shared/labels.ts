/**
 * Human labels for enum values shown in the admin UI (client-safe). Order and shipment status labels
 * come from the module rules so the UI and server messages use the same words.
 */
import type {
  CategoryStatus,
  CodSettlementStatus,
  DiscountType,
  InvoiceStatus,
  OrderSource,
  PaymentMethod,
  PaymentMode,
  PaymentRecordStatus,
  PaymentStatus,
  ProductStatus,
  ReturnStatus,
  ReturnType,
  ShippingProvider,
  VariantStatus,
} from "@/generated/prisma/enums";
import { ORDER_STATUS_LABELS } from "@/modules/orders/order-workflow.rules";
import { SHIPMENT_STATUS_LABELS } from "@/modules/shipping/shipping.rules";

export { ORDER_STATUS_LABELS, SHIPMENT_STATUS_LABELS };

/** Stock level of a product/variant (see products.rules.ts / inventory.rules.ts `stockLevel`). */
export type StockLevel = "in_stock" | "low_stock" | "out_of_stock";

export const PAYMENT_STATUS_LABELS: Record<PaymentStatus, string> = {
  UNPAID: "Unpaid",
  PARTIALLY_PAID: "Partially paid",
  PAID: "Paid",
  FAILED: "Failed",
  PARTIALLY_REFUNDED: "Partially refunded",
  REFUNDED: "Refunded",
};

export const PRODUCT_STATUS_LABELS: Record<ProductStatus, string> = {
  DRAFT: "Draft",
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  ARCHIVED: "Archived",
};

export const CATEGORY_STATUS_LABELS: Record<CategoryStatus, string> = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  ARCHIVED: "Archived",
};

export const VARIANT_STATUS_LABELS: Record<VariantStatus, string> = {
  ACTIVE: "Active",
  INACTIVE: "Inactive",
  ARCHIVED: "Archived",
};

export const RETURN_STATUS_LABELS: Record<ReturnStatus, string> = {
  REQUESTED: "Requested",
  RECEIVED: "Received",
  CANCELLED: "Cancelled",
};

export const RETURN_TYPE_LABELS: Record<ReturnType, string> = {
  CUSTOMER_RETURN: "Customer return",
  RTO: "Return to origin (RTO)",
};

export const INVOICE_STATUS_LABELS: Record<InvoiceStatus, string> = {
  ISSUED: "Issued",
  CANCELLED: "Cancelled",
};

export const COD_SETTLEMENT_STATUS_LABELS: Record<CodSettlementStatus, string> = {
  PENDING: "Pending",
  PARTIALLY_SETTLED: "Partially settled",
  SETTLED: "Settled",
};

export const PAYMENT_RECORD_STATUS_LABELS: Record<PaymentRecordStatus, string> = {
  SUCCEEDED: "Successful",
  FAILED: "Failed",
  VOIDED: "Voided",
};

export const STOCK_LEVEL_LABELS: Record<StockLevel, string> = {
  in_stock: "In stock",
  low_stock: "Low stock",
  out_of_stock: "Out of stock",
};

export const ORDER_SOURCE_LABELS: Record<OrderSource, string> = {
  WHATSAPP: "WhatsApp",
  INSTAGRAM: "Instagram",
  FACEBOOK: "Facebook",
  TELEPHONE: "Phone call",
  OFFLINE: "In store",
  WEBSITE: "Website",
  OTHER: "Other",
};

export const PAYMENT_MODE_LABELS: Record<PaymentMode, string> = {
  PREPAID: "Prepaid",
  COD: "Cash on delivery",
};

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  COD: "Cash on delivery",
  UPI: "UPI",
  BANK_TRANSFER: "Bank transfer",
  CASH: "Cash",
  OTHER: "Other",
  RAZORPAY: "Razorpay (online)",
};

export const SHIPPING_PROVIDER_LABELS: Record<ShippingProvider, string> = {
  MANUAL: "Manual (any courier)",
  DELHIVERY: "Delhivery",
};

export const DISCOUNT_TYPE_LABELS: Record<DiscountType, string> = {
  NONE: "No discount",
  PERCENTAGE: "Percentage",
  FIXED: "Fixed amount",
};

/** "PARTIALLY_PAID" → "Partially paid" (fallback for values without a label). */
export function humanizeEnum(value: string): string {
  const words = value.replace(/[_-]+/g, " ").trim().toLowerCase();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : value;
}

/** Label for an enum value, falling back to a humanised value. */
export function labelFor<T extends string>(labels: Partial<Record<T, string>>, value: T | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return labels[value] ?? humanizeEnum(value);
}

/** Select options from a label map, in declaration order (or in the order of `values`). */
export function labelOptions<T extends string>(
  labels: Record<T, string>,
  values: readonly T[] = Object.keys(labels) as T[],
): { value: T; label: string }[] {
  return values.map((value) => ({ value, label: labels[value] }));
}
