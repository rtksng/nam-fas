/**
 * Product pricing rules (pure, client-safe). All values are integer paise; percentage discounts are
 * basis points. Prices are GST-inclusive.
 */
import { MONEY_LIMITS } from "@/config/constants";
import { applyBps, BPS_DENOMINATOR } from "@/lib/money";

export type DiscountKind = "NONE" | "PERCENTAGE" | "FIXED";

export interface PricingInput {
  costPrice: number;
  mrp: number;
  sellingPrice: number;
  discountType: DiscountKind;
  /** bps for PERCENTAGE, paise for FIXED, 0 for NONE */
  discountValue: number;
}

export interface PricingIssue {
  field: "costPrice" | "mrp" | "sellingPrice" | "discountType" | "discountValue";
  message: string;
}

/** Discount amount per unit for a given selling price. */
export function discountAmount(sellingPrice: number, discountType: DiscountKind, discountValue: number): number {
  switch (discountType) {
    case "NONE":
      return 0;
    case "PERCENTAGE":
      return applyBps(sellingPrice, discountValue);
    case "FIXED":
      return discountValue;
  }
}

/** Final selling price after the product discount. */
export function computeFinalPrice(sellingPrice: number, discountType: DiscountKind, discountValue: number): number {
  return sellingPrice - discountAmount(sellingPrice, discountType, discountValue);
}

function isPaise(value: number): boolean {
  return Number.isSafeInteger(value);
}

/** Validates product-level pricing. Returns an empty array when valid. */
export function validatePricing(input: PricingInput): PricingIssue[] {
  const issues: PricingIssue[] = [];
  const { costPrice, mrp, sellingPrice, discountType, discountValue } = input;

  if (!isPaise(costPrice) || costPrice < 0)
    issues.push({ field: "costPrice", message: "Cost price cannot be negative." });
  if (!isPaise(mrp) || mrp <= 0) issues.push({ field: "mrp", message: "MRP must be greater than zero." });
  if (!isPaise(sellingPrice) || sellingPrice <= 0) {
    issues.push({ field: "sellingPrice", message: "Selling price must be greater than zero." });
  }
  if (mrp > MONEY_LIMITS.maxUnitPrice) issues.push({ field: "mrp", message: "MRP is too large." });
  if (isPaise(mrp) && isPaise(sellingPrice) && sellingPrice > mrp) {
    issues.push({ field: "sellingPrice", message: "Selling price cannot exceed the MRP." });
  }
  if (!isPaise(discountValue) || discountValue < 0) {
    issues.push({ field: "discountValue", message: "Discount cannot be negative." });
    return issues;
  }
  if (discountType === "NONE" && discountValue !== 0) {
    issues.push({ field: "discountValue", message: "Discount value must be 0 when there is no discount." });
  }
  if (discountType === "PERCENTAGE" && (discountValue <= 0 || discountValue >= BPS_DENOMINATOR)) {
    issues.push({ field: "discountValue", message: "Percentage discount must be greater than 0% and less than 100%." });
  }
  if (discountType === "FIXED" && discountValue <= 0) {
    issues.push({ field: "discountValue", message: "Fixed discount must be greater than zero." });
  }
  if (discountType === "FIXED" && isPaise(sellingPrice) && discountValue >= sellingPrice) {
    issues.push({ field: "discountValue", message: "Fixed discount must be less than the selling price." });
  }
  if (issues.length === 0 && computeFinalPrice(sellingPrice, discountType, discountValue) <= 0) {
    issues.push({ field: "discountValue", message: "The final price must be greater than zero." });
  }
  return issues;
}

/**
 * Pricing rules for a product's own price (create/update): `validatePricing` plus "a discount must
 * actually lower the price" (0 < discount < selling price). A percentage so small that it rounds to
 * 0 paise is rejected. Returns an empty array when valid.
 */
export function validateProductPricing(input: PricingInput): PricingIssue[] {
  const issues = validatePricing(input);
  if (
    issues.length === 0 &&
    input.discountType === "PERCENTAGE" &&
    discountAmount(input.sellingPrice, input.discountType, input.discountValue) === 0
  ) {
    issues.push({
      field: "discountValue",
      message: "The discount is too small to lower the price by at least ₹0.01. Increase it or remove the discount.",
    });
  }
  return issues;
}

export interface ProductPricingFields extends PricingInput {
  taxRateBps: number;
}

export interface VariantPricingFields {
  /** NULL/undefined = inherit product cost */
  costPrice: number | null | undefined;
  /** NULL/undefined = inherit product selling price */
  sellingPrice: number | null | undefined;
}

export interface ResolvedPricing {
  costPrice: number;
  mrp: number;
  sellingPrice: number;
  discountPerUnit: number;
  finalPrice: number;
  taxRateBps: number;
}

/** Effective prices of a variant (variant overrides fall back to the product's values). */
export function resolveVariantPricing(product: ProductPricingFields, variant: VariantPricingFields): ResolvedPricing {
  const sellingPrice = variant.sellingPrice ?? product.sellingPrice;
  const costPrice = variant.costPrice ?? product.costPrice;
  const discountPerUnit = discountAmount(sellingPrice, product.discountType, product.discountValue);
  return {
    costPrice,
    mrp: product.mrp,
    sellingPrice,
    discountPerUnit,
    finalPrice: sellingPrice - discountPerUnit,
    taxRateBps: product.taxRateBps,
  };
}

/** Validates a variant's overrides against its product (selling ≤ MRP, discount leaves a positive price). */
export function validateVariantPricing(product: ProductPricingFields, variant: VariantPricingFields): string[] {
  const issues: string[] = [];
  if (
    variant.costPrice !== null &&
    variant.costPrice !== undefined &&
    (!isPaise(variant.costPrice) || variant.costPrice < 0)
  ) {
    issues.push("Variant cost price cannot be negative.");
  }
  if (variant.sellingPrice !== null && variant.sellingPrice !== undefined) {
    if (!isPaise(variant.sellingPrice) || variant.sellingPrice <= 0)
      issues.push("Variant selling price must be greater than zero.");
    else if (variant.sellingPrice > product.mrp) issues.push("Variant selling price cannot exceed the product MRP.");
  }
  if (issues.length === 0) {
    const resolved = resolveVariantPricing(product, variant);
    if (product.discountType === "FIXED" && product.discountValue >= resolved.sellingPrice) {
      issues.push("The product's fixed discount must be less than the variant's selling price.");
    } else if (resolved.finalPrice <= 0) {
      issues.push("The variant's final price must be greater than zero.");
    }
  }
  return issues;
}
