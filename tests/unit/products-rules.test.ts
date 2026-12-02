import { describe, expect, it } from "vitest";

import {
  computeFinalPrice,
  discountAmount,
  resolveVariantPricing,
  validatePricing,
  validateProductPricing,
} from "@/modules/products/pricing.rules";
import {
  affectsVariantPricing,
  effectiveLowStockThreshold,
  escapeLikePattern,
  GST_RATES_BPS,
  isAllowedGstRate,
  isExactPermutation,
  mergePricing,
  normalizeStringList,
  productActivationBlocker,
  stockLevel,
  variantArchiveBlocker,
  variantPricingFieldIssues,
} from "@/modules/products/products.rules";

const basePricing = {
  costPrice: 80_000,
  mrp: 200_000,
  sellingPrice: 150_000,
  discountType: "NONE" as const,
  discountValue: 0,
};
const product = { ...basePricing, taxRateBps: 500 };

describe("discount calculations", () => {
  it("rounds percentage discounts half up in integer paise", () => {
    // 1,499.50 × 12.5% = 187.4375 → 187.44
    expect(discountAmount(149_950, "PERCENTAGE", 1250)).toBe(18_744);
    expect(computeFinalPrice(149_950, "PERCENTAGE", 1250)).toBe(131_206);
    // 999.99 × 33.33% = 333.296667 → 333.30
    expect(discountAmount(99_999, "PERCENTAGE", 3333)).toBe(33_330);
    expect(computeFinalPrice(99_999, "PERCENTAGE", 3333)).toBe(66_669);
  });

  it("applies fixed and no discounts exactly", () => {
    expect(computeFinalPrice(150_000, "FIXED", 25_050)).toBe(124_950);
    expect(computeFinalPrice(150_000, "NONE", 0)).toBe(150_000);
    expect(discountAmount(150_000, "NONE", 0)).toBe(0);
  });

  it("resolves variant overrides with the product discount on top", () => {
    const discounted = { ...product, discountType: "PERCENTAGE" as const, discountValue: 1000 };
    expect(resolveVariantPricing(discounted, { costPrice: null, sellingPrice: null })).toEqual({
      costPrice: 80_000,
      mrp: 200_000,
      sellingPrice: 150_000,
      discountPerUnit: 15_000,
      finalPrice: 135_000,
      taxRateBps: 500,
    });
    expect(resolveVariantPricing(discounted, { costPrice: 90_000, sellingPrice: 180_000 })).toMatchObject({
      costPrice: 90_000,
      sellingPrice: 180_000,
      discountPerUnit: 18_000,
      finalPrice: 162_000,
    });
  });
});

describe("validateProductPricing", () => {
  const tooSmall =
    "The discount is too small to lower the price by at least ₹0.01. Increase it or remove the discount.";

  it("adds the 'discount must lower the price' rule to validatePricing", () => {
    // ₹40 × 0.01% = 0.4 paise → rounds to 0: a discount that changes nothing.
    const zero = {
      ...basePricing,
      mrp: 4_000,
      sellingPrice: 4_000,
      discountType: "PERCENTAGE" as const,
      discountValue: 1,
    };
    expect(validatePricing(zero)).toEqual([]);
    expect(validateProductPricing(zero)).toEqual([{ field: "discountValue", message: tooSmall }]);
    // ₹50 × 0.01% = 0.5 paise → rounds half up to 1 paisa.
    expect(validateProductPricing({ ...zero, mrp: 5_000, sellingPrice: 5_000 })).toEqual([]);
  });

  it("matches validatePricing otherwise", () => {
    const cases = [
      basePricing,
      { ...basePricing, discountType: "FIXED" as const, discountValue: 150_000 },
      { ...basePricing, sellingPrice: 250_000 },
      { ...basePricing, discountType: "PERCENTAGE" as const, discountValue: 1250 },
    ];
    for (const pricing of cases) expect(validateProductPricing(pricing)).toEqual(validatePricing(pricing));
  });

  it("is what mergePricing applies to partial updates", () => {
    const current = { ...basePricing, mrp: 4_000, sellingPrice: 4_000 };
    expect(mergePricing(current, { discountType: "PERCENTAGE", discountValue: 1 }).issues).toEqual([
      { field: "discountValue", message: tooSmall },
    ]);
  });
});

describe("GST rates", () => {
  it("allows only the configured slabs", () => {
    expect(GST_RATES_BPS).toEqual([0, 250, 500, 1200, 1800, 2800]);
    for (const rate of GST_RATES_BPS) expect(isAllowedGstRate(rate)).toBe(true);
    expect(isAllowedGstRate(300)).toBe(false);
    expect(isAllowedGstRate(4000)).toBe(false);
    expect(isAllowedGstRate(-500)).toBe(false);
  });
});

describe("normalizeStringList", () => {
  it("trims, drops blanks and removes case-insensitive duplicates", () => {
    expect(normalizeStringList([" Wedding ", "wedding", "", "  ", "Festive", "FESTIVE"])).toEqual([
      "Wedding",
      "Festive",
    ]);
  });

  it("lower-cases when asked", () => {
    expect(normalizeStringList([" Silk ", "SILK", "Banarasi"], { lowercase: true })).toEqual(["silk", "banarasi"]);
  });
});

describe("mergePricing", () => {
  it("keeps current values for omitted fields", () => {
    const result = mergePricing(basePricing, { mrp: 210_000 });
    expect(result.issues).toEqual([]);
    expect(result.pricing).toEqual({ ...basePricing, mrp: 210_000 });
  });

  it("resets the value when switching to no discount", () => {
    const current = { ...basePricing, discountType: "PERCENTAGE" as const, discountValue: 1000 };
    const result = mergePricing(current, { discountType: "NONE" });
    expect(result.issues).toEqual([]);
    expect(result.pricing).toMatchObject({ discountType: "NONE", discountValue: 0 });
  });

  it("requires a new value when switching between discount kinds", () => {
    const current = { ...basePricing, discountType: "PERCENTAGE" as const, discountValue: 1000 };
    const result = mergePricing(current, { discountType: "FIXED" });
    expect(result.issues).toEqual([
      { field: "discountValue", message: "Enter the discount value for the new discount type." },
    ]);
    expect(mergePricing(current, { discountType: "FIXED", discountValue: 20_000 }).issues).toEqual([]);
  });

  it("validates the merged pricing", () => {
    const tooHigh = mergePricing(basePricing, { sellingPrice: 250_000 });
    expect(tooHigh.issues.map((issue) => issue.field)).toEqual(["sellingPrice"]);
    const mrpBelowSelling = mergePricing(basePricing, { mrp: 100_000 });
    expect(mrpBelowSelling.issues.map((issue) => issue.field)).toContain("sellingPrice");
    const fixedTooLarge = mergePricing(basePricing, { discountType: "FIXED", discountValue: 150_000 });
    expect(fixedTooLarge.issues.map((issue) => issue.field)).toEqual(["discountValue"]);
  });

  it("matches validatePricing for complete input", () => {
    const pricing = { ...basePricing, discountType: "PERCENTAGE" as const, discountValue: 9_999 };
    expect(mergePricing(basePricing, pricing).issues).toEqual(validatePricing(pricing));
  });
});

describe("affectsVariantPricing", () => {
  it("ignores cost-only changes", () => {
    expect(affectsVariantPricing(basePricing, { ...basePricing, costPrice: 1 })).toBe(false);
    expect(affectsVariantPricing(basePricing, { ...basePricing, mrp: 190_000 })).toBe(true);
    expect(affectsVariantPricing(basePricing, { ...basePricing, discountType: "FIXED", discountValue: 100 })).toBe(
      true,
    );
  });
});

describe("variantPricingFieldIssues", () => {
  it("accepts inheriting and valid overrides", () => {
    expect(variantPricingFieldIssues(product, { costPrice: null, sellingPrice: null })).toEqual([]);
    expect(variantPricingFieldIssues(product, { costPrice: 0, sellingPrice: 200_000 })).toEqual([]);
  });

  it("maps each problem to the override at fault", () => {
    expect(variantPricingFieldIssues(product, { costPrice: -1, sellingPrice: null })).toEqual([
      { field: "costPrice", message: "Variant cost price cannot be negative." },
    ]);
    expect(variantPricingFieldIssues(product, { costPrice: null, sellingPrice: 200_001 })[0]?.field).toBe(
      "sellingPrice",
    );
    const fixed = { ...product, discountType: "FIXED" as const, discountValue: 50_000 };
    expect(variantPricingFieldIssues(fixed, { costPrice: null, sellingPrice: 50_000 })).toEqual([
      { field: "sellingPrice", message: "The product's fixed discount must be less than the variant's selling price." },
    ]);
  });
});

describe("status guards", () => {
  it("blocks activation without an active variant or with an archived category", () => {
    expect(productActivationBlocker({ categoryStatus: "ACTIVE", activeVariantCount: 1 })).toBeNull();
    expect(productActivationBlocker({ categoryStatus: "INACTIVE", activeVariantCount: 2 })).toBeNull();
    expect(productActivationBlocker({ categoryStatus: "ARCHIVED", activeVariantCount: 1 })).toMatch(
      /category is archived/,
    );
    expect(productActivationBlocker({ categoryStatus: "ACTIVE", activeVariantCount: 0 })).toMatch(
      /at least one active variant/,
    );
  });

  it("guards variant archiving", () => {
    const base = {
      isDefault: false,
      productStatus: "ACTIVE",
      variantStatus: "ACTIVE",
      otherActiveVariantCount: 1,
      reservedQuantity: 0,
    };
    expect(variantArchiveBlocker(base)).toBeNull();
    expect(variantArchiveBlocker({ ...base, isDefault: true })).toMatch(/default variant cannot be archived/);
    expect(variantArchiveBlocker({ ...base, otherActiveVariantCount: 0 })).toMatch(/last active variant/);
    // The last active variant of a draft/inactive product may be archived.
    expect(variantArchiveBlocker({ ...base, otherActiveVariantCount: 0, productStatus: "DRAFT" })).toBeNull();
    // An inactive variant is never "the last active" one.
    expect(variantArchiveBlocker({ ...base, otherActiveVariantCount: 0, variantStatus: "INACTIVE" })).toBeNull();
    expect(variantArchiveBlocker({ ...base, reservedQuantity: 2 })).toMatch(/2 unit\(s\).*reserved/);
  });
});

describe("stock levels", () => {
  it("classifies available stock against the effective threshold", () => {
    expect(effectiveLowStockThreshold(null, 5)).toBe(5);
    expect(effectiveLowStockThreshold(0, 5)).toBe(0);
    expect(stockLevel(0, 5)).toBe("out_of_stock");
    expect(stockLevel(1, 5)).toBe("low_stock");
    expect(stockLevel(5, 5)).toBe("low_stock");
    expect(stockLevel(6, 5)).toBe("in_stock");
    expect(stockLevel(1, 0)).toBe("in_stock");
  });
});

describe("helpers", () => {
  it("detects exact permutations", () => {
    expect(isExactPermutation(["a", "b", "c"], ["c", "a", "b"])).toBe(true);
    expect(isExactPermutation([], [])).toBe(true);
    expect(isExactPermutation(["a", "b"], ["a"])).toBe(false);
    expect(isExactPermutation(["a", "b"], ["a", "a"])).toBe(false);
    expect(isExactPermutation(["a", "b"], ["a", "c"])).toBe(false);
    expect(isExactPermutation(["a", "b"], ["a", "b", "b"])).toBe(false);
  });

  it("escapes LIKE wildcards", () => {
    expect(escapeLikePattern("50%_off\\x")).toBe("50\\%\\_off\\\\x");
    expect(escapeLikePattern("silk")).toBe("silk");
  });
});
