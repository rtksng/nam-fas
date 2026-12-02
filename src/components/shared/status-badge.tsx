import { Badge } from "@/components/ui/badge";
import type {
  CategoryStatus,
  CodSettlementStatus,
  EmailStatus,
  InvoiceStatus,
  OrderStatus,
  PaymentRecordStatus,
  PaymentStatus,
  ProductStatus,
  ReturnStatus,
  ShipmentStatus,
  VariantStatus,
} from "@/generated/prisma/enums";
import { cn } from "@/lib/utils";
import { EMAIL_STATUS_LABELS } from "@/modules/notifications/notifications.types";
import {
  GATEWAY_REFUND_STATUS_LABELS,
  PAYMENT_LINK_STATUS_LABELS,
  type GatewayRefundStatusValue,
  type PaymentLinkStatusValue,
} from "@/modules/razorpay/razorpay.rules";
import { RECONCILIATION_STATUS_LABELS, type ReconciliationStatusValue } from "@/modules/razorpay/reconciliation.rules";

import {
  CATEGORY_STATUS_LABELS,
  COD_SETTLEMENT_STATUS_LABELS,
  humanizeEnum,
  INVOICE_STATUS_LABELS,
  ORDER_STATUS_LABELS,
  PAYMENT_RECORD_STATUS_LABELS,
  PAYMENT_STATUS_LABELS,
  PRODUCT_STATUS_LABELS,
  RETURN_STATUS_LABELS,
  SHIPMENT_STATUS_LABELS,
  STOCK_LEVEL_LABELS,
  VARIANT_STATUS_LABELS,
  type StockLevel,
} from "./labels";

export type StatusTone = "neutral" | "muted" | "info" | "progress" | "transit" | "warning" | "success" | "danger";

/** Status value type for each badge kind. */
export interface StatusValueMap {
  order: OrderStatus;
  payment: PaymentStatus;
  shipment: ShipmentStatus;
  product: ProductStatus;
  category: CategoryStatus;
  variant: VariantStatus;
  return: ReturnStatus;
  invoice: InvoiceStatus;
  codSettlement: CodSettlementStatus;
  paymentRecord: PaymentRecordStatus;
  stock: StockLevel;
  email: EmailStatus;
  paymentLink: PaymentLinkStatusValue;
  gatewayRefund: GatewayRefundStatusValue;
  reconciliation: ReconciliationStatusValue;
}

export type StatusKind = keyof StatusValueMap;

type StatusConfig = {
  [K in StatusKind]: { labels: Record<StatusValueMap[K], string>; tones: Record<StatusValueMap[K], StatusTone> };
};

const STATUS_CONFIG: StatusConfig = {
  order: {
    labels: ORDER_STATUS_LABELS,
    tones: {
      PENDING: "warning",
      AWAITING_PAYMENT: "muted",
      CONFIRMED: "info",
      PACKED: "progress",
      SHIPPED: "transit",
      DELIVERED: "success",
      CANCELLED: "muted",
      RETURNED: "neutral",
    },
  },
  payment: {
    labels: PAYMENT_STATUS_LABELS,
    tones: {
      UNPAID: "warning",
      PARTIALLY_PAID: "info",
      PAID: "success",
      FAILED: "danger",
      PARTIALLY_REFUNDED: "neutral",
      REFUNDED: "muted",
    },
  },
  shipment: {
    labels: SHIPMENT_STATUS_LABELS,
    tones: {
      PENDING: "warning",
      BOOKED: "info",
      READY_FOR_PICKUP: "info",
      PICKED_UP: "progress",
      IN_TRANSIT: "transit",
      OUT_FOR_DELIVERY: "transit",
      DELIVERED: "success",
      DELIVERY_FAILED: "danger",
      RTO_INITIATED: "warning",
      RTO_IN_TRANSIT: "warning",
      RTO_DELIVERED: "neutral",
      CANCELLED: "muted",
    },
  },
  product: {
    labels: PRODUCT_STATUS_LABELS,
    tones: { DRAFT: "neutral", ACTIVE: "success", INACTIVE: "warning", ARCHIVED: "muted" },
  },
  category: {
    labels: CATEGORY_STATUS_LABELS,
    tones: { ACTIVE: "success", INACTIVE: "warning", ARCHIVED: "muted" },
  },
  variant: {
    labels: VARIANT_STATUS_LABELS,
    tones: { ACTIVE: "success", INACTIVE: "warning", ARCHIVED: "muted" },
  },
  return: {
    labels: RETURN_STATUS_LABELS,
    tones: { REQUESTED: "warning", RECEIVED: "success", CANCELLED: "muted" },
  },
  invoice: {
    labels: INVOICE_STATUS_LABELS,
    tones: { ISSUED: "success", CANCELLED: "muted" },
  },
  codSettlement: {
    labels: COD_SETTLEMENT_STATUS_LABELS,
    tones: { PENDING: "warning", PARTIALLY_SETTLED: "info", SETTLED: "success" },
  },
  paymentRecord: {
    labels: PAYMENT_RECORD_STATUS_LABELS,
    tones: { SUCCEEDED: "success", FAILED: "danger", VOIDED: "muted" },
  },
  stock: {
    labels: STOCK_LEVEL_LABELS,
    tones: { in_stock: "success", low_stock: "warning", out_of_stock: "danger" },
  },
  email: {
    labels: EMAIL_STATUS_LABELS,
    tones: { PENDING: "warning", SENDING: "progress", SENT: "success", FAILED: "danger", SKIPPED: "muted" },
  },
  paymentLink: {
    labels: PAYMENT_LINK_STATUS_LABELS,
    tones: {
      CREATING: "progress",
      ACTIVE: "warning",
      PAID: "success",
      EXPIRED: "muted",
      CANCELLED: "muted",
      FAILED: "danger",
    },
  },
  gatewayRefund: {
    labels: GATEWAY_REFUND_STATUS_LABELS,
    tones: { REQUESTED: "progress", PENDING: "info", PROCESSED: "success", FAILED: "danger" },
  },
  reconciliation: {
    labels: RECONCILIATION_STATUS_LABELS,
    tones: { RUNNING: "progress", MATCHED: "success", DIFFERENCES: "warning", FAILED: "danger" },
  },
};

const TONE_CLASSES: Record<StatusTone, string> = {
  neutral: "border-stone-200 bg-stone-100 text-stone-700",
  muted: "border-stone-200 bg-transparent text-stone-500",
  info: "border-sky-200 bg-sky-50 text-sky-800",
  progress: "border-indigo-200 bg-indigo-50 text-indigo-700",
  transit: "border-violet-200 bg-violet-50 text-violet-700",
  warning: "border-amber-200 bg-amber-50 text-amber-800",
  success: "border-emerald-200 bg-emerald-50 text-emerald-700",
  danger: "border-red-200 bg-red-50 text-red-700",
};

const DOT_CLASSES: Record<StatusTone, string> = {
  neutral: "bg-stone-500",
  muted: "bg-stone-400",
  info: "bg-sky-600",
  progress: "bg-indigo-500",
  transit: "bg-violet-500",
  warning: "bg-amber-500",
  success: "bg-emerald-500",
  danger: "bg-red-500",
};

/** Label and colour tone for a status value (unknown values fall back to a neutral, humanised label). */
export function getStatusMeta<K extends StatusKind>(
  kind: K,
  status: StatusValueMap[K],
): { label: string; tone: StatusTone } {
  const config = STATUS_CONFIG[kind] as { labels: Record<string, string>; tones: Record<string, StatusTone> };
  return {
    label: config.labels[status] ?? humanizeEnum(String(status)),
    tone: config.tones[status] ?? "neutral",
  };
}

export type StatusBadgeProps = {
  [K in StatusKind]: { kind: K; status: StatusValueMap[K]; className?: string };
}[StatusKind];

/**
 * Coloured status pill with a human label, e.g. `<StatusBadge kind="order" status={order.status} />`.
 * Kinds: order, payment, shipment, product, category, variant, return, invoice, codSettlement,
 * paymentRecord, stock.
 */
export function StatusBadge({ kind, status, className }: StatusBadgeProps) {
  const { label, tone } = getStatusMeta(kind, status as never);
  return (
    <Badge
      variant="outline"
      data-tone={tone}
      className={cn("gap-1.5 pl-1.5 font-medium", TONE_CLASSES[tone], className)}
    >
      <span aria-hidden="true" className={cn("size-1.5 shrink-0 rounded-full", DOT_CLASSES[tone])} />
      {label}
    </Badge>
  );
}
