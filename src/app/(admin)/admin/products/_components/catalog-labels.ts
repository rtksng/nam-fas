/**
 * Plain-language labels and select options for the catalogue pages (client-safe, pure).
 */
import { DISCOUNT_TYPE_LABELS, PRODUCT_STATUS_LABELS, STOCK_LEVEL_LABELS } from "@/components/shared/labels";
import type { DiscountType, ProductStatus } from "@/generated/prisma/enums";
import { formatBps } from "@/lib/money";
import {
  EDITABLE_PRODUCT_STATUSES,
  GST_RATES_BPS,
  PRODUCT_SORTS,
  PRODUCT_STOCK_FILTERS,
  type EditableProductStatus,
  type ProductSort,
  type ProductStockFilter,
} from "@/modules/products/products.rules";

export const PRODUCT_STATUSES: readonly ProductStatus[] = ["DRAFT", "ACTIVE", "INACTIVE", "ARCHIVED"];

export const PRODUCT_SORT_LABELS: Record<ProductSort, string> = {
  created_desc: "Newest first",
  created_asc: "Oldest first",
  price_asc: "Price: low to high",
  price_desc: "Price: high to low",
  name_asc: "Name: A to Z",
};

export const PRODUCT_SORT_OPTIONS = PRODUCT_SORTS.map((value) => ({ value, label: PRODUCT_SORT_LABELS[value] }));

export const PRODUCT_STATUS_FILTER_OPTIONS = PRODUCT_STATUSES.map((value) => ({
  value,
  label: PRODUCT_STATUS_LABELS[value],
}));

export const STOCK_FILTER_OPTIONS: { value: ProductStockFilter; label: string }[] = PRODUCT_STOCK_FILTERS.map(
  (value) => ({ value, label: STOCK_LEVEL_LABELS[value] }),
);

/** What each status means for the shop owner. */
export const PRODUCT_STATUS_HELP: Record<EditableProductStatus, string> = {
  DRAFT: "Still being prepared. It can't be added to orders yet.",
  ACTIVE: "Ready to sell. It can be added to orders.",
  INACTIVE: "Paused. Hidden from customers, but you can still add it to orders yourself.",
};

export const EDITABLE_STATUS_OPTIONS = EDITABLE_PRODUCT_STATUSES.map((value) => ({
  value,
  label: PRODUCT_STATUS_LABELS[value],
}));

export const DISCOUNT_TYPE_OPTIONS: { value: DiscountType; label: string }[] = [
  { value: "NONE", label: DISCOUNT_TYPE_LABELS.NONE },
  { value: "PERCENTAGE", label: "Percentage off (%)" },
  { value: "FIXED", label: "Fixed amount off (₹)" },
];

/** GST rate options (stored as basis points, shown as percentages). */
export const GST_RATE_OPTIONS = GST_RATES_BPS.map((bps) => ({
  value: bps,
  label: bps === 0 ? "0% (no GST)" : formatBps(bps),
}));

export const OCCASION_SUGGESTIONS = ["Wedding", "Festive", "Party", "Casual", "Office", "Bridal"] as const;
