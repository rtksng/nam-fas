"use client";

import { MapPin } from "lucide-react";
import * as React from "react";

import { getErrorMessage, storeGet } from "@/lib/http/store-client";
import { formatPrice } from "@/lib/store/format";
import type { DeliveryCheckDto } from "@/modules/catalog/catalog.types";

/** "Does it deliver to my PIN code?": the delivery charge and cash on delivery for that PIN code. */
export function DeliveryCheck() {
  const [pincode, setPincode] = React.useState("");
  const [result, setResult] = React.useState<DeliveryCheckDto | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [pending, setPending] = React.useState(false);
  const id = React.useId();

  async function check(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    setResult(null);
    if (!/^[1-9][0-9]{5}$/.test(pincode)) {
      setError("Enter a 6-digit PIN code.");
      return;
    }
    setPending(true);
    try {
      setResult(await storeGet<DeliveryCheckDto>("/api/public/delivery", { pincode }));
    } catch (problem) {
      setError(getErrorMessage(problem));
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={check} className="flex flex-col gap-3 border-t border-store-hairline pt-6">
      <label htmlFor={id} className="flex items-center gap-2 text-sm text-store-ink">
        <MapPin className="size-4 text-store-brass-ink" aria-hidden="true" />
        Delivery to your PIN code
      </label>
      {/* The field's line is dark enough to find (3:1), and the whole row is outlined while typing in it. */}
      <div className="flex border-b border-input outline-offset-4 outline-store-maroon focus-within:border-store-ink has-[input:focus-visible]:outline-2">
        <input
          id={id}
          inputMode="numeric"
          autoComplete="postal-code"
          maxLength={6}
          placeholder="PIN code"
          value={pincode}
          onChange={(event) => setPincode(event.target.value.replace(/\D/g, "").slice(0, 6))}
          aria-describedby={`${id}-result`}
          className="store-focus-parent h-10 min-w-0 flex-1 bg-transparent text-sm tracking-[0.2em] outline-none placeholder:tracking-normal placeholder:text-muted-foreground"
        />
        <button
          type="submit"
          disabled={pending}
          className="h-10 shrink-0 px-1 text-sm font-medium text-store-ink underline-offset-4 hover:underline disabled:opacity-60"
        >
          {pending ? "Checking…" : "Check"}
        </button>
      </div>
      <div id={`${id}-result`} aria-live="polite" className="text-sm">
        {error ? <p className="text-destructive">{error}</p> : null}
        {result ? (
          result.deliverable ? (
            <ul className="flex flex-col gap-0.5 text-muted-foreground">
              <li className="text-store-ink">We deliver to {result.pincode}.</li>
              <li>
                Delivery {result.deliveryCharge > 0 ? formatPrice(result.deliveryCharge) : "free"}
                {result.freeDeliveryFrom !== null && result.deliveryCharge > 0
                  ? `, free on orders over ${formatPrice(result.freeDeliveryFrom)}`
                  : ""}
                .
              </li>
              <li>
                {result.cod.available
                  ? `Cash on delivery available (fee ${formatPrice(result.cod.fee)}, orders up to ${formatPrice(result.cod.maxOrderTotal)}).`
                  : "Cash on delivery is not available here: pay online."}
              </li>
            </ul>
          ) : (
            <p className="text-destructive">Sorry, we do not deliver to {result.pincode} yet.</p>
          )
        ) : null}
      </div>
    </form>
  );
}
