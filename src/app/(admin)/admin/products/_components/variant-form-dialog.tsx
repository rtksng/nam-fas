"use client";

import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Info } from "lucide-react";
import * as React from "react";
import { useForm, useWatch, type Control } from "react-hook-form";
import { toast } from "sonner";

import { FormSelectField } from "@/components/forms/choice-fields";
import { FormActions } from "@/components/forms/form-actions";
import { FormMoneyField, FormNumberField } from "@/components/forms/numeric-fields";
import { FormTextField } from "@/components/forms/text-field";
import { useBusinessSettings } from "@/components/providers/settings-provider";
import { VARIANT_STATUS_LABELS } from "@/components/shared/labels";
import { Money } from "@/components/shared/money";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FieldGroup } from "@/components/ui/field";
import { apiSend, applyApiFieldErrors, getErrorMessage } from "@/lib/http/client";
import { formatINR } from "@/lib/money";
import {
  createVariantSchema,
  type CreateVariant,
  type CreateVariantInput,
  type UpdateVariantInput,
} from "@/modules/products/products.schemas";
import { EDITABLE_VARIANT_STATUSES, PRODUCT_LIMITS } from "@/modules/products/products.rules";
import type { ProductDetailDto, ProductVariantDto } from "@/modules/products/products.types";

import { productApiPath, refreshProductData } from "./catalog-api";
import { computeVariantPricePreview, formatCount } from "./catalog-utils";
import { FormRootError } from "./form-root-error";

type VariantFormControl = Control<CreateVariantInput, unknown, CreateVariant>;

const STATUS_OPTIONS = EDITABLE_VARIANT_STATUSES.map((value) => ({ value, label: VARIANT_STATUS_LABELS[value] }));
const toUpper = (value: string) => value.toUpperCase();

/** Create: the first named variant must also name the product's existing (default) stock. */
const firstVariantSchema = createVariantSchema.superRefine((values, ctx) => {
  if (!values.defaultVariantName) {
    ctx.addIssue({
      code: "custom",
      path: ["defaultVariantName"],
      message: "Enter a name for the stock you already have, for example its colour.",
    });
  }
});

export type VariantDialogState = { mode: "create" } | { mode: "edit"; variant: ProductVariantDto } | null;

export interface VariantFormDialogProps {
  product: ProductDetailDto;
  state: VariantDialogState;
  onOpenChange: (open: boolean) => void;
}

/** Add a variant (colour/design with its own SKU and stock) or edit one (not its stock). */
export function VariantFormDialog({ product, state, onOpenChange }: VariantFormDialogProps) {
  const [busy, setBusy] = React.useState(false);
  const [shown, setShown] = React.useState(state);
  if (state && state !== shown) setShown(state);
  const editing = shown?.mode === "edit" ? shown.variant : null;
  const convertsDefault = shown?.mode === "create" && !product.hasVariants;

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      <DialogContent className="max-h-[92svh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit variant ${editing.name}` : "Add a variant"}</DialogTitle>
          <DialogDescription>
            {editing
              ? "Change the name, code, details or price of this variant. Stock is changed from Inventory."
              : "A variant is a version of this saree, such as another colour, with its own stock code and stock."}
          </DialogDescription>
        </DialogHeader>
        {shown ? (
          <VariantForm
            key={editing?.id ?? "new"}
            product={product}
            variant={editing}
            convertsDefault={convertsDefault}
            onBusyChange={setBusy}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function variantDefaults(variant: ProductVariantDto | null, convertsDefault: boolean): CreateVariantInput {
  return {
    name: variant?.name ?? "",
    sku: variant?.sku ?? "",
    color: variant?.color ?? "",
    pattern: variant?.pattern ?? "",
    design: variant?.design ?? "",
    costPrice: variant?.costPrice ?? null,
    sellingPrice: variant?.sellingPrice ?? null,
    status: variant && variant.status !== "ARCHIVED" ? variant.status : "ACTIVE",
    openingStock: 0,
    lowStockThreshold: null,
    defaultVariantName: convertsDefault ? "" : null,
  };
}

function VariantForm({
  product,
  variant,
  convertsDefault,
  onBusyChange,
  onClose,
}: {
  product: ProductDetailDto;
  variant: ProductVariantDto | null;
  convertsDefault: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const { defaultLowStockThreshold } = useBusinessSettings();
  const form = useForm<CreateVariantInput, unknown, CreateVariant>({
    resolver: zodResolver(convertsDefault ? firstVariantSchema : createVariantSchema),
    defaultValues: variantDefaults(variant, convertsDefault),
  });
  const defaultVariant = product.variants.find((item) => item.isDefault) ?? null;

  const save = useMutation({
    mutationFn: async (values: CreateVariant) => {
      if (variant) {
        const body: UpdateVariantInput = {
          name: values.name,
          sku: values.sku,
          color: values.color ?? null,
          pattern: values.pattern ?? null,
          design: values.design ?? null,
          costPrice: values.costPrice ?? null,
          sellingPrice: values.sellingPrice ?? null,
          status: values.status,
        };
        return apiSend<ProductVariantDto>("PATCH", productApiPath(product.id, "variants", variant.id), body);
      }
      const body: CreateVariantInput = {
        ...values,
        defaultVariantName: convertsDefault ? values.defaultVariantName : null,
      };
      return apiSend<ProductVariantDto>("POST", productApiPath(product.id, "variants"), body);
    },
    onSuccess: async (saved, values) => {
      await refreshProductData(queryClient, { productId: product.id });
      if (variant) {
        toast.success(`Variant ${saved.name} saved`);
      } else {
        toast.success(`Variant ${saved.name} added`, {
          description: convertsDefault
            ? `Your existing stock is now the variant "${values.defaultVariantName}".`
            : undefined,
        });
      }
      onClose();
    },
    onError: (error) => {
      if (!applyApiFieldErrors(form, error)) toast.error(getErrorMessage(error));
    },
  });

  React.useEffect(() => {
    onBusyChange(save.isPending);
  }, [save.isPending, onBusyChange]);
  React.useEffect(() => () => onBusyChange(false), [onBusyChange]);

  const onSubmit = form.handleSubmit(async (values) => {
    await save.mutateAsync(values).catch(() => undefined);
  });

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-5">
      <FormRootError control={form.control} />
      {convertsDefault ? (
        <div className="flex flex-col gap-3 rounded-lg border border-sky-200 bg-sky-50 p-4">
          <p className="flex items-start gap-2 text-sm text-sky-900">
            <Info className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
            <span>
              This saree is sold as a single item right now
              {defaultVariant?.inventory
                ? `, with ${formatCount(defaultVariant.inventory.physical)} piece${defaultVariant.inventory.physical === 1 ? "" : "s"} in hand`
                : ""}
              . Your existing stock becomes its own variant when you add this one — give it a name, usually its colour.
            </span>
          </p>
          <FormTextField
            control={form.control}
            name="defaultVariantName"
            id="variant-defaultVariantName"
            label="Name for your existing stock"
            required
            placeholder="e.g. Maroon"
            maxLength={PRODUCT_LIMITS.maxVariantNameLength}
            description={
              defaultVariant ? `It keeps the stock code ${defaultVariant.sku} and all its stock.` : undefined
            }
          />
        </div>
      ) : null}

      <FieldGroup>
        <div className="grid gap-5 sm:grid-cols-2">
          <FormTextField
            control={form.control}
            name="name"
            id="variant-name"
            label={convertsDefault ? "New variant name" : "Variant name"}
            required
            placeholder="e.g. Bottle green"
            maxLength={PRODUCT_LIMITS.maxVariantNameLength}
          />
          <FormTextField
            control={form.control}
            name="sku"
            id="variant-sku"
            label="SKU (stock code)"
            required
            placeholder="e.g. KAN-GRN-01"
            transform={toUpper}
            maxLength={64}
            autoComplete="off"
            description="Must be different from every other product and variant."
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-3">
          <FormTextField
            control={form.control}
            name="color"
            id="variant-color"
            label="Colour"
            optional
            maxLength={60}
          />
          <FormTextField
            control={form.control}
            name="pattern"
            id="variant-pattern"
            label="Pattern"
            optional
            maxLength={80}
          />
          <FormTextField
            control={form.control}
            name="design"
            id="variant-design"
            label="Design"
            optional
            maxLength={120}
          />
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          <FormMoneyField
            control={form.control}
            name="sellingPrice"
            id="variant-sellingPrice"
            label="Selling price"
            optional
            emptyValue={null}
            placeholder={formatPlain(product.pricing.sellingPrice)}
            description={`Leave blank to use the product's price (${formatINR(product.pricing.sellingPrice)}).`}
          />
          <FormMoneyField
            control={form.control}
            name="costPrice"
            id="variant-costPrice"
            label="Cost price"
            optional
            emptyValue={null}
            placeholder={formatPlain(product.pricing.costPrice)}
            description={`Leave blank to use the product's cost (${formatINR(product.pricing.costPrice)}).`}
          />
        </div>
        <VariantPricePreview control={form.control} product={product} />
        <FormSelectField
          control={form.control}
          name="status"
          id="variant-status"
          label="Status"
          options={STATUS_OPTIONS}
          description="Inactive variants can't be added to orders."
          className="sm:max-w-xs"
        />
        {variant ? null : (
          <div className="grid gap-5 sm:grid-cols-2">
            <FormNumberField
              control={form.control}
              name="openingStock"
              id="variant-openingStock"
              label="Pieces in stock now"
              suffix="pcs"
              placeholder="0"
            />
            <FormNumberField
              control={form.control}
              name="lowStockThreshold"
              id="variant-lowStockThreshold"
              label="Low-stock alert at"
              optional
              suffix="pcs"
              emptyValue={null}
              placeholder={String(defaultLowStockThreshold)}
              description={`Leave blank to use your shop setting (${defaultLowStockThreshold}).`}
            />
          </div>
        )}
      </FieldGroup>
      <DialogFooter>
        <FormActions
          control={form.control}
          isPending={save.isPending}
          submitLabel={variant ? "Save variant" : "Add variant"}
          onCancel={onClose}
          className="w-full"
        />
      </DialogFooter>
    </form>
  );
}

/** "1499.50" for placeholders (the input shows rupees without the ₹ sign, which is its prefix). */
function formatPlain(paise: number): string {
  return formatINR(paise).replace("₹", "");
}

function VariantPricePreview({ control, product }: { control: VariantFormControl; product: ProductDetailDto }) {
  const [sellingPrice, costPrice] = useWatch({ control, name: ["sellingPrice", "costPrice"] });
  const preview = computeVariantPricePreview(product.pricing, { sellingPrice, costPrice });
  if (!preview) return null;
  const discounted = preview.finalPrice < preview.sellingPrice;
  return (
    <div className="rounded-lg border bg-muted/40 px-4 py-3 text-sm" aria-label="Variant price preview">
      <p>
        Customer pays <Money value={preview.finalPrice} className="font-semibold" />
        {discounted ? (
          <span className="text-muted-foreground">
            {" "}
            (the product&apos;s discount applies to <Money value={preview.sellingPrice} />)
          </span>
        ) : null}
      </p>
      {preview.issues[0] ? <p className="mt-1 text-amber-800">{preview.issues[0]}</p> : null}
    </div>
  );
}
