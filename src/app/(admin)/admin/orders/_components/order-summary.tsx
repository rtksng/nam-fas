"use client";

import { CircleAlert, RefreshCw, TriangleAlert } from "lucide-react";
import type * as React from "react";
import { useWatch } from "react-hook-form";

import { FormCheckboxField } from "@/components/forms/choice-fields";
import { FormMoneyField, FormPercentField } from "@/components/forms/numeric-fields";
import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { fieldErrorsFromApiError, getErrorMessage } from "@/lib/http/client";
import { formatBps, formatINR } from "@/lib/money";
import { cn } from "@/lib/utils";
import type { OrderQuoteWarningDto } from "@/modules/orders/orders.types";

import { ChoiceChipsField, type ChoiceOption } from "./choice-chips-field";
import {
  shortageMessage,
  type OrderFormApi,
  type OrderFormMode,
  type QuoteBlockedReason,
  type StockShortageView,
  type TotalsView,
} from "./order-form-model";
import type { ShopRuleHints } from "./use-shop-rule-defaults";

const DISCOUNT_OPTIONS: readonly ChoiceOption<string>[] = [
  { value: "NONE", label: "None" },
  { value: "PERCENTAGE", label: "Percentage (%)" },
  { value: "FIXED", label: "Amount (₹)" },
];

const BLOCKED_HINTS: Record<Exclude<QuoteBlockedReason, "no_items">, string> = {
  quantity: "Enter a quantity for every item to update the total.",
  discount: "Finish entering the discount to update the total.",
  shipping: "Enter the shipping charge (0 for free shipping) to update the total.",
  cod_fee: "Enter the cash on delivery fee (0 for none) to update the total.",
};

/** The shop rules for shipping, in a few words: "Shop rules: ₹99, free from ₹3,000." */
function shippingRulesText(rules: ShopRuleHints): string {
  const usual = rules.usualShippingCharge === 0 ? "free shipping" : formatINR(rules.usualShippingCharge);
  return rules.freeShippingFrom !== null && rules.usualShippingCharge > 0
    ? `Shop rules: ${usual}, free from ${formatINR(rules.freeShippingFrom)}.`
    : `Shop rules: ${usual}.`;
}

export interface OrderSummaryCardProps {
  form: OrderFormApi;
  mode: OrderFormMode;
  /** What the shop rules give this order (shipping charge, COD fee). */
  rules: ShopRuleHints;
  /** Totals to show (server quote, or the saved order while its pricing is unchanged). */
  totals: TotalsView | null;
  /** The totals match the form as it is now. */
  totalsCurrent: boolean;
  blocked: QuoteBlockedReason | null;
  isUpdating: boolean;
  quoteError: unknown;
  onRetryQuote: () => void;
  warnings: readonly OrderQuoteWarningDto[];
  /** Edit mode: the saved order's total and the amount already paid. */
  saved?: { grandTotal: number; amountPaid: number; pricingChanged: boolean };
  /** Shortages reported by the server when the order could not be confirmed. */
  stockIssue: readonly StockShortageView[] | null;
  /** Submit + cancel buttons (shown here on large screens). */
  actions: React.ReactNode;
}

/** Discount, shipping charge and the server-calculated totals, next to the submit button. */
export function OrderSummaryCard({
  form,
  mode,
  rules,
  totals,
  totalsCurrent,
  blocked,
  isUpdating,
  quoteError,
  onRetryQuote,
  warnings,
  saved,
  stockIssue,
  actions,
}: OrderSummaryCardProps) {
  const confirm = useWatch({ control: form.control, name: "confirm" });
  const discountType = useWatch({ control: form.control, name: "orderDiscount.type" });
  const [shippingCharge, paymentMode] = useWatch({ control: form.control, name: ["shippingCharge", "paymentMode"] });
  // Offer the rules' shipping charge when the field holds something else (typed, or an existing order).
  const suggestedShipping =
    rules.shippingCharge !== null && !rules.shippingFollowsRules && shippingCharge !== rules.shippingCharge
      ? rules.shippingCharge
      : null;
  const shortWarnings = warnings.filter((warning) => warning.code === "INSUFFICIENT_STOCK");
  const unsellable = warnings.filter((warning) => warning.code === "NOT_SELLABLE");

  return (
    <SectionCard id="order-summary" title="Order summary">
      <div className="flex flex-col gap-5">
        <div className="flex flex-col gap-3">
          <ChoiceChipsField
            control={form.control}
            name="orderDiscount.type"
            label="Order discount"
            options={DISCOUNT_OPTIONS}
            onValueChange={() => {
              form.setValue("orderDiscount.value", undefined, { shouldDirty: true });
              form.clearErrors("orderDiscount.value");
            }}
          />
          {discountType === "PERCENTAGE" ? (
            <FormPercentField
              control={form.control}
              name="orderDiscount.value"
              label="Discount percentage"
              required
              requiredMessage="Enter the discount percentage."
              placeholder="e.g. 10"
            />
          ) : discountType === "FIXED" ? (
            <FormMoneyField
              control={form.control}
              name="orderDiscount.value"
              label="Discount amount"
              required
              requiredMessage="Enter the discount amount."
            />
          ) : null}
        </div>

        <div className="flex flex-col gap-2">
          <FormMoneyField
            control={form.control}
            name="shippingCharge"
            label="Shipping charge"
            required
            requiredMessage="Enter the shipping charge (0 for free shipping)."
            description={`${shippingRulesText(rules)} Enter 0 for free shipping.`}
          />
          {suggestedShipping !== null ? (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
              <span>
                {suggestedShipping === 0
                  ? "This order qualifies for free shipping under the shop rules."
                  : `The shop rules give this order ${formatINR(suggestedShipping)} shipping.`}
              </span>
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0 text-xs"
                onClick={() =>
                  form.setValue("shippingCharge", suggestedShipping, { shouldDirty: true, shouldValidate: true })
                }
              >
                {suggestedShipping === 0 ? "Use free shipping" : `Use ${formatINR(suggestedShipping)}`}
              </Button>
            </div>
          ) : null}
        </div>

        {paymentMode === "COD" ? (
          <FormMoneyField
            control={form.control}
            name="codFee"
            label="Cash on delivery fee"
            required
            requiredMessage="Enter the fee, or 0 for no fee."
            description={`Shop rules: ${formatINR(rules.codFee)}. Enter 0 to waive it for this order.`}
          />
        ) : null}

        <Separator />

        <TotalsBlock
          totals={totals}
          current={totalsCurrent}
          blocked={blocked}
          isUpdating={isUpdating}
          error={quoteError}
          onRetry={onRetryQuote}
          saved={saved}
        />

        {saved && saved.amountPaid > 0 ? (
          <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
            <Money value={saved.amountPaid} className="font-medium text-foreground" /> has already been paid for this
            order, so the new total cannot be lower than that.
          </p>
        ) : null}

        {unsellable.length > 0 ? (
          <Notice tone="danger" title="Some items are no longer for sale">
            Remove {unsellable.length === 1 ? "it" : "them"} from the order to save it.
          </Notice>
        ) : null}

        {mode === "create" ? (
          <div className="flex flex-col gap-3">
            <FormCheckboxField
              control={form.control}
              name="confirm"
              label="Confirm now and reserve stock"
              description="The items are set aside from available stock straight away. Leave unticked to save the order as pending and confirm it later."
            />
            {shortWarnings.length > 0 && !stockIssue ? (
              confirm ? (
                <Notice tone="warning" title="Not enough stock to confirm now">
                  <ul className="list-disc pl-4">
                    {shortWarnings.map((warning) => (
                      <li key={warning.variantId}>{warning.message}</li>
                    ))}
                  </ul>
                  <p className="mt-1">Lower the quantities, or untick “Confirm now” to save the order as pending.</p>
                </Notice>
              ) : (
                <p className="text-xs text-muted-foreground">
                  Some items are short of stock. The order can still be saved as pending.
                </p>
              )
            ) : null}
          </div>
        ) : null}

        {stockIssue && stockIssue.length > 0 ? (
          <Notice tone="danger" title="Not enough stock to confirm this order">
            <ul className="list-disc pl-4">
              {stockIssue.map((shortage) => (
                <li key={shortage.variantId}>
                  <span className="font-medium">{shortage.name ?? shortage.sku ?? "An item"}</span>
                  {shortage.sku && shortage.name ? ` (SKU ${shortage.sku})` : ""}: {shortageMessage(shortage)}
                </li>
              ))}
            </ul>
            <p className="mt-1">Lower the quantities, or untick “Confirm now” to save the order as pending.</p>
          </Notice>
        ) : null}

        {actions}
      </div>
    </SectionCard>
  );
}

function TotalsBlock({
  totals,
  current,
  blocked,
  isUpdating,
  error,
  onRetry,
  saved,
}: {
  totals: TotalsView | null;
  current: boolean;
  blocked: QuoteBlockedReason | null;
  isUpdating: boolean;
  error: unknown;
  onRetry: () => void;
  saved?: { grandTotal: number; amountPaid: number; pricingChanged: boolean };
}) {
  if (blocked === "no_items") {
    return <p className="text-sm text-muted-foreground">Add items to see the order total.</p>;
  }
  if (!totals) {
    if (error) return <QuoteErrorMessage error={error} onRetry={onRetry} />;
    if (blocked) return <p className="text-sm text-muted-foreground">{BLOCKED_HINTS[blocked]}</p>;
    return (
      <div className="flex flex-col gap-2" role="status" aria-label="Calculating the total">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="h-6 w-full" />
      </div>
    );
  }

  const discountLabel =
    totals.orderDiscountType === "PERCENTAGE"
      ? `Order discount (${formatBps(totals.orderDiscountValue)})`
      : "Order discount";

  return (
    <div className="flex flex-col gap-3">
      <dl className={cn("flex flex-col gap-2 text-sm transition-opacity", !current && "opacity-60")}>
        <SummaryRow label={`Items (${totals.units} ${totals.units === 1 ? "unit" : "units"})`}>
          <Money value={totals.itemsSubtotal} />
        </SummaryRow>
        {totals.productDiscountTotal > 0 ? (
          <p className="-mt-1 text-xs text-muted-foreground">
            Already includes product discounts of <Money value={totals.productDiscountTotal} />
          </p>
        ) : null}
        {totals.orderDiscountAmount > 0 ? (
          <SummaryRow label={discountLabel}>
            <Money value={totals.orderDiscountAmount} negative />
          </SummaryRow>
        ) : null}
        <SummaryRow label="Shipping">
          {totals.shippingCharge === 0 ? "Free" : <Money value={totals.shippingCharge} />}
        </SummaryRow>
        {totals.codFee > 0 ? (
          <SummaryRow label="Cash on delivery fee">
            <Money value={totals.codFee} />
          </SummaryRow>
        ) : null}
        <div className="mt-1 flex items-baseline justify-between gap-4 border-t pt-3">
          <dt className="font-medium text-foreground">Total</dt>
          <dd>
            <Money value={totals.grandTotal} className="text-xl font-semibold text-foreground" />
          </dd>
        </div>
        {totals.gstApplicable && totals.taxTotal > 0 ? (
          <p className="-mt-1 text-right text-xs text-muted-foreground">
            Includes GST of <Money value={totals.taxTotal} />
          </p>
        ) : null}
      </dl>

      <p className="sr-only" aria-live="polite">
        {current ? `Order total ${formatINR(totals.grandTotal)}` : ""}
      </p>

      {isUpdating ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner className="size-3.5" aria-hidden="true" />
          Updating the total…
        </p>
      ) : error ? (
        <QuoteErrorMessage error={error} onRetry={onRetry} />
      ) : blocked ? (
        <p className="text-xs text-amber-800">{BLOCKED_HINTS[blocked]}</p>
      ) : saved?.pricingChanged && saved.grandTotal !== totals.grandTotal ? (
        <p className="text-xs text-muted-foreground">
          Currently <Money value={saved.grandTotal} />. Saving re-prices the items from the current catalogue.
        </p>
      ) : null}
    </div>
  );
}

function SummaryRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-right text-foreground tabular-nums">{children}</dd>
    </div>
  );
}

function quoteErrorText(error: unknown): string {
  const issue = fieldErrorsFromApiError(error)[0];
  return issue?.message ?? getErrorMessage(error, "The total could not be calculated.");
}

function QuoteErrorMessage({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  const isInputProblem = fieldErrorsFromApiError(error).length > 0;
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-lg bg-destructive/5 px-3 py-2 text-sm text-destructive">
      <p className="flex items-start gap-2">
        <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <span>
          <span className="font-medium">The total could not be calculated.</span> {quoteErrorText(error)}
        </span>
      </p>
      {isInputProblem ? null : (
        <Button type="button" variant="outline" size="sm" className="w-fit bg-card" onClick={onRetry}>
          <RefreshCw aria-hidden="true" />
          Try again
        </Button>
      )}
    </div>
  );
}

function Notice({ tone, title, children }: { tone: "warning" | "danger"; title: string; children: React.ReactNode }) {
  return (
    <div
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "flex gap-2 rounded-lg border px-3 py-2.5 text-sm",
        tone === "warning"
          ? "border-amber-200 bg-amber-50 text-amber-900"
          : "border-destructive/30 bg-destructive/5 text-destructive",
      )}
    >
      <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <div className="flex min-w-0 flex-col gap-1">
        <p className="font-medium">{title}</p>
        <div className={cn(tone === "danger" && "text-foreground")}>{children}</div>
      </div>
    </div>
  );
}

/** Compact total for the sticky mobile action bar. */
export function MobileTotal({ totals, current }: { totals: TotalsView | null; current: boolean }) {
  return (
    <div className="flex flex-col leading-tight">
      <span className="text-xs text-muted-foreground">Total</span>
      {totals ? (
        <Money value={totals.grandTotal} className={cn("text-base font-semibold", !current && "opacity-60")} />
      ) : (
        <span className="text-sm text-muted-foreground">—</span>
      )}
    </div>
  );
}
