/**
 * Movement history filters (pure, client-safe): URL values → validated filters → API query. Invalid
 * hand-edited values are dropped instead of being sent (the API would answer 400).
 */
import type { InventoryMovementType } from "@/generated/prisma/enums";
import { isValidDateOnly } from "@/lib/datetime";
import { idSchema } from "@/lib/validation/common";

import { isMovementType } from "./movement-types";

export const MOVEMENT_FILTER_KEYS = ["variantId", "productId", "orderId", "type", "from", "to"] as const;
export type MovementFilterKey = (typeof MOVEMENT_FILTER_KEYS)[number];

export interface MovementFilters {
  variantId?: string;
  productId?: string;
  orderId?: string;
  type?: InventoryMovementType;
  /** Business-local dates, inclusive. */
  from?: string;
  to?: string;
}

export interface ParsedMovementFilters {
  filters: MovementFilters;
  /** Set when both dates are given and `from` is after `to` (the list is not loaded then). */
  rangeError: string | null;
}

const validId = (value: string | undefined) => (value && idSchema.safeParse(value).success ? value : undefined);
const validDate = (value: string | undefined) => (value && isValidDateOnly(value) ? value : undefined);

export function parseMovementFilters(raw: Partial<Record<MovementFilterKey, string>>): ParsedMovementFilters {
  const filters: MovementFilters = {
    variantId: validId(raw.variantId),
    productId: validId(raw.productId),
    orderId: validId(raw.orderId),
    type: isMovementType(raw.type) ? raw.type : undefined,
    from: validDate(raw.from),
    to: validDate(raw.to),
  };
  const rangeError =
    filters.from && filters.to && filters.from > filters.to
      ? "The start date must be on or before the end date."
      : null;
  return { filters, rangeError };
}

/** Query for GET /inventory/movements (empty filters omitted). */
export function toMovementQuery(
  filters: MovementFilters,
  paging: { page: number; pageSize: number },
): Record<string, string | number> {
  const query: Record<string, string | number> = { page: paging.page, pageSize: paging.pageSize };
  for (const key of MOVEMENT_FILTER_KEYS) {
    const value = filters[key];
    if (value) query[key] = value;
  }
  return query;
}
