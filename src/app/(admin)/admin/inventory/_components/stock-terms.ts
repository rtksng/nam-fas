/**
 * Plain-language names and explanations of the four stock buckets (docs/lifecycles.md §2), shared by
 * the stock overview, the adjustment form and the movement history (pure, client-safe).
 */
import type { StockBalances } from "@/modules/inventory/inventory.rules";

export type StockBucket = keyof StockBalances;

export interface StockTerm {
  label: string;
  /** One-line explanation for the shop owner. */
  description: string;
  /** A few words, for the compact legend above the stock table. */
  short: string;
}

export const STOCK_TERMS: Record<StockBucket, StockTerm> = {
  physical: {
    label: "On hand",
    description: "Sellable units in your shop, including units reserved for orders. Damaged units are not included.",
    short: "sellable units in your shop, including reserved ones",
  },
  reserved: {
    label: "Reserved",
    description: "Units set aside for confirmed orders that have not been handed over for delivery yet.",
    short: "held for confirmed orders until handed over",
  },
  available: {
    label: "Available",
    description: "Units you can still sell: on hand minus reserved.",
    short: "on hand minus reserved: what you can still sell",
  },
  damaged: {
    label: "Damaged",
    description: "Units kept apart because they are damaged. They are never sold.",
    short: "kept apart, never sold",
  },
};

/** Display order of the buckets. */
export const STOCK_BUCKETS: readonly StockBucket[] = ["physical", "reserved", "available", "damaged"];
