/**
 * Orders list: URL filter keys, sort options and the GET /orders query (pure, client-safe).
 */
import type { SortMap } from "@/components/tables/sorting";
import { OrderSource, OrderStatus, PaymentStatus } from "@/generated/prisma/enums";
import { isValidDateOnly } from "@/lib/datetime";
import { ORDER_SORTS, type OrderSort } from "@/modules/orders/orders.schemas";

export const ORDER_FILTER_KEYS = ["status", "paymentStatus", "source", "from", "to"] as const;
export type OrderFilterKey = (typeof ORDER_FILTER_KEYS)[number];

export const DEFAULT_ORDER_SORT: OrderSort = "placed_desc";

export const ORDER_SORT_OPTIONS: readonly { value: OrderSort; label: string }[] = [
  { value: "placed_desc", label: "Newest first" },
  { value: "placed_asc", label: "Oldest first" },
  { value: "total_desc", label: "Highest total" },
];

/** Column sorting ↔ API sort (the date column sorts both ways, the total column high → low only). */
export const ORDER_SORT_MAP = {
  placed_desc: { id: "placedAt", desc: true },
  placed_asc: { id: "placedAt", desc: false },
  total_desc: { id: "grandTotal", desc: true },
} satisfies SortMap<OrderSort>;

export function isOrderSort(value: unknown): value is OrderSort {
  return typeof value === "string" && (ORDER_SORTS as readonly string[]).includes(value);
}

const ENUM_FILTERS: Record<"status" | "paymentStatus" | "source", readonly string[]> = {
  status: Object.values(OrderStatus),
  paymentStatus: Object.values(PaymentStatus),
  source: Object.values(OrderSource),
};

/**
 * GET /orders query from the URL list state. Values the API would reject (unknown statuses, malformed
 * dates, unsupported sorts) are dropped so a hand-edited URL still shows a list, and a reversed date
 * range is put in order.
 */
export function toOrdersApiQuery(query: Readonly<Record<string, string | number>>): Record<string, string | number> {
  const result: Record<string, string | number> = { ...query };
  for (const [key, allowed] of Object.entries(ENUM_FILTERS)) {
    const value = result[key];
    if (value !== undefined && !allowed.includes(String(value))) delete result[key];
  }
  for (const key of ["from", "to"] as const) {
    const value = result[key];
    if (value !== undefined && !isValidDateOnly(String(value))) delete result[key];
  }
  if (typeof result.from === "string" && typeof result.to === "string" && result.from > result.to) {
    [result.from, result.to] = [result.to, result.from];
  }
  if (result.sort !== undefined && !isOrderSort(result.sort)) delete result.sort;
  return result;
}

/**
 * Keeps a date range valid while the admin edits one end: moving "from" past "to" (or "to" before
 * "from") moves the other end along.
 */
export function adjustDateRange(
  current: { from?: string; to?: string },
  change: { from?: string | null } | { to?: string | null },
): { from: string | null; to: string | null } {
  let from = current.from || null;
  let to = current.to || null;
  if ("from" in change) {
    from = change.from || null;
    if (from && to && from > to) to = from;
  } else if ("to" in change) {
    to = change.to || null;
    if (from && to && to < from) from = to;
  }
  return { from, to };
}
