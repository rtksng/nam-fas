import type { StockBalances } from "@/modules/inventory/inventory.rules";
import { cn } from "@/lib/utils";

import { DeltaChip } from "./bucket-change";
import { formatUnits } from "./inventory-format";
import { STOCK_BUCKETS, STOCK_TERMS } from "./stock-terms";

export interface StockBalanceGridProps {
  /** Current balances (from the server). */
  balances: StockBalances;
  /** Balances after a planned change: shows "before → after" and highlights the changed buckets. */
  after?: StockBalances | null;
  /** Show the one-line explanation of each bucket. */
  showDescriptions?: boolean;
  className?: string;
}

/** On hand / reserved / available / damaged tiles. */
export function StockBalanceGrid({ balances, after, showDescriptions = false, className }: StockBalanceGridProps) {
  return (
    <dl className={cn("grid grid-cols-2 gap-2 sm:grid-cols-4", className)}>
      {STOCK_BUCKETS.map((bucket) => {
        const term = STOCK_TERMS[bucket];
        const before = balances[bucket];
        const next = after ? after[bucket] : before;
        const changed = next !== before;
        return (
          <div
            key={bucket}
            className={cn(
              "flex min-w-0 flex-col gap-1 rounded-lg border bg-card px-3 py-2.5",
              changed && (next > before ? "border-emerald-300 bg-emerald-50/50" : "border-red-300 bg-red-50/50"),
            )}
          >
            <dt className="text-xs font-medium text-muted-foreground">{term.label}</dt>
            <dd className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-lg leading-tight font-semibold tabular-nums">
              {changed ? (
                <>
                  <span className="sr-only">
                    {formatUnits(before)} now, {formatUnits(next)} after saving
                  </span>
                  <span aria-hidden="true" className="text-sm font-normal text-muted-foreground">
                    {formatUnits(before)} →
                  </span>
                  <span aria-hidden="true">{formatUnits(next)}</span>
                  <DeltaChip delta={next - before} />
                </>
              ) : (
                formatUnits(before)
              )}
            </dd>
            {showDescriptions ? (
              <dd className="text-xs leading-snug text-muted-foreground">{term.description}</dd>
            ) : null}
          </div>
        );
      })}
    </dl>
  );
}
