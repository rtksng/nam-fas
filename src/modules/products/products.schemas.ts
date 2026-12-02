/**
 * Product, variant and image validation (client-safe: shared by the admin forms and the API).
 * Money values are integer paise; discounts in basis points (PERCENTAGE) or paise (FIXED); tax rates
 * in basis points. Create schemas apply defaults; update (PATCH) schemas never do, so omitted fields
 * stay unchanged.
 */
import { z } from "zod";

import { MONEY_LIMITS, UPLOAD_LIMITS } from "@/config/constants";
import { DiscountType, ProductStatus } from "@/generated/prisma/enums";
import {
  hsnSchema,
  idSchema,
  nullableText,
  optionalText,
  paginationQuerySchema,
  requiredText,
  searchQuerySchema,
  skuSchema,
  slugSchema,
} from "@/lib/validation/common";

import { validateProductPricing } from "./pricing.rules";
import {
  EDITABLE_PRODUCT_STATUSES,
  EDITABLE_VARIANT_STATUSES,
  GST_RATES_BPS,
  isAllowedGstRate,
  normalizeStringList,
  PRODUCT_LIMITS,
  PRODUCT_SORTS,
  PRODUCT_STOCK_FILTERS,
} from "./products.rules";

// ───────────── Building blocks ─────────────

/** Query-string values: "" means "not set". */
const blankToUndefined = (value: unknown) => (value === "" ? undefined : value);

/** List of short texts: entries trimmed, empty ones dropped, duplicates removed, then counted. */
function stringListSchema(options: { maxItems: number; maxLength: number; noun: string; lowercase?: boolean }) {
  const tooMany = `At most ${options.maxItems} ${options.noun}s are allowed.`;
  const item = z
    .string({ error: `Each ${options.noun} must be text.` })
    .trim()
    .max(options.maxLength, { error: `Each ${options.noun} must be at most ${options.maxLength} characters.` });
  return (
    z
      .array(item, { error: `The ${options.noun}s must be a list.` })
      // Generous raw cap (duplicates and blanks are removed below) that bounds the work done.
      .max(options.maxItems * 5, { error: tooMany })
      .transform((values) => normalizeStringList(values, { lowercase: options.lowercase }))
      .pipe(z.array(z.string()).max(options.maxItems, { error: tooMany }))
  );
}

/** Tags: trimmed, lower-cased, de-duplicated; at most 20 of at most 40 characters. */
export const tagsSchema = stringListSchema({
  maxItems: PRODUCT_LIMITS.maxTags,
  maxLength: PRODUCT_LIMITS.maxTagLength,
  noun: "tag",
  lowercase: true,
});

/** Occasions: trimmed, de-duplicated (case-insensitively); at most 10 of at most 40 characters. */
export const occasionsSchema = stringListSchema({
  maxItems: PRODUCT_LIMITS.maxOccasions,
  maxLength: PRODUCT_LIMITS.maxOccasionLength,
  noun: "occasion",
});

export const additionalSpecSchema = z.object({
  label: requiredText(PRODUCT_LIMITS.maxSpecLabelLength, "Specification name"),
  value: requiredText(PRODUCT_LIMITS.maxSpecValueLength, "Specification value"),
});

/** Flexible extra specifications: [{ label, value }], at most 30, labels unique (case-insensitive). */
export const additionalSpecsSchema = z
  .array(additionalSpecSchema, { error: "Additional specifications must be a list." })
  .max(PRODUCT_LIMITS.maxAdditionalSpecs, {
    error: `At most ${PRODUCT_LIMITS.maxAdditionalSpecs} additional specifications are allowed.`,
  })
  .superRefine((specs, ctx) => {
    const seen = new Set<string>();
    specs.forEach((spec, index) => {
      const identity = spec.label.toLowerCase();
      if (seen.has(identity)) {
        ctx.addIssue({ code: "custom", path: [index, "label"], message: "Each specification name must be unique." });
      }
      seen.add(identity);
    });
  });

function positiveInt(max: number, label: string) {
  return z
    .number({ error: `${label} must be a number.` })
    .int({ error: `${label} must be a whole number.` })
    .min(1, { error: `${label} must be greater than zero.` })
    .max(max, { error: `${label} must be at most ${max}.` });
}

/** Optional positive measurement; null clears it. */
function measurement(max: number, label: string) {
  return positiveInt(max, label).nullable().optional();
}

const openingStockSchema = z
  .number({ error: "Opening stock must be a number." })
  .int({ error: "Opening stock must be a whole number." })
  .min(0, { error: "Opening stock cannot be negative." })
  .max(PRODUCT_LIMITS.maxOpeningStock, { error: `Opening stock must be at most ${PRODUCT_LIMITS.maxOpeningStock}.` });

const lowStockThresholdSchema = z
  .number({ error: "Low-stock threshold must be a number." })
  .int({ error: "Low-stock threshold must be a whole number." })
  .min(0, { error: "Low-stock threshold cannot be negative." })
  .max(PRODUCT_LIMITS.maxLowStockThreshold, {
    error: `Low-stock threshold must be at most ${PRODUCT_LIMITS.maxLowStockThreshold}.`,
  })
  .nullable()
  .optional();

/** HSN code (4–8 digits); "" or null = none. `.optional()` last keeps the key optional in the output type. */
const hsnCodeSchema = z
  .string({ error: "HSN code must be text." })
  .trim()
  .nullable()
  .transform((value, ctx) => {
    if (value === null || value === "") return null;
    const parsed = hsnSchema.safeParse(value);
    if (!parsed.success) {
      ctx.addIssue({ code: "custom", message: "HSN code must be 4 to 8 digits." });
      return z.NEVER;
    }
    return parsed.data;
  })
  .optional();

// ───────────── Pricing ─────────────

function paiseField(label: string) {
  return z
    .number({ error: `${label} must be a number (paise).` })
    .int({ error: `${label} must be a whole number of paise.` });
}

const costPriceSchema = paiseField("Cost price").max(MONEY_LIMITS.maxUnitPrice, { error: "Cost price is too large." });
const mrpSchema = paiseField("MRP");
const sellingPriceSchema = paiseField("Selling price");
const discountTypeSchema = z.enum(DiscountType, { error: "Choose a discount type: NONE, PERCENTAGE or FIXED." });
const discountValueSchema = z
  .number({ error: "Discount must be a number." })
  .int({ error: "Discount must be a whole number (basis points or paise)." })
  .max(MONEY_LIMITS.maxUnitPrice, { error: "Discount is too large." });

/** GST rate in basis points: one of 0, 250, 500, 1200, 1800, 2800. */
export const taxRateBpsSchema = z
  .number({ error: "Tax rate must be a number (basis points)." })
  .int({ error: "Tax rate must be a whole number of basis points." })
  .refine(isAllowedGstRate, {
    error: `Choose a valid GST rate (basis points): ${GST_RATES_BPS.join(", ")}.`,
  });

type CorePricing = {
  costPrice: number;
  mrp: number;
  sellingPrice: number;
  discountType: DiscountType;
  discountValue: number;
};

function addPricingIssues(pricing: CorePricing, ctx: z.RefinementCtx) {
  for (const issue of validateProductPricing(pricing)) {
    ctx.addIssue({ code: "custom", path: [issue.field], message: issue.message });
  }
}

/**
 * Product pricing for creation. Rules (validateProductPricing): 0 < selling ≤ MRP, cost ≥ 0,
 * 0 < discount < selling, final price > 0, MRP ≤ ₹10,00,000.
 */
export const productPricingSchema = z
  .object({
    costPrice: costPriceSchema,
    mrp: mrpSchema,
    sellingPrice: sellingPriceSchema,
    discountType: discountTypeSchema.default("NONE"),
    /** Basis points for PERCENTAGE (10% = 1000), paise for FIXED, 0 for NONE. */
    discountValue: discountValueSchema.default(0),
    taxRateBps: taxRateBpsSchema.default(0),
    hsnCode: hsnCodeSchema,
  })
  .superRefine((pricing, ctx) => addPricingIssues(pricing, ctx));

/**
 * Partial pricing for PATCH. Complete core pricing is validated here; partial changes are merged
 * with the stored values and validated by the service.
 */
export const productPricingPatchSchema = z
  .object({
    costPrice: costPriceSchema.optional(),
    mrp: mrpSchema.optional(),
    sellingPrice: sellingPriceSchema.optional(),
    discountType: discountTypeSchema.optional(),
    discountValue: discountValueSchema.optional(),
    taxRateBps: taxRateBpsSchema.optional(),
    hsnCode: hsnCodeSchema,
  })
  .superRefine((pricing, ctx) => {
    const { costPrice, mrp, sellingPrice, discountType, discountValue } = pricing;
    if (
      costPrice !== undefined &&
      mrp !== undefined &&
      sellingPrice !== undefined &&
      discountType !== undefined &&
      discountValue !== undefined
    ) {
      addPricingIssues({ costPrice, mrp, sellingPrice, discountType, discountValue }, ctx);
    }
  });

// ───────────── Products ─────────────

const productStatusSchema = z.enum(EDITABLE_PRODUCT_STATUSES, {
  error: "Choose a status: DRAFT, ACTIVE or INACTIVE.",
});

/** Saree attributes and descriptive fields shared by create and update ("" or null clears a value). */
const productDetailFields = {
  shortDescription: nullableText(PRODUCT_LIMITS.maxShortDescriptionLength),
  description: nullableText(PRODUCT_LIMITS.maxDescriptionLength),
  fabric: nullableText(80),
  sareeType: nullableText(80),
  color: nullableText(60),
  pattern: nullableText(80),
  design: nullableText(120),
  weavingType: nullableText(80),
  borderType: nullableText(80),
  palluDesign: nullableText(120),
  workType: nullableText(120),
  /** Centimetres (5.5 m = 550). */
  sareeLengthCm: measurement(PRODUCT_LIMITS.maxSareeLengthCm, "Saree length (cm)"),
  sareeWidthCm: measurement(PRODUCT_LIMITS.maxSareeWidthCm, "Saree width (cm)"),
  blousePieceDetails: nullableText(PRODUCT_LIMITS.maxBlousePieceDetailsLength),
  washCare: nullableText(PRODUCT_LIMITS.maxWashCareLength),
  weightGrams: measurement(PRODUCT_LIMITS.maxWeightGrams, "Weight (grams)"),
  packageLengthCm: measurement(PRODUCT_LIMITS.maxPackageDimensionCm, "Package length (cm)"),
  packageWidthCm: measurement(PRODUCT_LIMITS.maxPackageDimensionCm, "Package width (cm)"),
  packageHeightCm: measurement(PRODUCT_LIMITS.maxPackageDimensionCm, "Package height (cm)"),
};

const productNameSchema = requiredText(PRODUCT_LIMITS.maxNameLength, "Product name");
const categoryIdSchema = z.uuid({ error: "Choose a category." });
const countryOfOriginSchema = requiredText(PRODUCT_LIMITS.maxCountryLength, "Country of origin");

/** POST /products */
export const createProductSchema = z.object({
  name: productNameSchema,
  sku: skuSchema,
  /** Generated from the name when omitted or "". */
  slug: z
    .string({ error: "Slug must be text." })
    .trim()
    .optional()
    .transform((value) => value || undefined)
    .pipe(slugSchema.optional()),
  categoryId: categoryIdSchema,
  tags: tagsSchema.default([]),
  occasions: occasionsSchema.default([]),
  hasBlousePiece: z.boolean({ error: "Blouse piece must be true or false." }).default(false),
  countryOfOrigin: countryOfOriginSchema.default("India"),
  additionalSpecs: additionalSpecsSchema.default([]),
  ...productDetailFields,
  pricing: productPricingSchema,
  status: productStatusSchema.default("DRAFT"),
  isFeatured: z.boolean({ error: "Featured must be true or false." }).default(false),
  /** Opening stock of the internal default variant. */
  openingStock: openingStockSchema.default(0),
  /** NULL = use the business default threshold. */
  lowStockThreshold: lowStockThresholdSchema,
});

/** PATCH /products/{id}: any subset of the create fields (no stock fields). `status` restores archived products. */
export const updateProductSchema = z.object({
  name: productNameSchema.optional(),
  sku: skuSchema.optional(),
  slug: slugSchema.optional(),
  categoryId: categoryIdSchema.optional(),
  tags: tagsSchema.optional(),
  occasions: occasionsSchema.optional(),
  hasBlousePiece: z.boolean({ error: "Blouse piece must be true or false." }).optional(),
  countryOfOrigin: countryOfOriginSchema.optional(),
  additionalSpecs: additionalSpecsSchema.optional(),
  ...productDetailFields,
  pricing: productPricingPatchSchema.optional(),
  status: productStatusSchema.optional(),
  isFeatured: z.boolean({ error: "Featured must be true or false." }).optional(),
});

export type ProductPricingInput = z.input<typeof productPricingSchema>;
export type ProductPricing = z.output<typeof productPricingSchema>;
export type ProductPricingPatch = z.output<typeof productPricingPatchSchema>;
export type AdditionalSpec = z.output<typeof additionalSpecSchema>;
export type CreateProductInput = z.input<typeof createProductSchema>;
export type CreateProduct = z.output<typeof createProductSchema>;
export type UpdateProductInput = z.input<typeof updateProductSchema>;
export type UpdateProduct = z.output<typeof updateProductSchema>;

// ───────────── Variants ─────────────

const variantNameSchema = requiredText(PRODUCT_LIMITS.maxVariantNameLength, "Variant name");
const variantStatusSchema = z.enum(EDITABLE_VARIANT_STATUSES, { error: "Choose a status: ACTIVE or INACTIVE." });
/** Variant overrides: null = inherit the product's price. */
const variantCostPriceSchema = paiseField("Cost price")
  .min(0, { error: "Cost price cannot be negative." })
  .max(MONEY_LIMITS.maxUnitPrice, { error: "Cost price is too large." })
  .nullable()
  .optional();
const variantSellingPriceSchema = paiseField("Selling price")
  .min(1, { error: "Selling price must be greater than zero." })
  .max(MONEY_LIMITS.maxUnitPrice, { error: "Selling price is too large." })
  .nullable()
  .optional();

/** POST /products/{id}/variants */
export const createVariantSchema = z
  .object({
    name: variantNameSchema,
    sku: skuSchema,
    color: nullableText(60),
    pattern: nullableText(80),
    design: nullableText(120),
    costPrice: variantCostPriceSchema,
    sellingPrice: variantSellingPriceSchema,
    status: variantStatusSchema.default("ACTIVE"),
    openingStock: openingStockSchema.default(0),
    lowStockThreshold: lowStockThresholdSchema,
    /**
     * Required when the product still uses its internal default variant: the existing stock becomes a
     * regular variant with this name (e.g. "Red").
     */
    defaultVariantName: nullableText(PRODUCT_LIMITS.maxVariantNameLength),
  })
  .superRefine((variant, ctx) => {
    if (variant.defaultVariantName && variant.defaultVariantName.toLowerCase() === variant.name.toLowerCase()) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultVariantName"],
        message: "Use a different name for the existing stock than for the new variant.",
      });
    }
  });

/** PATCH /products/{id}/variants/{variantId}: variant fields only (stock is managed by inventory). */
export const updateVariantSchema = z.object({
  name: variantNameSchema.optional(),
  sku: skuSchema.optional(),
  color: nullableText(60),
  pattern: nullableText(80),
  design: nullableText(120),
  costPrice: variantCostPriceSchema,
  sellingPrice: variantSellingPriceSchema,
  /** ACTIVE/INACTIVE; also restores an archived variant. */
  status: variantStatusSchema.optional(),
});

export type CreateVariantInput = z.input<typeof createVariantSchema>;
export type CreateVariant = z.output<typeof createVariantSchema>;
export type UpdateVariantInput = z.input<typeof updateVariantSchema>;
export type UpdateVariant = z.output<typeof updateVariantSchema>;

// ───────────── Images ─────────────

/** Storage key returned by POST /uploads (purpose "product"); checked against storage by the service. */
const imageKeySchema = z
  .string({ error: "Image key is required." })
  .trim()
  .min(1, { error: "Image key is required." })
  .max(512, { error: "Image key is too long." });

/** Optional metadata echoed from the upload response (read from the stored file when omitted). */
const imageMetadataFields = {
  width: positiveInt(UPLOAD_LIMITS.maxImageDimension, "Image width").optional(),
  height: positiveInt(UPLOAD_LIMITS.maxImageDimension, "Image height").optional(),
  sizeBytes: positiveInt(UPLOAD_LIMITS.maxImageBytes, "Image size").optional(),
};

/** POST /products/{id}/images */
export const addProductImageSchema = z.object({
  key: imageKeySchema,
  /** Defaults to the product name when omitted. */
  altText: optionalText(PRODUCT_LIMITS.maxAltTextLength),
  /** Optional: image specific to one variant of the product. */
  variantId: idSchema.nullable().optional(),
  ...imageMetadataFields,
});

/** PATCH /products/{id}/images/{imageId}: a new `key` replaces the file (old files are deleted). */
export const updateProductImageSchema = z.object({
  altText: optionalText(PRODUCT_LIMITS.maxAltTextLength),
  /** null detaches the image from its variant. */
  variantId: idSchema.nullable().optional(),
  key: imageKeySchema.optional(),
  ...imageMetadataFields,
});

/** PUT /products/{id}/images/order: every image id of the product, in the new order (first = primary). */
export const reorderProductImagesSchema = z.object({
  imageIds: z
    .array(idSchema, { error: "imageIds must be a list of image ids." })
    .max(UPLOAD_LIMITS.maxImagesPerProduct, {
      error: `A product has at most ${UPLOAD_LIMITS.maxImagesPerProduct} images.`,
    })
    .refine((ids) => new Set(ids).size === ids.length, { error: "Each image may appear only once." }),
});

export type AddProductImageInput = z.input<typeof addProductImageSchema>;
export type AddProductImage = z.output<typeof addProductImageSchema>;
export type UpdateProductImageInput = z.input<typeof updateProductImageSchema>;
export type UpdateProductImage = z.output<typeof updateProductImageSchema>;
export type ReorderProductImages = z.output<typeof reorderProductImagesSchema>;

// ───────────── Queries & params ─────────────

/** GET /products */
export const listProductsQuerySchema = paginationQuerySchema.extend({
  /** Product name, SKU, product code or any variant SKU. */
  search: searchQuerySchema,
  categoryId: z.preprocess(blankToUndefined, idSchema.optional()),
  /** Default: every status except ARCHIVED. */
  status: z.preprocess(blankToUndefined, z.enum(ProductStatus, { error: "Unknown product status." }).optional()),
  stock: z.preprocess(blankToUndefined, z.enum(PRODUCT_STOCK_FILTERS, { error: "Unknown stock filter." }).optional()),
  sort: z.preprocess(blankToUndefined, z.enum(PRODUCT_SORTS, { error: "Unknown sort order." }).default("created_desc")),
});

/** GET /products/variants (order form picker). */
export const searchSellableVariantsQuerySchema = z.object({
  search: searchQuerySchema,
  limit: z.preprocess(
    blankToUndefined,
    z.coerce
      .number({ error: "limit must be a number." })
      .int({ error: "limit must be a whole number." })
      .min(1, { error: "limit must be at least 1." })
      .max(PRODUCT_LIMITS.maxSellableSearchResults, {
        error: `limit must be at most ${PRODUCT_LIMITS.maxSellableSearchResults}.`,
      })
      .default(10),
  ),
});

export type ListProductsQueryInput = z.input<typeof listProductsQuerySchema>;
export type ListProductsQuery = z.output<typeof listProductsQuerySchema>;
export type SearchSellableVariantsQuery = z.output<typeof searchSellableVariantsQuerySchema>;

/** Route params: /products/{id} */
export const productParamsSchema = z.object({ id: idSchema });
/** Route params: /products/{id}/variants/{variantId} */
export const variantParamsSchema = z.object({ id: idSchema, variantId: idSchema });
/** Route params: /products/{id}/images/{imageId} */
export const imageParamsSchema = z.object({ id: idSchema, imageId: idSchema });
