import { describe, expect, it } from "vitest";

import {
  addChips,
  applyImageOrder,
  checkImageFile,
  chipFeedback,
  computePricingPreview,
  computeVariantPricePreview,
  firstErrorMessage,
  formatCount,
  formatFileSize,
  joinParts,
  listRowStockLevel,
  moveItem,
  pickAllowed,
  sanitizeListQuery,
  splitChipText,
  stockLevelFromVariants,
  uploadErrorMessage,
} from "@/app/(admin)/admin/products/_components/catalog-utils";
import { ApiError } from "@/lib/http/client";
import type { ProductImageDto, ProductVariantDto } from "@/modules/products/products.types";

const UUID = "0f8b6a52-3d2c-4c1e-9a7b-2f4d6e8a1b3c";

describe("formatting helpers", () => {
  it("formats counts with Indian grouping and file sizes in plain units", () => {
    expect(formatCount(1234567)).toBe("12,34,567");
    expect(formatFileSize(512)).toBe("512 bytes");
    expect(formatFileSize(640 * 1024)).toBe("640 KB");
    expect(formatFileSize(2.5 * 1024 * 1024)).toBe("2.5 MB");
    expect(formatFileSize(3 * 1024 * 1024)).toBe("3 MB");
  });

  it("joins only the non-empty parts", () => {
    expect(joinParts(["Red", null, " ", "Paisley", undefined])).toBe("Red · Paisley");
    expect(joinParts([null, ""])).toBe("");
  });
});

describe("list query sanitising", () => {
  const rules = { status: ["DRAFT", "ACTIVE"], sort: ["created_desc", "name_asc"], categoryId: "uuid" } as const;

  it("keeps valid values and drops the ones the API would reject", () => {
    expect(
      sanitizeListQuery({ page: 2, pageSize: 20, status: "ACTIVE", sort: "name_asc", categoryId: UUID }, rules),
    ).toEqual({ page: 2, pageSize: 20, status: "ACTIVE", sort: "name_asc", categoryId: UUID });
    expect(
      sanitizeListQuery(
        { page: 1, pageSize: 20, status: "FOO", sort: "price", categoryId: "not-an-id", search: "silk" },
        rules,
      ),
    ).toEqual({ page: 1, pageSize: 20, search: "silk" });
  });

  it("narrows URL values to allowed options", () => {
    expect(pickAllowed("ACTIVE", ["ACTIVE", "DRAFT"] as const)).toBe("ACTIVE");
    expect(pickAllowed("active", ["ACTIVE", "DRAFT"] as const)).toBeUndefined();
    expect(pickAllowed(undefined, ["ACTIVE"] as const)).toBeUndefined();
  });
});

describe("stock levels", () => {
  it("judges list rows against the shop threshold, and trusts the low-stock filter", () => {
    expect(listRowStockLevel({ available: 0 }, 5)).toBe("out_of_stock");
    expect(listRowStockLevel({ available: 5 }, 5)).toBe("low_stock");
    expect(listRowStockLevel({ available: 6 }, 5)).toBe("in_stock");
    // Under the server's low-stock filter every row is low (variant thresholds may be higher).
    expect(listRowStockLevel({ available: 40 }, 5, "low_stock")).toBe("low_stock");
    expect(listRowStockLevel({ available: 0 }, 5, "low_stock")).toBe("out_of_stock");
  });

  const variant = (
    status: ProductVariantDto["status"],
    available: number,
    level: "in_stock" | "low_stock" | "out_of_stock",
  ): Pick<ProductVariantDto, "status" | "inventory"> => ({
    status,
    inventory: {
      physical: available,
      reserved: 0,
      available,
      damaged: 0,
      lowStockThreshold: null,
      effectiveLowStockThreshold: 5,
      stockLevel: level,
    },
  });

  it("derives a product level from its variants like the list filters", () => {
    expect(stockLevelFromVariants([variant("ACTIVE", 10, "in_stock"), variant("ACTIVE", 2, "low_stock")])).toBe(
      "low_stock",
    );
    expect(stockLevelFromVariants([variant("ACTIVE", 10, "in_stock"), variant("INACTIVE", 2, "low_stock")])).toBe(
      "in_stock",
    );
    expect(stockLevelFromVariants([variant("ACTIVE", 0, "out_of_stock"), variant("ARCHIVED", 9, "in_stock")])).toBe(
      "out_of_stock",
    );
    expect(stockLevelFromVariants([{ status: "ACTIVE", inventory: null }])).toBe("out_of_stock");
  });
});

describe("photo ordering", () => {
  it("moves an item and clamps the target position", () => {
    expect(moveItem(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(moveItem(["a", "b", "c"], 0, 1)).toEqual(["b", "a", "c"]);
    expect(moveItem(["a", "b", "c"], 1, 9)).toEqual(["a", "c", "b"]);
    expect(moveItem(["a", "b"], 5, 0)).toEqual(["a", "b"]);
  });

  const image = (id: string, sortOrder: number): ProductImageDto => ({
    id,
    productId: "p",
    variantId: null,
    key: `k-${id}`,
    url: `/media/${id}.webp`,
    thumbnailKey: null,
    thumbnailUrl: `/media/${id}-thumb.webp`,
    altText: id,
    width: 800,
    height: 1200,
    sizeBytes: 1000,
    mimeType: "image/webp",
    sortOrder,
    isPrimary: sortOrder === 0,
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
  });

  it("applies a new order and recomputes the primary photo", () => {
    const result = applyImageOrder([image("a", 0), image("b", 1), image("c", 2)], ["c", "a", "b"]);
    expect(result.map((item) => [item.id, item.sortOrder, item.isPrimary])).toEqual([
      ["c", 0, true],
      ["a", 1, false],
      ["b", 2, false],
    ]);
  });

  it("ignores unknown or repeated ids and keeps unlisted photos at the end", () => {
    const result = applyImageOrder([image("a", 0), image("b", 1), image("c", 2)], ["x", "b", "b"]);
    expect(result.map((item) => item.id)).toEqual(["b", "a", "c"]);
    expect(result[0]?.isPrimary).toBe(true);
  });
});

describe("tag-style inputs", () => {
  const rules = { maxItems: 3, maxLength: 10, lowercase: true };

  it("splits typed or pasted text on commas and new lines", () => {
    expect(splitChipText(" silk ,  bridal\nred,, ")).toEqual(["silk", "bridal", "red"]);
    expect(splitChipText("pure   silk")).toEqual(["pure silk"]);
  });

  it("adds new entries, skipping duplicates, too-long entries and anything over the limit", () => {
    const result = addChips(["silk"], "Bridal, SILK, averyveryverylongtag, red, blue", rules);
    expect(result.values).toEqual(["silk", "bridal", "red"]);
    expect(result.added).toEqual(["bridal", "red"]);
    expect(result.duplicates).toEqual(["silk"]);
    expect(result.tooLong).toEqual(["averyveryverylongtag"]);
    expect(result.overLimit).toEqual(["blue"]);
    expect(chipFeedback(result, rules, { one: "tag", many: "tags" })).toBe("You can add up to 3 tags.");
  });

  it("keeps the spelling when not lower-casing and explains rejections", () => {
    const occasions = { maxItems: 10, maxLength: 40 };
    const result = addChips(["Wedding"], "wedding, Festive", occasions);
    expect(result.values).toEqual(["Wedding", "Festive"]);
    expect(chipFeedback(result, occasions, { one: "occasion", many: "occasions" })).toBe('"wedding" is already added.');
    const tooLong = addChips([], "x".repeat(41), occasions);
    expect(chipFeedback(tooLong, occasions, { one: "occasion", many: "occasions" })).toBe(
      "Each occasion can be at most 40 characters long.",
    );
    expect(chipFeedback(addChips([], "ok", occasions), occasions, { one: "x", many: "xs" })).toBeNull();
  });
});

describe("price preview", () => {
  const base = {
    costPrice: 800_00,
    mrp: 2000_00,
    sellingPrice: 1500_00,
    discountType: "NONE",
    discountValue: 0,
    taxRateBps: 500,
    gstApplicable: false,
  };

  it("needs a selling price", () => {
    expect(computePricingPreview({ ...base, sellingPrice: undefined })).toBeNull();
    expect(computePricingPreview({ ...base, sellingPrice: Number.NaN })).toBeNull();
  });

  it("shows the saving on MRP and the profit without GST when the shop is not registered", () => {
    const preview = computePricingPreview(base);
    expect(preview).toMatchObject({
      finalPrice: 1500_00,
      discount: 0,
      savings: 500_00,
      savingsBps: 2500,
      gst: 0,
      profit: 700_00,
      issues: [],
    });
  });

  it("applies percentage and fixed discounts and deducts included GST from the profit", () => {
    const percent = computePricingPreview({
      ...base,
      discountType: "PERCENTAGE",
      discountValue: 1000,
      gstApplicable: true,
    });
    expect(percent?.discount).toBe(150_00);
    expect(percent?.finalPrice).toBe(1350_00);
    // 5% GST included in ₹1,350: 1350 × 5 / 105 = ₹64.29
    expect(percent?.gst).toBe(64_29);
    expect(percent?.profit).toBe(1350_00 - 64_29 - 800_00);

    const fixed = computePricingPreview({ ...base, discountType: "FIXED", discountValue: 200_00 });
    expect(fixed?.finalPrice).toBe(1300_00);
  });

  it("ignores a discount that has no value yet", () => {
    const preview = computePricingPreview({ ...base, discountType: "PERCENTAGE", discountValue: undefined });
    expect(preview?.discountReady).toBe(false);
    expect(preview?.finalPrice).toBe(1500_00);
    expect(preview?.issues).toEqual([]);
  });

  it("reports the same pricing problems as the server", () => {
    expect(computePricingPreview({ ...base, sellingPrice: 2500_00 })?.issues).toEqual([
      "Selling price cannot exceed the MRP.",
    ]);
    const loss = computePricingPreview({ ...base, costPrice: 1600_00 });
    expect(loss?.profit).toBe(-100_00);
  });

  it("does not crash on absurd amounts", () => {
    // 10^13 paise × 9000 bps is beyond safe integer maths: no preview instead of an exception.
    expect(
      computePricingPreview({
        ...base,
        sellingPrice: 9_999_999_999_999,
        discountType: "PERCENTAGE",
        discountValue: 9000,
      }),
    ).toBeNull();
  });

  const product = {
    costPrice: 800_00,
    mrp: 2000_00,
    sellingPrice: 1500_00,
    discountType: "PERCENTAGE" as const,
    discountValue: 1000,
    taxRateBps: 500,
  };

  it("previews a variant's price with or without its own price", () => {
    expect(computeVariantPricePreview(product, { sellingPrice: null, costPrice: undefined })).toEqual({
      sellingPrice: 1500_00,
      costPrice: 800_00,
      finalPrice: 1350_00,
      issues: [],
    });
    expect(computeVariantPricePreview(product, { sellingPrice: 1800_00, costPrice: 900_00 })?.finalPrice).toBe(1620_00);
    expect(computeVariantPricePreview(product, { sellingPrice: 2100_00, costPrice: null })?.issues).toEqual([
      "Variant selling price cannot exceed the product MRP.",
    ]);
    expect(computeVariantPricePreview(product, { sellingPrice: Number.NaN, costPrice: null })).toBeNull();
  });
});

describe("photo uploads", () => {
  it("checks the file type and size before uploading", () => {
    expect(checkImageFile({ name: "a.jpg", type: "image/jpeg", size: 1024 })).toBeNull();
    expect(checkImageFile({ name: "a.avif", type: "", size: 1024 })).toBeNull();
    expect(checkImageFile({ name: "a.gif", type: "image/gif", size: 1024 })).toMatch(/not a supported photo/);
    expect(checkImageFile({ name: "big.jpg", type: "image/jpeg", size: 9 * 1024 * 1024 })).toMatch(/at most 8 MB/);
    expect(checkImageFile({ name: "empty.png", type: "image/png", size: 0 })).toMatch(/is empty/);
  });

  it("turns upload failures into friendly messages", () => {
    const tooLarge = new ApiError({ status: 413, code: "PAYLOAD_TOO_LARGE", message: "Request body is too large." });
    expect(uploadErrorMessage(tooLarge)).toMatch(/too large.*8 MB/);
    const tooSmall = new ApiError({
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Images must be at least 100×100 pixels.",
    });
    expect(uploadErrorMessage(tooSmall)).toBe("Images must be at least 100×100 pixels.");
    const technical = new ApiError({
      status: 415,
      code: "UNSUPPORTED_MEDIA_TYPE",
      message: "Content-Type must be multipart/form-data.",
    });
    expect(uploadErrorMessage(technical)).toMatch(/JPG, PNG, WebP or AVIF/);
    expect(uploadErrorMessage(new ApiError({ status: 429, code: "RATE_LIMITED", message: "x" }))).toMatch(
      /wait a few minutes/,
    );
    const limit = new ApiError({ status: 422, code: "BUSINESS_RULE_VIOLATION", message: "At most 20 images." });
    expect(uploadErrorMessage(limit)).toBe("At most 20 images.");
    expect(uploadErrorMessage(new TypeError("boom"))).toBe("The photo could not be uploaded. Please try again.");
  });
});

describe("form error helpers", () => {
  it("finds the first message in nested React Hook Form errors", () => {
    expect(firstErrorMessage({ type: "too_big", message: "Too many tags." })).toBe("Too many tags.");
    expect(
      firstErrorMessage([undefined, { type: "too_big", message: "Each tag must be at most 40 characters." }]),
    ).toBe("Each tag must be at most 40 characters.");
    expect(firstErrorMessage(undefined)).toBeUndefined();
    expect(firstErrorMessage({ ref: { message: "not this" } })).toBeUndefined();
  });
});
