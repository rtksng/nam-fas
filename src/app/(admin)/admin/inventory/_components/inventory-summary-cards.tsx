"use client";

import type { UseQueryResult } from "@tanstack/react-query";

import { ErrorState } from "@/components/shared/error-state";
import { Money } from "@/components/shared/money";
import { StatCard } from "@/components/shared/stat-card";
import { Button } from "@/components/ui/button";
import type { InventorySummaryDto } from "@/modules/inventory/inventory.types";

import { formatUnits, pluralUnits } from "./inventory-format";

export interface InventorySummaryCardsProps {
  summary: UseQueryResult<InventorySummaryDto>;
  /** Filters the table to the low-stock / out-of-stock items. */
  onShowStock: (stock: "low_stock" | "out_of_stock") => void;
}

/**
 * Stock totals over everything on the shelf, paused items included; low and out-of-stock counts over items
 * on sale (GET /inventory/summary), each with a plain-language explanation.
 */
export function InventorySummaryCards({ summary, onShowStock }: InventorySummaryCardsProps) {
  if (summary.isError && !summary.data) {
    return (
      <ErrorState
        title="Couldn't load the stock totals"
        error={summary.error}
        onRetry={() => void summary.refetch()}
        retrying={summary.isFetching}
        className="py-6"
      />
    );
  }
  const data = summary.data;
  const isLoading = summary.isPending;
  const count = (value: number | undefined) => (value === undefined ? "—" : formatUnits(value));
  const threshold = data ? pluralUnits(data.defaultLowStockThreshold) : "the default";

  return (
    <section aria-label="Stock totals" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <StatCard
        title="On hand"
        isLoading={isLoading}
        value={count(data?.totalPhysical)}
        description="units in your shop"
        tooltip="Sellable units physically in your shop, including units reserved for confirmed orders. Damaged units are not included."
      />
      <StatCard
        title="Available"
        isLoading={isLoading}
        value={count(data?.totalAvailable)}
        description="units you can sell"
        tooltip="Units on hand that are not reserved for an order. This is what you can still sell."
      />
      <StatCard
        title="Reserved"
        isLoading={isLoading}
        value={count(data?.totalReserved)}
        description="units held for orders"
        tooltip="Units set aside for confirmed orders that have not been handed over for delivery yet. They leave your stock when the parcel is handed to the courier."
      />
      <StatCard
        title="Damaged"
        isLoading={isLoading}
        value={count(data?.totalDamaged)}
        description="units kept apart"
        tooltip="Units marked as damaged (for example torn or stained). They are never sold. Write them off once they are thrown away or sent back."
      />
      <StatCard
        title="Low stock"
        isLoading={isLoading}
        value={count(data?.lowStockCount)}
        description={
          data && data.lowStockCount > 0 ? (
            <ShowButton label="Show these items" onClick={() => onShowStock("low_stock")} />
          ) : (
            "items running low"
          )
        }
        tooltip={`Items on sale with only a few units left to sell: at or below their low-stock alert level (shop default: ${threshold}), but not yet sold out. Paused items are left out: they need no restocking.`}
      />
      <StatCard
        title="Out of stock"
        isLoading={isLoading}
        value={count(data?.outOfStockCount)}
        description={
          data && data.outOfStockCount > 0 ? (
            <ShowButton label="Show these items" onClick={() => onShowStock("out_of_stock")} />
          ) : (
            "items sold out"
          )
        }
        tooltip="Items on sale with no units available to sell. Some may still have units on hand that are all reserved for orders. Paused items are left out."
      />
      <StatCard
        title="Stock value at cost"
        isLoading={isLoading}
        className="col-span-2"
        value={data ? <Money value={data.valuation} /> : "—"}
        description={
          data ? `on hand × cost price, across ${formatUnits(data.variantCount)} items (paused ones too)` : undefined
        }
        tooltip="What your sellable stock cost you: units on hand multiplied by each item's cost price, paused items included (they are still on your shelf). Damaged units and archived items are not included."
      />
    </section>
  );
}

function ShowButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Button type="button" variant="link" size="xs" onClick={onClick} className="h-auto px-0 text-xs text-primary">
      {label}
    </Button>
  );
}
