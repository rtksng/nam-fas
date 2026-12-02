import { Info } from "lucide-react";

import { cn } from "@/lib/utils";

import { STOCK_BUCKETS, STOCK_TERMS } from "./stock-terms";

/** "How stock is counted": the four stock columns explained once, in a few plain words each. */
export function StockTermsLegend({ className }: { className?: string }) {
  return (
    <section
      aria-labelledby="stock-terms-title"
      className={cn("flex gap-2.5 rounded-xl border bg-muted/30 px-4 py-3 text-sm", className)}
    >
      <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1.5">
        <h2 id="stock-terms-title" className="font-medium text-foreground">
          How stock is counted
        </h2>
        <dl className="grid gap-x-6 gap-y-1 sm:grid-cols-2">
          {STOCK_BUCKETS.map((bucket) => (
            <div key={bucket} className="text-muted-foreground">
              <dt className="inline font-medium text-foreground">{STOCK_TERMS[bucket].label}:</dt>{" "}
              <dd className="inline">{STOCK_TERMS[bucket].short}</dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
