/**
 * Product form ↔ API mapping (pure, client-safe; unit-tested in tests/unit/ui-catalog-forms.test.ts).
 *
 * Both the create and the edit form use `createProductSchema` (the full product), so they share one
 * value type and the same section components. The edit form additionally requires a slug and sends only
 * the fields the admin changed as a PATCH body (pricing as a nested partial, no stock fields).
 */
import type { DefaultValues } from "react-hook-form";

import {
  createProductSchema,
  type CreateProduct,
  type CreateProductInput,
  type UpdateProductInput,
} from "@/modules/products/products.schemas";
import type { ProductDetailDto } from "@/modules/products/products.types";

/** Form values as typed into the form (schema input). */
export type ProductFormInput = CreateProductInput;
/** Validated form values (schema output). */
export type ProductFormValues = CreateProduct;

export const productCreateFormSchema = createProductSchema;

/** Edit form: same rules, but the slug of an existing product cannot be left blank. */
export const productEditFormSchema = createProductSchema.superRefine((values, ctx) => {
  if (!values.slug) {
    ctx.addIssue({
      code: "custom",
      path: ["slug"],
      message: "Enter the web address name, for example red-kanjivaram-silk-saree.",
    });
  }
});

/** Starting values for a new product. */
export function emptyProductFormValues(): DefaultValues<ProductFormInput> {
  return {
    name: "",
    sku: "",
    slug: "",
    categoryId: "",
    shortDescription: "",
    description: "",
    tags: [],
    fabric: "",
    sareeType: "",
    color: "",
    pattern: "",
    design: "",
    weavingType: "",
    borderType: "",
    palluDesign: "",
    workType: "",
    occasions: [],
    sareeLengthCm: null,
    sareeWidthCm: null,
    hasBlousePiece: false,
    blousePieceDetails: "",
    washCare: "",
    weightGrams: null,
    packageLengthCm: null,
    packageWidthCm: null,
    packageHeightCm: null,
    countryOfOrigin: "India",
    additionalSpecs: [],
    pricing: {
      costPrice: undefined,
      mrp: undefined,
      sellingPrice: undefined,
      discountType: "NONE",
      discountValue: 0,
      taxRateBps: 0,
      hsnCode: "",
    },
    status: "DRAFT",
    isFeatured: false,
    openingStock: 0,
    lowStockThreshold: null,
  };
}

/**
 * Form values for an existing product. Empty texts become "" (not null) so that clearing and retyping
 * a field doesn't count as a change. Archived products are shown read-only, so their status is mapped
 * to INACTIVE only to satisfy the form type (the status field is not rendered for them).
 */
export function productToFormValues(product: ProductDetailDto): ProductFormInput {
  return {
    name: product.name,
    sku: product.sku,
    slug: product.slug,
    categoryId: product.categoryId,
    shortDescription: product.shortDescription ?? "",
    description: product.description ?? "",
    tags: [...product.tags],
    fabric: product.fabric ?? "",
    sareeType: product.sareeType ?? "",
    color: product.color ?? "",
    pattern: product.pattern ?? "",
    design: product.design ?? "",
    weavingType: product.weavingType ?? "",
    borderType: product.borderType ?? "",
    palluDesign: product.palluDesign ?? "",
    workType: product.workType ?? "",
    occasions: [...product.occasions],
    sareeLengthCm: product.sareeLengthCm,
    sareeWidthCm: product.sareeWidthCm,
    hasBlousePiece: product.hasBlousePiece,
    blousePieceDetails: product.blousePieceDetails ?? "",
    washCare: product.washCare ?? "",
    weightGrams: product.weightGrams,
    packageLengthCm: product.packageLengthCm,
    packageWidthCm: product.packageWidthCm,
    packageHeightCm: product.packageHeightCm,
    countryOfOrigin: product.countryOfOrigin,
    additionalSpecs: product.additionalSpecs.map((spec) => ({ label: spec.label, value: spec.value })),
    pricing: {
      costPrice: product.pricing.costPrice,
      mrp: product.pricing.mrp,
      sellingPrice: product.pricing.sellingPrice,
      discountType: product.pricing.discountType,
      discountValue: product.pricing.discountValue,
      taxRateBps: product.pricing.taxRateBps,
      hsnCode: product.pricing.hsnCode ?? "",
    },
    status: product.status === "ARCHIVED" ? "INACTIVE" : product.status,
    isFeatured: product.isFeatured,
    openingStock: 0,
    lowStockThreshold: null,
  };
}

/** Blouse piece details only make sense when the saree comes with one. */
function blouseDetails(values: ProductFormValues): string | null {
  return values.hasBlousePiece ? (values.blousePieceDetails ?? null) : null;
}

/** POST /products body. */
export function toCreateProductPayload(values: ProductFormValues): CreateProductInput {
  return { ...values, blousePieceDetails: blouseDetails(values) };
}

const PRICING_KEYS = [
  "costPrice",
  "mrp",
  "sellingPrice",
  "discountType",
  "discountValue",
  "taxRateBps",
  "hsnCode",
] as const;

function sameValue(a: unknown, b: unknown): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/**
 * Names of the fields that differ between the form's current input and the saved values it started
 * from: top-level names ("description", "tags") and "pricing.<field>" for the price fields.
 */
export function changedProductFields(current: ProductFormInput, baseline: ProductFormInput): Set<string> {
  const changed = new Set<string>();
  const names = new Set([...Object.keys(current), ...Object.keys(baseline)]) as Set<keyof ProductFormInput>;
  for (const name of names) {
    if (name !== "pricing" && !sameValue(current[name], baseline[name])) changed.add(name);
  }
  for (const key of PRICING_KEYS) {
    if (!sameValue(current.pricing?.[key], baseline.pricing?.[key])) changed.add(`pricing.${key}`);
  }
  return changed;
}

/**
 * PATCH /products/{id} body, never with stock fields. With `changed` (from `changedProductFields`)
 * only those fields are sent and pricing is a partial, so saving never puts back stale values over
 * changes made elsewhere; without it every product field and the complete pricing are sent.
 */
export function toUpdateProductPayload(values: ProductFormValues, changed?: ReadonlySet<string>): UpdateProductInput {
  // Stock is managed in Inventory once the product exists.
  const { openingStock: _openingStock, lowStockThreshold: _lowStockThreshold, pricing, ...product } = values;
  const body: UpdateProductInput = { ...product, blousePieceDetails: blouseDetails(values), pricing };
  if (!changed) return body;

  const partial: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(body)) {
    if (name !== "pricing" && changed.has(name)) partial[name] = value;
  }
  // Blouse piece details are cleared when the saree no longer comes with one.
  if (changed.has("hasBlousePiece") || changed.has("blousePieceDetails")) {
    partial.hasBlousePiece = body.hasBlousePiece;
    partial.blousePieceDetails = body.blousePieceDetails;
  }
  const pricingPatch: Record<string, unknown> = {};
  for (const key of PRICING_KEYS) {
    if (changed.has(`pricing.${key}`)) pricingPatch[key] = pricing[key];
  }
  // A discount value only has a meaning together with its type (percent or rupees).
  if ("discountType" in pricingPatch || "discountValue" in pricingPatch) {
    pricingPatch.discountType = pricing.discountType;
    pricingPatch.discountValue = pricing.discountValue;
  }
  if (Object.keys(pricingPatch).length > 0) partial.pricing = pricingPatch;
  return partial as UpdateProductInput;
}
