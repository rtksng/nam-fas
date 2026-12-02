"use client";

import { Plus, RefreshCw } from "lucide-react";
import * as React from "react";
import { useController, useWatch, type Control, type UseFormReturn } from "react-hook-form";

import { FormSelectField, FormSwitchField, type SelectOption } from "@/components/forms/choice-fields";
import { controlA11yProps, FieldFrame, getFieldIds } from "@/components/forms/field-frame";
import { FormMoneyField, FormNumberField, FormPercentField } from "@/components/forms/numeric-fields";
import { FormTextareaField, FormTextField } from "@/components/forms/text-field";
import { useBusinessSettings } from "@/components/providers/settings-provider";
import { SectionCard } from "@/components/shared/section-card";
import { StatusBadge } from "@/components/shared/status-badge";
import { Button } from "@/components/ui/button";
import { FieldDescription, FieldGroup, FieldLegend, FieldSet } from "@/components/ui/field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { CategoryStatus, DiscountType } from "@/generated/prisma/enums";
import type { CategoryDto } from "@/modules/categories/categories.types";
import { PRODUCT_LIMITS, type EditableProductStatus } from "@/modules/products/products.rules";

import { CategoryFormDialog } from "../categories/_components/category-form-dialog";
import {
  DISCOUNT_TYPE_OPTIONS,
  EDITABLE_STATUS_OPTIONS,
  GST_RATE_OPTIONS,
  OCCASION_SUGGESTIONS,
  PRODUCT_STATUS_HELP,
} from "./catalog-labels";
import { FormChipsField } from "./chips-field";
import { PricingPreview } from "./pricing-preview";
import type { ProductFormInput, ProductFormValues } from "./product-form-values";
import { SpecsField } from "./specs-field";
import { useCategoryOptions } from "./use-catalog-hooks";

export type ProductFormControl = Control<ProductFormInput, unknown, ProductFormValues>;
export type ProductForm = UseFormReturn<ProductFormInput, unknown, ProductFormValues>;

const toUpper = (value: string) => value.toUpperCase();
const toSlug = (value: string) => value.toLowerCase().replace(/\s+/g, "-");

export interface ProductFormSectionsProps {
  form: ProductForm;
  mode: "create" | "edit";
  /** Edit mode: the product's current category (it may be archived, i.e. missing from the picker). */
  currentCategory?: { id: string; name: string; status: CategoryStatus };
  /** Edit mode: the product is archived (fields are read-only and the status is managed from the header). */
  archived?: boolean;
}

/**
 * The product fields in clear sections: basic information, price, saree details (main column) and
 * status plus, when creating, opening stock (side column).
 */
export function ProductFormSections({ form, mode, currentCategory, archived = false }: ProductFormSectionsProps) {
  return (
    <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem] xl:grid-cols-[minmax(0,1fr)_22rem]">
      <div className="flex min-w-0 flex-col gap-6">
        <BasicInfoSection form={form} mode={mode} currentCategory={currentCategory} />
        <PricingSection form={form} />
        <SareeDetailsSection control={form.control} />
      </div>
      <div className="flex min-w-0 flex-col gap-6">
        <StatusSection control={form.control} archived={archived} />
        {mode === "create" ? <OpeningStockSection control={form.control} /> : null}
      </div>
    </div>
  );
}

// ───────────── Basic information ─────────────

function BasicInfoSection({
  form,
  mode,
  currentCategory,
}: {
  form: ProductForm;
  mode: "create" | "edit";
  currentCategory?: { id: string; name: string; status: CategoryStatus };
}) {
  const { control } = form;
  return (
    <SectionCard title="Basic information" description="How you and your customers will recognise this saree.">
      <FieldGroup>
        <FormTextField
          control={control}
          name="name"
          label="Product name"
          required
          placeholder="e.g. Maroon Kanjivaram silk saree"
          maxLength={PRODUCT_LIMITS.maxNameLength}
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <FormTextField
            control={control}
            name="sku"
            label="SKU (stock code)"
            required
            placeholder="e.g. KAN-MRN-01"
            description="Your own code for this saree. Letters, numbers, dots, dashes and underscores."
            transform={toUpper}
            maxLength={64}
            autoComplete="off"
          />
          <CategoryField form={form} currentCategory={currentCategory} />
        </div>
        <FormTextField
          control={control}
          name="slug"
          label="Web address name"
          required={mode === "edit"}
          optional={mode === "create"}
          placeholder="e.g. maroon-kanjivaram-silk-saree"
          description={
            mode === "create"
              ? "Used in this saree's link in your future online store. Leave blank and it is made from the name."
              : "Used in this saree's link in your future online store. Changing it changes the link."
          }
          transform={toSlug}
          maxLength={140}
          autoComplete="off"
        />
        <FormTextareaField
          control={control}
          name="shortDescription"
          label="Short description"
          optional
          rows={2}
          maxLength={PRODUCT_LIMITS.maxShortDescriptionLength}
          showCount
          placeholder="One or two lines that sum up the saree."
        />
        <FormTextareaField
          control={control}
          name="description"
          label="Full description"
          optional
          rows={6}
          maxLength={PRODUCT_LIMITS.maxDescriptionLength}
          placeholder="Describe the weave, feel, colours and anything a customer should know."
        />
        <FormChipsField
          control={control}
          name="tags"
          label="Tags"
          optional
          description="Words that help you find this saree later, such as silk, bridal or maroon. Press Enter or a comma after each one."
          placeholder="Type a tag and press Enter"
          maxItems={PRODUCT_LIMITS.maxTags}
          maxLength={PRODUCT_LIMITS.maxTagLength}
          lowercase
          noun={{ one: "tag", many: "tags" }}
        />
      </FieldGroup>
    </SectionCard>
  );
}

function CategoryField({
  form,
  currentCategory,
}: {
  form: ProductForm;
  currentCategory?: { id: string; name: string; status: CategoryStatus };
}) {
  const { categories, isPending, isError, refetch, isFetching } = useCategoryOptions();
  const [created, setCreated] = React.useState<CategoryDto[]>([]);
  const [dialogOpen, setDialogOpen] = React.useState(false);
  const selectedId = useWatch({ control: form.control, name: "categoryId" });

  const options = React.useMemo(() => {
    const list: SelectOption[] = categories.map((category) => ({
      value: category.id,
      label: category.status === "INACTIVE" ? `${category.name} (inactive)` : category.name,
    }));
    for (const category of created) {
      if (!list.some((option) => option.value === category.id)) list.push({ value: category.id, label: category.name });
    }
    if (currentCategory && !list.some((option) => option.value === currentCategory.id)) {
      list.push({
        value: currentCategory.id,
        label: currentCategory.status === "ARCHIVED" ? `${currentCategory.name} (archived)` : currentCategory.name,
        disabled: currentCategory.status === "ARCHIVED",
      });
    }
    return list;
  }, [categories, created, currentCategory]);

  const selectedArchived =
    currentCategory?.status === "ARCHIVED" && selectedId === currentCategory.id ? currentCategory : null;
  const placeholder = isPending
    ? "Loading categories…"
    : options.length > 0
      ? "Choose a category"
      : "No categories yet";

  return (
    <div className="flex flex-col gap-1.5">
      <FormSelectField
        control={form.control}
        name="categoryId"
        label="Category"
        required
        options={options}
        placeholder={placeholder}
        disabled={isPending && options.length === 0}
        description={
          selectedArchived
            ? `"${selectedArchived.name}" is archived. Choose another category before activating this saree.`
            : options.length === 0 && !isPending
              ? "Create your first category with the button below."
              : undefined
        }
      />
      {isError ? (
        <p role="alert" className="flex flex-wrap items-center gap-x-2 text-sm text-destructive">
          Couldn&apos;t load your categories.
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0"
            onClick={() => void refetch()}
            disabled={isFetching}
          >
            <RefreshCw aria-hidden="true" />
            Try again
          </Button>
        </p>
      ) : null}
      <Button type="button" variant="link" size="sm" className="h-auto w-fit px-0" onClick={() => setDialogOpen(true)}>
        <Plus aria-hidden="true" />
        New category
      </Button>
      <CategoryFormDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        onSaved={(category) => {
          setCreated((previous) => [...previous, category]);
          form.setValue("categoryId", category.id, { shouldDirty: true, shouldValidate: form.formState.isSubmitted });
        }}
      />
    </div>
  );
}

// ───────────── Price ─────────────

function PricingSection({ form }: { form: ProductForm }) {
  const { control } = form;
  const { gstRegistered } = useBusinessSettings();
  return (
    <SectionCard title="Price" description="All prices include GST. Customers never see your cost price.">
      <FieldGroup>
        <div className="grid gap-5 sm:grid-cols-3">
          <FormMoneyField
            control={control}
            name="pricing.mrp"
            label="MRP"
            required
            description="The maximum retail price printed on the tag."
          />
          <FormMoneyField
            control={control}
            name="pricing.sellingPrice"
            label="Selling price"
            required
            description="Your price before any discount. Not more than the MRP."
          />
          <FormMoneyField
            control={control}
            name="pricing.costPrice"
            label="Cost price"
            required
            description="What this saree cost you. Used for profit figures."
          />
        </div>
        <DiscountFields form={form} />
        <PricingPreview control={control} />
        <div className="grid gap-5 sm:grid-cols-2">
          <FormSelectField
            control={control}
            name="pricing.taxRateBps"
            label="GST rate"
            options={GST_RATE_OPTIONS}
            description={
              gstRegistered
                ? "The GST included in the selling price, shown on invoices."
                : "Your shop is not registered for GST (see Settings), so no GST is charged on orders yet."
            }
          />
          <FormTextField
            control={control}
            name="pricing.hsnCode"
            label="HSN code"
            optional
            inputMode="numeric"
            maxLength={8}
            placeholder="e.g. 5007"
            description="The 4 to 8 digit goods code printed on GST invoices."
            autoComplete="off"
          />
        </div>
      </FieldGroup>
    </SectionCard>
  );
}

/** Discount type + value; the value input switches between percent and rupees and resets on a type change. */
function DiscountFields({ form }: { form: ProductForm }) {
  const { control, setValue } = form;
  const {
    field: { ref, value, onChange, onBlur, disabled },
    fieldState,
  } = useController({ control, name: "pricing.discountType" });
  const ids = getFieldIds("pricing.discountType");
  const type = (value ?? "NONE") as DiscountType;
  const error = fieldState.error?.message;
  const selectedLabel = DISCOUNT_TYPE_OPTIONS.find((option) => option.value === type)?.label;

  return (
    <div className="grid gap-5 sm:grid-cols-2">
      <FieldFrame control={control} name="pricing.discountType" ids={ids} label="Discount" error={error}>
        <Select
          value={type}
          disabled={disabled}
          onValueChange={(next) => {
            const nextType = next as DiscountType;
            if (nextType === type) return;
            onChange(nextType);
            setValue("pricing.discountValue", nextType === "NONE" ? 0 : undefined, {
              shouldDirty: true,
              shouldValidate: form.formState.isSubmitted,
            });
          }}
        >
          <SelectTrigger
            ref={ref}
            onBlur={onBlur}
            className="w-full"
            {...controlA11yProps(ids, { invalid: Boolean(error), hasDescription: false })}
          >
            <SelectValue>{selectedLabel}</SelectValue>
          </SelectTrigger>
          <SelectContent position="popper">
            {DISCOUNT_TYPE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FieldFrame>
      {type === "PERCENTAGE" ? (
        <FormPercentField
          key="percentage"
          control={control}
          name="pricing.discountValue"
          label="Discount percentage"
          required
          placeholder="e.g. 10"
          description="Taken off the selling price."
        />
      ) : type === "FIXED" ? (
        <FormMoneyField
          key="fixed"
          control={control}
          name="pricing.discountValue"
          label="Discount amount"
          required
          description="Taken off the selling price."
        />
      ) : null}
    </div>
  );
}

// ───────────── Saree details ─────────────

const DETAIL_TEXT_FIELDS = [
  { name: "fabric", label: "Fabric", placeholder: "e.g. Pure silk", maxLength: 80 },
  { name: "sareeType", label: "Saree type", placeholder: "e.g. Kanjivaram", maxLength: 80 },
  { name: "color", label: "Colour", placeholder: "e.g. Maroon", maxLength: 60 },
  { name: "pattern", label: "Pattern", placeholder: "e.g. Checks", maxLength: 80 },
  { name: "design", label: "Design", placeholder: "e.g. Temple border", maxLength: 120 },
  { name: "weavingType", label: "Weaving type", placeholder: "e.g. Handloom", maxLength: 80 },
  { name: "borderType", label: "Border type", placeholder: "e.g. Contrast zari border", maxLength: 80 },
  { name: "palluDesign", label: "Pallu design", placeholder: "e.g. Peacock motifs", maxLength: 120 },
  { name: "workType", label: "Work or embroidery", placeholder: "e.g. Zari weaving", maxLength: 120 },
] as const;

function SareeDetailsSection({ control }: { control: ProductFormControl }) {
  const hasBlousePiece = useWatch({ control, name: "hasBlousePiece" });
  return (
    <SectionCard title="Saree details" description="All optional — fill in what your customers would want to know.">
      <FieldGroup>
        <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-3">
          {DETAIL_TEXT_FIELDS.map((field) => (
            <FormTextField
              key={field.name}
              control={control}
              name={field.name}
              label={field.label}
              placeholder={field.placeholder}
              maxLength={field.maxLength}
            />
          ))}
        </div>
        <FormChipsField
          control={control}
          name="occasions"
          label="Occasions"
          description="When would someone wear it? Press Enter or a comma after each one."
          placeholder="Type an occasion and press Enter"
          maxItems={PRODUCT_LIMITS.maxOccasions}
          maxLength={PRODUCT_LIMITS.maxOccasionLength}
          noun={{ one: "occasion", many: "occasions" }}
          suggestions={OCCASION_SUGGESTIONS}
        />
        <div className="grid gap-5 sm:grid-cols-2">
          <FormNumberField
            control={control}
            name="sareeLengthCm"
            label="Saree length"
            suffix="cm"
            emptyValue={null}
            placeholder="e.g. 550"
            description="In centimetres: 5.5 metres = 550 cm."
          />
          <FormNumberField
            control={control}
            name="sareeWidthCm"
            label="Saree width"
            suffix="cm"
            emptyValue={null}
            placeholder="e.g. 110"
          />
        </div>
        <FormSwitchField
          control={control}
          name="hasBlousePiece"
          label="Comes with a blouse piece"
          description="Turn on if a blouse piece is included with the saree."
        />
        {hasBlousePiece ? (
          <FormTextareaField
            control={control}
            name="blousePieceDetails"
            label="Blouse piece details"
            optional
            rows={2}
            maxLength={PRODUCT_LIMITS.maxBlousePieceDetailsLength}
            placeholder="e.g. 80 cm unstitched, matching silk with zari border"
          />
        ) : null}
        <FormTextareaField
          control={control}
          name="washCare"
          label="Wash care"
          rows={2}
          maxLength={PRODUCT_LIMITS.maxWashCareLength}
          placeholder="e.g. Dry clean only. Store wrapped in muslin cloth."
        />
        <FieldSet className="gap-3">
          <div className="flex flex-col gap-1">
            <FieldLegend variant="label" className="mb-0">
              Weight and package size
            </FieldLegend>
            <FieldDescription>The packed saree, used when you ship it to a customer.</FieldDescription>
          </div>
          <div className="grid gap-5 sm:grid-cols-2 xl:grid-cols-4">
            <FormNumberField
              control={control}
              name="weightGrams"
              label="Weight"
              suffix="g"
              emptyValue={null}
              placeholder="e.g. 750"
            />
            <FormNumberField
              control={control}
              name="packageLengthCm"
              label="Package length"
              suffix="cm"
              emptyValue={null}
            />
            <FormNumberField
              control={control}
              name="packageWidthCm"
              label="Package width"
              suffix="cm"
              emptyValue={null}
            />
            <FormNumberField
              control={control}
              name="packageHeightCm"
              label="Package height"
              suffix="cm"
              emptyValue={null}
            />
          </div>
        </FieldSet>
        <FormTextField
          control={control}
          name="countryOfOrigin"
          label="Country of origin"
          required
          maxLength={PRODUCT_LIMITS.maxCountryLength}
          className="sm:max-w-xs"
        />
        <SpecsField control={control} />
      </FieldGroup>
    </SectionCard>
  );
}

// ───────────── Status ─────────────

function StatusSection({ control, archived }: { control: ProductFormControl; archived: boolean }) {
  const status = useWatch({ control, name: "status" }) as EditableProductStatus | undefined;
  return (
    <SectionCard title="Status and visibility">
      <FieldGroup>
        {archived ? (
          <div className="flex flex-col gap-2 text-sm">
            <StatusBadge kind="product" status="ARCHIVED" />
            <p className="text-muted-foreground">
              This saree is archived. Use <span className="font-medium text-foreground">Restore</span> at the top of the
              page to bring it back.
            </p>
          </div>
        ) : (
          <FormSelectField
            control={control}
            name="status"
            label="Status"
            options={EDITABLE_STATUS_OPTIONS}
            description={status ? PRODUCT_STATUS_HELP[status] : undefined}
          />
        )}
        <FormSwitchField
          control={control}
          name="isFeatured"
          label="Featured"
          description="Mark it as a highlight for your future online store."
        />
      </FieldGroup>
    </SectionCard>
  );
}

// ───────────── Opening stock (create only) ─────────────

function OpeningStockSection({ control }: { control: ProductFormControl }) {
  const { defaultLowStockThreshold } = useBusinessSettings();
  return (
    <SectionCard title="Stock" description="Later changes to stock are made from Inventory.">
      <FieldGroup>
        <FormNumberField
          control={control}
          name="openingStock"
          label="Pieces in stock now"
          suffix="pcs"
          placeholder="0"
          description="How many of this saree you have in hand today."
        />
        <FormNumberField
          control={control}
          name="lowStockThreshold"
          label="Low-stock alert at"
          optional
          suffix="pcs"
          emptyValue={null}
          placeholder={String(defaultLowStockThreshold)}
          description={`It is flagged as low in stock at this many pieces or fewer. Leave blank to use your shop setting (${defaultLowStockThreshold}).`}
        />
      </FieldGroup>
    </SectionCard>
  );
}
