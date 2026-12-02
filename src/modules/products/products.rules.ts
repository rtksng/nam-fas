/**
 * Product catalogue rules (pure, client-safe): limits, list options, pricing merges for partial
 * updates, variant/activation guards and small helpers shared by schemas, services and the UI.
 * Money is integer paise; percentages and tax rates are basis points.
 */
import {
  type DiscountKind,
  type PricingInput,
  type PricingIssue,
  type ProductPricingFields,
  validateProductPricing,
  validateVariantPricing,
  type VariantPricingFields,
} from "./pricing.rules";

/** GST rates (basis points) a product may carry: 0%, 2.5%, 5%, 12%, 18%, 28%. */
export const GST_RATES_BPS = [0, 250, 500, 1200, 1800, 2800] as const;
export type GstRateBps = (typeof GST_RATES_BPS)[number];

/** True when `bps` is one of the allowed GST rates. */
export function isAllowedGstRate(bps: number): bps is GstRateBps {
  return (GST_RATES_BPS as readonly number[]).includes(bps);
}

export const PRODUCT_SORTS = ["created_desc", "created_asc", "price_asc", "price_desc", "name_asc"] as const;
export type ProductSort = (typeof PRODUCT_SORTS)[number];

export const PRODUCT_STOCK_FILTERS = ["in_stock", "low_stock", "out_of_stock"] as const;
export type ProductStockFilter = (typeof PRODUCT_STOCK_FILTERS)[number];

/** Statuses a product can be created with or moved to through PATCH (archiving has its own endpoint). */
export const EDITABLE_PRODUCT_STATUSES = ["DRAFT", "ACTIVE", "INACTIVE"] as const;
export type EditableProductStatus = (typeof EDITABLE_PRODUCT_STATUSES)[number];

/** Statuses a variant can be created with or moved to through PATCH. */
export const EDITABLE_VARIANT_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type EditableVariantStatus = (typeof EDITABLE_VARIANT_STATUSES)[number];

/** Field limits (mirror the database column sizes). */
export const PRODUCT_LIMITS = {
  maxNameLength: 200,
  maxShortDescriptionLength: 500,
  maxDescriptionLength: 20_000,
  maxTags: 20,
  maxTagLength: 40,
  maxOccasions: 10,
  maxOccasionLength: 40,
  maxAdditionalSpecs: 30,
  maxSpecLabelLength: 60,
  maxSpecValueLength: 300,
  maxBlousePieceDetailsLength: 300,
  maxWashCareLength: 2_000,
  maxCountryLength: 60,
  maxSareeLengthCm: 2_000,
  maxSareeWidthCm: 500,
  maxWeightGrams: 100_000,
  maxPackageDimensionCm: 1_000,
  maxOpeningStock: 100_000,
  maxLowStockThreshold: 100_000,
  maxVariantNameLength: 120,
  maxAltTextLength: 250,
  maxSellableSearchResults: 20,
} as const;

/** Name of the internal default variant of single-SKU products. */
export const DEFAULT_VARIANT_NAME = "Default";
/** Prefix of the human-readable product code (PRD-00042). */
export const PRODUCT_CODE_PREFIX = "PRD-";
/** number_sequences key used for product codes. */
export const PRODUCT_CODE_SEQUENCE = "product";
/** Used when the business settings row does not exist yet (matches the column default). */
export const FALLBACK_LOW_STOCK_THRESHOLD = 5;

/**
 * Trims every entry, optionally lower-cases it, drops empty entries and removes case-insensitive
 * duplicates (the first spelling wins). Used for tags and occasions.
 */
export function normalizeStringList(values: readonly string[], options: { lowercase?: boolean } = {}): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of values) {
    const trimmed = raw.trim();
    const value = options.lowercase ? trimmed.toLowerCase() : trimmed;
    if (!value) continue;
    const identity = value.toLowerCase();
    if (seen.has(identity)) continue;
    seen.add(identity);
    result.push(value);
  }
  return result;
}

/** Partial pricing update (PATCH). Undefined = keep the current value. */
export interface PricingPatch {
  costPrice?: number;
  mrp?: number;
  sellingPrice?: number;
  discountType?: DiscountKind;
  discountValue?: number;
}

/**
 * Merges a partial pricing update into the current pricing and validates the result
 * (validateProductPricing). Switching the discount type without a new value resets it to 0 for NONE and is rejected for the
 * other types (a percentage in basis points is not a valid fixed amount, and vice versa).
 */
export function mergePricing(
  current: PricingInput,
  patch: PricingPatch,
): { pricing: PricingInput; issues: PricingIssue[] } {
  const discountType = patch.discountType ?? current.discountType;
  const typeChanged = discountType !== current.discountType;
  let discountValue = patch.discountValue ?? current.discountValue;
  const issues: PricingIssue[] = [];
  if (typeChanged && patch.discountValue === undefined) {
    if (discountType === "NONE") {
      discountValue = 0;
    } else {
      issues.push({ field: "discountValue", message: "Enter the discount value for the new discount type." });
    }
  }
  const pricing: PricingInput = {
    costPrice: patch.costPrice ?? current.costPrice,
    mrp: patch.mrp ?? current.mrp,
    sellingPrice: patch.sellingPrice ?? current.sellingPrice,
    discountType,
    discountValue,
  };
  return { pricing, issues: issues.length > 0 ? issues : validateProductPricing(pricing) };
}

/** True when the merged pricing differs from the current one in a way that affects variant prices. */
export function affectsVariantPricing(before: PricingInput, after: PricingInput): boolean {
  return (
    before.mrp !== after.mrp ||
    before.sellingPrice !== after.sellingPrice ||
    before.discountType !== after.discountType ||
    before.discountValue !== after.discountValue
  );
}

export interface VariantPricingIssue {
  field: "costPrice" | "sellingPrice";
  message: string;
}

/** Variant price overrides validated against the product, mapped to the override field at fault. */
export function variantPricingFieldIssues(
  product: ProductPricingFields,
  variant: VariantPricingFields,
): VariantPricingIssue[] {
  return validateVariantPricing(product, variant).map((message) => ({
    field: /cost price/i.test(message) ? "costPrice" : "sellingPrice",
    message,
  }));
}

/** Reason a product cannot become ACTIVE, or null when it can. */
export function productActivationBlocker(input: { categoryStatus: string; activeVariantCount: number }): string | null {
  if (input.categoryStatus === "ARCHIVED") {
    return "The product's category is archived. Move the product to another category or restore the category first.";
  }
  if (input.activeVariantCount < 1) {
    return "An active product needs at least one active variant. Activate a variant first.";
  }
  return null;
}

/** Reason a variant cannot be archived, or null when it can. */
export function variantArchiveBlocker(input: {
  isDefault: boolean;
  productStatus: string;
  variantStatus: string;
  otherActiveVariantCount: number;
  reservedQuantity: number;
}): string | null {
  if (input.isDefault) {
    return "The product's internal default variant cannot be archived. Archive the product instead.";
  }
  if (input.productStatus === "ACTIVE" && input.variantStatus === "ACTIVE" && input.otherActiveVariantCount < 1) {
    return "This is the last active variant of an active product. Activate another variant or deactivate the product first.";
  }
  if (input.reservedQuantity > 0) {
    return `${input.reservedQuantity} unit(s) of this variant are reserved for confirmed orders. Ship or cancel those orders before archiving it.`;
  }
  return null;
}

export type StockLevel = "in_stock" | "low_stock" | "out_of_stock";

/** The variant's own threshold, or the business default when it has none. */
export function effectiveLowStockThreshold(threshold: number | null | undefined, defaultThreshold: number): number {
  return threshold ?? defaultThreshold;
}

/** Out of stock: available = 0; low stock: 0 < available ≤ threshold; otherwise in stock. */
export function stockLevel(available: number, threshold: number): StockLevel {
  if (available <= 0) return "out_of_stock";
  if (available <= threshold) return "low_stock";
  return "in_stock";
}

/** True when `candidate` contains exactly the ids of `expected`, each once, in any order. */
export function isExactPermutation(expected: readonly string[], candidate: readonly string[]): boolean {
  if (expected.length !== candidate.length) return false;
  const remaining = new Set(expected);
  if (remaining.size !== expected.length) return false;
  for (const id of candidate) {
    if (!remaining.delete(id)) return false;
  }
  return remaining.size === 0;
}

/** Escapes LIKE/ILIKE wildcards so user input is matched literally (shared implementation). */
export { escapeLikePattern } from "@/lib/like-pattern";
