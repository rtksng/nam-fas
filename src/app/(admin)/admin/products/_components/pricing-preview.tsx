"use client";

import { TriangleAlert } from "lucide-react";
import { useWatch } from "react-hook-form";

import { useBusinessSettings } from "@/components/providers/settings-provider";
import { Money } from "@/components/shared/money";
import { formatBps } from "@/lib/money";
import { cn } from "@/lib/utils";

import { computePricingPreview } from "./catalog-utils";
import type { ProductFormControl } from "./product-form-sections";

/** Live "customer pays / you earn" summary under the price fields (a hint — the server recalculates on save). */
export function PricingPreview({ control }: { control: ProductFormControl }) {
  const pricing = useWatch({ control, name: "pricing" });
  const { gstRegistered } = useBusinessSettings();
  const preview = computePricingPreview({
    costPrice: pricing?.costPrice,
    mrp: pricing?.mrp,
    sellingPrice: pricing?.sellingPrice,
    discountType: pricing?.discountType,
    discountValue: pricing?.discountValue,
    taxRateBps: pricing?.taxRateBps,
    gstApplicable: gstRegistered,
  });

  return (
    <section aria-label="Price preview" className="rounded-lg border bg-muted/40 p-4">
      {preview === null ? (
        <p className="text-sm text-muted-foreground">
          Enter the MRP and selling price to see what the customer pays and what you earn.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          <dl className="grid gap-4 sm:grid-cols-3">
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs font-medium text-muted-foreground">Customer pays</dt>
              <dd className="text-xl font-semibold tracking-tight">
                <Money value={preview.finalPrice} />
              </dd>
              <dd className="text-xs text-muted-foreground">
                {preview.discount > 0 ? (
                  <>
                    after a <Money value={preview.discount} /> discount
                  </>
                ) : (
                  "no discount"
                )}
                {preview.gst > 0 ? (
                  <>
                    {" "}
                    · includes <Money value={preview.gst} /> GST
                  </>
                ) : null}
              </dd>
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs font-medium text-muted-foreground">Saving on MRP</dt>
              <dd className="text-base font-medium">{preview.savings > 0 ? <Money value={preview.savings} /> : "—"}</dd>
              {preview.savings > 0 ? (
                <dd className="text-xs text-muted-foreground">{formatBps(preview.savingsBps)} off the MRP</dd>
              ) : null}
            </div>
            <div className="flex flex-col gap-0.5">
              <dt className="text-xs font-medium text-muted-foreground">Your profit per piece</dt>
              <dd
                className={cn(
                  "text-base font-medium",
                  preview.profit !== null && preview.profit <= 0 && "text-destructive",
                )}
              >
                {preview.profit === null ? "—" : <Money value={preview.profit} />}
              </dd>
              <dd className="text-xs text-muted-foreground">
                {preview.profit === null
                  ? "Enter the cost price to see it."
                  : preview.profit <= 0
                    ? "You would sell at a loss."
                    : `${formatBps(preview.profitBps ?? 0)} of the price${preview.gst > 0 ? ", after GST" : ""}`}
              </dd>
            </div>
          </dl>
          {!preview.discountReady ? (
            <p className="text-xs text-muted-foreground">Enter the discount to include it in the preview.</p>
          ) : null}
          {preview.issues[0] ? (
            <p className="flex items-start gap-2 text-sm text-amber-800">
              <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {preview.issues[0]}
            </p>
          ) : null}
          <p className="text-xs text-muted-foreground">
            Prices include GST. Final prices are worked out again when you save.
          </p>
        </div>
      )}
    </section>
  );
}
