import { formatPrice } from "@/lib/store/format";
import type { CartQuoteDto } from "@/modules/catalog/catalog.types";

/** The money lines of a cart or order quote. */
export function OrderTotals({ totals, freeFrom }: { totals: CartQuoteDto["totals"]; freeFrom?: number | null }) {
  const toFree = freeFrom !== null && freeFrom !== undefined && totals.delivery > 0 ? freeFrom - totals.items : null;
  // The notes below the list sit outside it: a <dl> may hold only its terms and values.
  return (
    <div className="flex flex-col gap-2 text-sm">
      <dl className="flex flex-col gap-2">
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Sarees</dt>
          <dd className="tabular-nums">{formatPrice(totals.items)}</dd>
        </div>
        {totals.savings > 0 ? (
          <div className="flex justify-between gap-4 text-store-maroon">
            <dt>You save</dt>
            <dd className="tabular-nums">{formatPrice(totals.savings)}</dd>
          </div>
        ) : null}
        <div className="flex justify-between gap-4">
          <dt className="text-muted-foreground">Delivery</dt>
          <dd className="tabular-nums">{totals.delivery > 0 ? formatPrice(totals.delivery) : "Free"}</dd>
        </div>
        {totals.codFee > 0 ? (
          <div className="flex justify-between gap-4">
            <dt className="text-muted-foreground">Cash on delivery fee</dt>
            <dd className="tabular-nums">{formatPrice(totals.codFee)}</dd>
          </div>
        ) : null}
        <div className="mt-1 flex justify-between gap-4 border-t pt-3 text-base font-semibold">
          <dt>Total</dt>
          <dd className="tabular-nums">{formatPrice(totals.total)}</dd>
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">Prices include GST.</p>
      {toFree !== null && toFree > 0 ? (
        <p className="rounded-lg bg-store-cream px-3 py-2 text-xs">Add {formatPrice(toFree)} more for free delivery.</p>
      ) : null}
    </div>
  );
}
