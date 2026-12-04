"use client";

import { Minus, PackageSearch, Plus, Trash, TriangleAlert } from "lucide-react";
import { useController, useFieldArray, useFormState, useWatch, type FieldArrayWithId } from "react-hook-form";
import { toast } from "sonner";

import { useFieldSummaryEntry } from "@/components/forms/field-registry";
import { fieldIdFor } from "@/components/forms/form-errors";
import { IntegerInput } from "@/components/forms/numeric-fields";
import { AsyncCombobox } from "@/components/shared/async-combobox";
import { ImageThumb } from "@/components/shared/image-thumb";
import { Money } from "@/components/shared/money";
import { SectionCard } from "@/components/shared/section-card";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { QUANTITY_LIMITS } from "@/config/constants";
import { apiGet } from "@/lib/http/client";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import type { SellableVariantDto } from "@/modules/products/products.types";

import {
  lineTitle,
  type OrderFormApi,
  type OrderFormInput,
  type OrderLineInfo,
  type TotalsLineView,
} from "./order-form-model";

const MAX_QUANTITY = QUANTITY_LIMITS.maxOrderLineQuantity;

export interface OrderItemsSectionProps {
  form: OrderFormApi;
  /** Server-calculated lines (quote or saved order), keyed by variant. */
  lines: ReadonlyMap<string, TotalsLineView>;
  /** The lines match the form exactly as it is now. */
  linesCurrent: boolean;
}

/** Product search + the order lines (quantity, server price, line total, stock warnings, remove). */
export function OrderItemsSection({ form, lines, linesCurrent }: OrderItemsSectionProps) {
  const control = form.control;
  const { fields, append, remove, insert } = useFieldArray({ control, name: "items" });
  const items = useWatch({ control, name: "items" });
  const { errors } = useFormState({ control, name: "items" });
  const itemsErrorObject = errors.items as { message?: string; root?: { message?: string } } | undefined;
  const itemsError = itemsErrorObject?.message ?? itemsErrorObject?.root?.message;
  useFieldSummaryEntry(control, "items", "Items", itemsError);

  const quantities = new Map((items ?? []).map((item) => [item.variantId, item.quantity]));

  function addVariant(variant: SellableVariantDto) {
    const current = form.getValues("items");
    const title = lineTitle(variant.productName, variant.variantName);
    const index = current.findIndex((item) => item.variantId === variant.variantId);
    if (index >= 0) {
      const existing = current[index]?.quantity;
      const next = Math.min(
        (typeof existing === "number" && Number.isSafeInteger(existing) ? existing : 0) + 1,
        MAX_QUANTITY,
      );
      form.setValue(`items.${index}.quantity`, next, { shouldDirty: true, shouldValidate: true });
      toast.info(`${title} is already in the order`, { description: `Quantity increased to ${next}.` });
      return;
    }
    append(
      {
        variantId: variant.variantId,
        quantity: 1,
        info: {
          productName: variant.productName,
          variantName: variant.variantName,
          sku: variant.sku,
          thumbnailUrl: variant.thumbnailUrl,
          unitPrice: variant.pricing.finalPrice,
          available: variant.available,
        },
      },
      { shouldFocus: false },
    );
    form.clearErrors("items");
  }

  function removeLine(index: number) {
    const removed = form.getValues(`items.${index}`);
    remove(index);
    if (!removed) return;
    toast(`Removed ${lineTitle(removed.info.productName, removed.info.variantName)}`, {
      action: {
        label: "Undo",
        onClick: () => {
          const now = form.getValues("items");
          // Added again in the meantime: keep the current line rather than listing the product twice.
          if (now.some((item) => item.variantId === removed.variantId)) return;
          insert(Math.min(index, now.length), removed, { shouldFocus: false });
        },
      },
    });
  }

  return (
    <SectionCard
      id="order-items"
      title="Items"
      description="Search the catalogue by product name or SKU. Prices come from the catalogue and are checked again when the order is saved."
    >
      <div className="flex flex-col gap-4">
        <AsyncCombobox<SellableVariantDto>
          id={fieldIdFor("items")}
          value={null}
          onChange={(variant) => {
            if (variant) addVariant(variant);
          }}
          queryKey={(search) => queryKeys.products.variantSearch(search)}
          fetchOptions={(search, signal) =>
            apiGet<SellableVariantDto[]>("/products/variants", { search, limit: 20 }, { signal })
          }
          getOptionKey={(variant) => variant.variantId}
          renderOption={(variant) => <VariantOption variant={variant} inOrder={quantities.get(variant.variantId)} />}
          renderValue={() => null}
          placeholder="Search products to add (name or SKU)"
          searchPlaceholder="Product name, SKU or code…"
          emptyMessage="No matching products. Only products that are for sale can be added."
          invalid={Boolean(itemsError)}
          aria-label="Add a product to the order"
          contentClassName="sm:min-w-[30rem]"
        />
        {itemsError ? (
          <p role="alert" className="text-sm text-destructive">
            {itemsError}
          </p>
        ) : null}

        {fields.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-lg border border-dashed px-4 py-8 text-center">
            <PackageSearch className="size-6 text-muted-foreground" aria-hidden="true" />
            <p className="text-sm font-medium text-foreground">No items yet</p>
            <p className="max-w-sm text-sm text-muted-foreground">
              Use the search above to add the sarees the customer wants. Adding the same product again increases its
              quantity.
            </p>
          </div>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" aria-label="Order items">
            {fields.map((field, index) => (
              <OrderLineRow
                key={field.id}
                form={form}
                field={field}
                index={index}
                view={lines.get(field.variantId)}
                viewCurrent={linesCurrent}
                onRemove={() => removeLine(index)}
              />
            ))}
          </ul>
        )}
      </div>
    </SectionCard>
  );
}

function VariantOption({ variant, inOrder }: { variant: SellableVariantDto; inOrder: number | undefined }) {
  const { finalPrice, mrp } = variant.pricing;
  return (
    <div className="flex min-w-0 items-center gap-3">
      <ImageThumb src={variant.thumbnailUrl} alt="" size="sm" />
      <div className="flex min-w-0 flex-1 flex-col">
        <span className="font-medium break-words">{lineTitle(variant.productName, variant.variantName)}</span>
        <span className="text-xs wrap-anywhere text-muted-foreground">
          SKU {variant.sku}
          {inOrder ? ` · ${inOrder} in this order` : ""}
        </span>
      </div>
      <div className="flex shrink-0 flex-col items-end gap-0.5">
        <span className="flex items-baseline gap-1.5">
          {mrp > finalPrice ? (
            <s className="text-xs text-muted-foreground">
              <Money value={mrp} />
            </s>
          ) : null}
          <Money value={finalPrice} className="font-medium" />
        </span>
        <StockText available={variant.available} />
      </div>
    </div>
  );
}

function StockText({ available }: { available: number }) {
  if (available <= 0) return <span className="text-xs font-medium text-destructive">Out of stock</span>;
  return <span className="text-xs text-muted-foreground">{available} in stock</span>;
}

function quantityErrorMessage(value: unknown, message: string | undefined): string | undefined {
  if (!message) return undefined;
  if (typeof value === "number" && Number.isNaN(value)) return "Enter a whole number, for example 2.";
  if (value === undefined || value === null) return "Enter a quantity.";
  return message;
}

interface OrderLineRowProps {
  form: OrderFormApi;
  field: FieldArrayWithId<OrderFormInput, "items">;
  index: number;
  view: TotalsLineView | undefined;
  viewCurrent: boolean;
  onRemove: () => void;
}

function OrderLineRow({ form, field, index, view, viewCurrent, onRemove }: OrderLineRowProps) {
  const info: OrderLineInfo = field.info;
  const title = lineTitle(info.productName, info.variantName);
  const quantityPath = `items.${index}.quantity` as const;
  const quantityId = fieldIdFor(quantityPath);
  const {
    field: {
      ref: quantityRef,
      name: quantityName,
      value: quantityValue,
      onChange: onQuantityChange,
      onBlur: onQuantityBlur,
    },
    fieldState,
  } = useController({ control: form.control, name: quantityPath });
  const variantPath = `items.${index}.variantId` as const;
  const { fieldState: variantState } = useController({ control: form.control, name: variantPath });
  const quantity = quantityValue as number | undefined;
  const error = quantityErrorMessage(quantity, fieldState.error?.message) ?? variantState.error?.message;
  useFieldSummaryEntry(form.control, quantityPath, `Quantity of ${title}`, error);
  // Line-level errors ("already in the order", "no longer for sale") name the product in the summary.
  useFieldSummaryEntry(form.control, variantPath, title, variantState.error?.message);

  const validQuantity = typeof quantity === "number" && Number.isSafeInteger(quantity) && quantity > 0;
  const available = view?.availableStock ?? info.available;
  const overStock = validQuantity && available !== null && quantity > available;
  const notSellable = view ? !view.sellable : false;
  const unitPrice = view?.unitFinalPrice ?? info.unitPrice;
  const showsMrp = view ? view.unitMrp > view.unitFinalPrice : false;
  const lineUpToDate = Boolean(view && viewCurrent && view.quantity === quantity);
  const errorId = `${quantityId}-error`;
  const warningId = `${quantityId}-warning`;

  function setQuantity(next: number) {
    onQuantityChange(Math.min(Math.max(next, 1), MAX_QUANTITY));
  }

  const showStockHint = !error && (notSellable || overStock);

  return (
    <li id={fieldIdFor(variantPath)} tabIndex={-1} className="flex gap-3 p-3 outline-none">
      <ImageThumb src={info.thumbnailUrl} alt="" size="md" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="flex min-w-0 flex-col gap-2 md:flex-row md:items-start md:gap-4">
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="font-medium break-words text-foreground">{title}</span>
            <span className="text-xs text-muted-foreground">
              SKU {info.sku}
              {available !== null ? (
                <span className={cn(available <= 0 && "font-medium text-destructive")}>
                  {" · "}
                  {available <= 0 ? "Out of stock" : `${available} in stock`}
                </span>
              ) : null}
            </span>
          </div>

          {/* Phones: the line total wraps under the quantity rather than running over the remove button. */}
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 md:flex-nowrap md:justify-end">
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => setQuantity((validQuantity ? quantity : 1) - 1)}
                disabled={!validQuantity || quantity <= 1}
                aria-label={`Decrease quantity of ${title}`}
              >
                <Minus aria-hidden="true" />
              </Button>
              <IntegerInput
                ref={quantityRef}
                id={quantityId}
                name={quantityName}
                value={quantity}
                onValueChange={onQuantityChange}
                onBlur={onQuantityBlur}
                aria-label={`Quantity of ${title}`}
                aria-invalid={error ? true : undefined}
                aria-describedby={error ? errorId : showStockHint ? warningId : undefined}
                groupClassName="h-8 w-14"
                className="text-center"
              />
              <Button
                type="button"
                variant="outline"
                size="icon-sm"
                onClick={() => setQuantity((validQuantity ? quantity : 0) + 1)}
                disabled={validQuantity && quantity >= MAX_QUANTITY}
                aria-label={`Increase quantity of ${title}`}
              >
                <Plus aria-hidden="true" />
              </Button>
            </div>
            <div className="ml-auto flex flex-col items-end md:ml-0 md:min-w-28">
              {view ? (
                <Money
                  value={view.lineSubtotal}
                  className={cn("font-medium transition-opacity", !lineUpToDate && "opacity-50")}
                />
              ) : (
                <Skeleton className="h-5 w-20" />
              )}
              {unitPrice !== null ? (
                <span className="text-xs whitespace-nowrap text-muted-foreground">
                  {showsMrp && view ? (
                    <s className="mr-1">
                      <Money value={view.unitMrp} />
                    </s>
                  ) : null}
                  <Money value={unitPrice} /> each
                </span>
              ) : null}
            </div>
          </div>
        </div>

        {error ? (
          <p id={errorId} role="alert" className="flex items-start gap-1.5 text-xs font-medium text-destructive">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            {error}
          </p>
        ) : notSellable ? (
          <p id={warningId} className="flex items-start gap-1.5 text-xs font-medium text-destructive">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            This product is no longer for sale. Remove it to save the order.
          </p>
        ) : overStock ? (
          <p id={warningId} className="flex items-start gap-1.5 text-xs text-amber-800">
            <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden="true" />
            {available <= 0 ? "No stock available." : `Only ${available} in stock.`} The order can be saved as pending,
            but it can’t be confirmed until there is enough stock.
          </p>
        ) : null}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        onClick={onRemove}
        aria-label={`Remove ${title}`}
        className="-mr-1 shrink-0 text-muted-foreground hover:text-destructive"
      >
        <Trash aria-hidden="true" />
      </Button>
    </li>
  );
}
