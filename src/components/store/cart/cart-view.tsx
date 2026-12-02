"use client";

import { Minus, Plus, Trash2 } from "lucide-react";
import Link from "next/link";
import { StoreImage } from "@/components/store/store-image";
import { useHydrated } from "@/components/store/use-hydrated";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { getErrorMessage } from "@/lib/http/store-client";
import { formatPrice } from "@/lib/store/format";
import { PUBLIC_CART_LIMITS } from "@/modules/catalog/catalog.rules";
import type { CartQuoteLineDto } from "@/modules/catalog/catalog.types";

import { OrderTotals } from "./order-totals";
import { useCart } from "./use-cart";
import { useCartQuote } from "./use-cart-quote";

function QuantityStepper({ line, onChange }: { line: CartQuoteLineDto; onChange: (quantity: number) => void }) {
  return (
    <div
      className="flex items-center border border-input"
      role="group"
      aria-label={`Quantity of ${line.productName ?? "this item"}`}
    >
      <button
        type="button"
        onClick={() => onChange(line.quantity - 1)}
        disabled={line.quantity <= 1}
        className="flex size-8 items-center justify-center hover:bg-accent disabled:opacity-40"
        aria-label="One less"
      >
        <Minus className="size-3.5" aria-hidden="true" />
      </button>
      <span className="w-7 text-center text-sm tabular-nums" aria-live="polite">
        {line.quantity}
      </span>
      <button
        type="button"
        onClick={() => onChange(line.quantity + 1)}
        disabled={line.quantity >= PUBLIC_CART_LIMITS.maxQuantity}
        className="flex size-8 items-center justify-center hover:bg-accent disabled:opacity-40"
        aria-label="One more"
      >
        <Plus className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

/** The cart: live prices and stock from the server, quantities, and the way to checkout. */
export function CartView({ freeFrom }: { freeFrom: number | null }) {
  const cart = useCart();
  const hydrated = useHydrated();
  const quote = useCartQuote(cart.lines);

  if (!hydrated) {
    return <Skeleton className="h-64 w-full rounded-2xl" />;
  }
  if (cart.lines.length === 0) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-3xl border border-dashed px-6 py-16 text-center">
        <p className="font-heading text-3xl text-store-ink">Your cart is empty</p>
        <p className="max-w-sm text-sm text-muted-foreground">Find a saree you love and add it here.</p>
        <Button asChild size="lg" className="h-12 px-7 text-sm tracking-[0.04em]">
          <Link href="/sarees">Browse sarees</Link>
        </Button>
      </div>
    );
  }

  const data = quote.data;
  return (
    <div className="grid gap-8 lg:grid-cols-[1fr_22rem]">
      <section aria-label="Items" className="flex flex-col">
        {quote.isError && !data ? (
          <p role="alert" className="rounded-lg bg-destructive/10 px-4 py-3 text-sm text-destructive">
            {getErrorMessage(quote.error, "Your cart could not be loaded. Please try again.")}
          </p>
        ) : null}
        {!data ? (
          <div className="flex flex-col gap-4">
            {cart.lines.map((line) => (
              <Skeleton key={line.variantId} className="h-28 w-full rounded-2xl" />
            ))}
          </div>
        ) : (
          <ul className="divide-y rounded-2xl border bg-card">
            {data.lines.map((line) => (
              <li key={line.variantId} className="flex gap-4 p-4">
                <div className="relative aspect-[3/4] w-20 shrink-0 overflow-hidden rounded-lg bg-store-cream sm:w-24">
                  {line.thumbnailUrl ? <StoreImage src={line.thumbnailUrl} alt="" sizes="96px" /> : null}
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      {line.slug ? (
                        <Link href={`/sarees/${line.slug}`} className="font-medium hover:underline">
                          {line.productName}
                        </Link>
                      ) : (
                        <p className="font-medium text-muted-foreground">No longer available</p>
                      )}
                      {line.variantName ? <p className="text-sm text-muted-foreground">{line.variantName}</p> : null}
                    </div>
                    <p className="shrink-0 font-semibold tabular-nums">
                      {line.problem ? "—" : formatPrice(line.lineTotal)}
                    </p>
                  </div>
                  {line.unitPrice !== null ? (
                    <p className="text-sm text-muted-foreground tabular-nums">
                      {formatPrice(line.unitPrice)} each
                      {line.unitMrp !== null && line.unitMrp > line.unitPrice ? (
                        <span className="ml-2 line-through">{formatPrice(line.unitMrp)}</span>
                      ) : null}
                    </p>
                  ) : null}
                  {line.message ? (
                    <p role="status" className="text-sm font-medium text-destructive">
                      {line.message}
                    </p>
                  ) : null}
                  <div className="mt-auto flex items-center justify-between gap-3">
                    {line.problem === "UNAVAILABLE" || line.problem === "SOLD_OUT" ? (
                      <span />
                    ) : (
                      <QuantityStepper
                        line={line}
                        onChange={(quantity) => cart.setQuantity(line.variantId, quantity)}
                      />
                    )}
                    <button
                      type="button"
                      onClick={() => cart.remove(line.variantId)}
                      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-4" aria-hidden="true" />
                      Remove
                    </button>
                  </div>
                </div>
              </li>
            ))}
          </ul>
        )}
        <Link href="/sarees" className="mt-4 text-sm font-medium text-primary underline-offset-4 hover:underline">
          ← Continue shopping
        </Link>
      </section>
      <aside
        aria-label="Order summary"
        className="flex h-fit flex-col gap-4 rounded-2xl border bg-card p-5 lg:sticky lg:top-28"
      >
        <h2 className="text-2xl">Summary</h2>
        {data ? <OrderTotals totals={data.totals} freeFrom={freeFrom} /> : <Skeleton className="h-32 w-full" />}
        {data && !data.canCheckout ? (
          <p className="text-sm text-destructive">Remove or change the items marked above to continue.</p>
        ) : null}
        <Button
          asChild={Boolean(data?.canCheckout)}
          size="lg"
          className="h-12 text-sm tracking-[0.04em]"
          disabled={!data?.canCheckout}
        >
          {data?.canCheckout ? <Link href="/checkout">Go to checkout</Link> : <span>Go to checkout</span>}
        </Button>
        <p className="text-center text-xs text-muted-foreground">Pay online or cash on delivery at the next step.</p>
      </aside>
    </div>
  );
}
