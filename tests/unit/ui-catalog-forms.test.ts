import { describe, expect, it } from "vitest";

import {
  changedProductFields,
  emptyProductFormValues,
  productCreateFormSchema,
  productEditFormSchema,
  productToFormValues,
  toCreateProductPayload,
  toUpdateProductPayload,
  type ProductFormInput,
} from "@/app/(admin)/admin/products/_components/product-form-values";
import {
  categoryToFormValues,
  emptyCategoryFormValues,
  toCreateCategoryPayload,
  toUpdateCategoryPayload,
} from "@/app/(admin)/admin/products/categories/_components/category-form-values";
import { createCategorySchema, updateCategorySchema } from "@/modules/categories/categories.schemas";
import type { CategoryDto } from "@/modules/categories/categories.types";
import { createProductSchema, updateProductSchema } from "@/modules/products/products.schemas";
import type { ProductDetailDto } from "@/modules/products/products.types";

const CATEGORY_ID = "0f8b6a52-3d2c-4c1e-9a7b-2f4d6e8a1b3c";

function productDto(overrides: Partial<ProductDetailDto> = {}): ProductDetailDto {
  return {
    id: "6d3e1f0a-8b7c-4d2e-9f1a-3b5c7d9e0f12",
    productCode: "PRD-00012",
    name: "Maroon Kanjivaram silk saree",
    slug: "maroon-kanjivaram-silk-saree",
    sku: "KAN-MRN-01",
    categoryId: CATEGORY_ID,
    category: { id: CATEGORY_ID, name: "Silk Sarees", slug: "silk-sarees", status: "ACTIVE" },
    shortDescription: null,
    description: "Handwoven pure silk.",
    tags: ["silk", "bridal"],
    status: "ACTIVE",
    isFeatured: true,
    fabric: "Pure silk",
    sareeType: null,
    color: "Maroon",
    pattern: null,
    design: null,
    weavingType: null,
    borderType: null,
    palluDesign: null,
    workType: null,
    occasions: ["Wedding"],
    sareeLengthCm: 550,
    sareeWidthCm: null,
    hasBlousePiece: true,
    blousePieceDetails: "80 cm unstitched",
    washCare: null,
    weightGrams: 750,
    packageLengthCm: null,
    packageWidthCm: null,
    packageHeightCm: null,
    countryOfOrigin: "India",
    additionalSpecs: [{ label: "Zari", value: "Pure silver" }],
    pricing: {
      costPrice: 8000_00,
      mrp: 15000_00,
      sellingPrice: 12000_00,
      discountType: "PERCENTAGE",
      discountValue: 1000,
      discountAmount: 1200_00,
      finalPrice: 10800_00,
      taxRateBps: 500,
      hsnCode: "5007",
    },
    hasVariants: false,
    variants: [],
    images: [],
    stock: { physical: 3, available: 3, reserved: 0, damaged: 0 },
    archivedAt: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-26T10:00:00.000Z",
    ...overrides,
  };
}

describe("product form values", () => {
  it("fills the form from a product with empty texts as blanks", () => {
    const values = productToFormValues(productDto());
    expect(values.shortDescription).toBe("");
    expect(values.sareeType).toBe("");
    expect(values.sareeLengthCm).toBe(550);
    expect(values.sareeWidthCm).toBeNull();
    expect(values.pricing).toEqual({
      costPrice: 8000_00,
      mrp: 15000_00,
      sellingPrice: 12000_00,
      discountType: "PERCENTAGE",
      discountValue: 1000,
      taxRateBps: 500,
      hsnCode: "5007",
    });
    expect(values.status).toBe("ACTIVE");
    // Archived products are read-only; the form type has no ARCHIVED status.
    expect(productToFormValues(productDto({ status: "ARCHIVED" })).status).toBe("INACTIVE");
  });

  it("round-trips an unchanged product into a valid PATCH body without stock fields", async () => {
    const parsed = await productEditFormSchema.parseAsync(productToFormValues(productDto()));
    const payload = toUpdateProductPayload(parsed);
    expect(payload).not.toHaveProperty("openingStock");
    expect(payload).not.toHaveProperty("lowStockThreshold");
    expect(payload.pricing).toMatchObject({ discountType: "PERCENTAGE", discountValue: 1000, hsnCode: "5007" });
    const body = updateProductSchema.parse(JSON.parse(JSON.stringify(payload)));
    expect(body).toMatchObject({
      name: "Maroon Kanjivaram silk saree",
      sku: "KAN-MRN-01",
      slug: "maroon-kanjivaram-silk-saree",
      shortDescription: null,
      sareeType: null,
      tags: ["silk", "bridal"],
      blousePieceDetails: "80 cm unstitched",
      status: "ACTIVE",
    });
  });

  it("sends only the fields the admin changed, with pricing as a partial", async () => {
    const baseline = productToFormValues(productDto());
    const edited: ProductFormInput = {
      ...baseline,
      description: "Handwoven pure silk with a zari border.",
      tags: ["silk", "bridal", "maroon"],
      pricing: { ...baseline.pricing, sellingPrice: 11500_00 },
    };
    const changed = changedProductFields(edited, baseline);
    expect([...changed].sort()).toEqual(["description", "pricing.sellingPrice", "tags"]);
    const payload = toUpdateProductPayload(await productEditFormSchema.parseAsync(edited), changed);
    expect(payload).toEqual({
      description: "Handwoven pure silk with a zari border.",
      tags: ["silk", "bridal", "maroon"],
      pricing: { sellingPrice: 11500_00 },
    });
    // Status, the other prices and the rest stay as stored on the server (they may have changed elsewhere).
    const body = updateProductSchema.parse(JSON.parse(JSON.stringify(payload)));
    expect(body.status).toBeUndefined();
    expect(body.pricing).toEqual({ sellingPrice: 11500_00 });

    const unchanged = await productEditFormSchema.parseAsync(baseline);
    expect(toUpdateProductPayload(unchanged, changedProductFields(baseline, baseline))).toEqual({});
  });

  it("sends a discount type with its value and clears the blouse details with the blouse piece", async () => {
    const baseline = productToFormValues(productDto());
    const edited: ProductFormInput = {
      ...baseline,
      hasBlousePiece: false,
      pricing: { ...baseline.pricing, discountType: "FIXED", discountValue: 500_00 },
    };
    const payload = toUpdateProductPayload(
      await productEditFormSchema.parseAsync(edited),
      changedProductFields(edited, baseline),
    );
    expect(payload).toEqual({
      hasBlousePiece: false,
      blousePieceDetails: null,
      pricing: { discountType: "FIXED", discountValue: 500_00 },
    });

    const valueOnly: ProductFormInput = { ...baseline, pricing: { ...baseline.pricing, discountValue: 1500 } };
    const valuePayload = toUpdateProductPayload(
      await productEditFormSchema.parseAsync(valueOnly),
      changedProductFields(valueOnly, baseline),
    );
    expect(valuePayload).toEqual({ pricing: { discountType: "PERCENTAGE", discountValue: 1500 } });
  });

  it("requires a slug when editing but not when creating", async () => {
    const editing = { ...productToFormValues(productDto()), slug: "" };
    const result = await productEditFormSchema.safeParseAsync(editing);
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join("."))).toContain("slug");
  });

  it("turns a filled-in new product into a valid POST body", async () => {
    const values = {
      ...emptyProductFormValues(),
      name: "Green cotton saree",
      sku: "cot-grn-01",
      categoryId: CATEGORY_ID,
      blousePieceDetails: "Should be dropped",
      pricing: { ...emptyProductFormValues().pricing, costPrice: 400_00, mrp: 1200_00, sellingPrice: 999_00 },
      openingStock: 4,
    } as ProductFormInput;
    const parsed = await productCreateFormSchema.parseAsync(values);
    const payload = toCreateProductPayload(parsed);
    expect(payload.blousePieceDetails).toBeNull();
    const body = createProductSchema.parse(JSON.parse(JSON.stringify(payload)));
    expect(body.slug).toBeUndefined();
    expect(body).toMatchObject({
      sku: "COT-GRN-01",
      fabric: null,
      countryOfOrigin: "India",
      status: "DRAFT",
      openingStock: 4,
      lowStockThreshold: null,
      pricing: { discountType: "NONE", discountValue: 0, taxRateBps: 0, hsnCode: null },
    });
  });

  it("reports missing prices and a missing category on the right fields", async () => {
    const result = await productCreateFormSchema.safeParseAsync({ ...emptyProductFormValues(), name: "X", sku: "AB" });
    expect(result.success).toBe(false);
    const paths = result.error?.issues.map((issue) => issue.path.join(".")) ?? [];
    expect(paths).toEqual(
      expect.arrayContaining(["categoryId", "pricing.costPrice", "pricing.mrp", "pricing.sellingPrice"]),
    );
  });
});

describe("category form values", () => {
  const category: CategoryDto = {
    id: CATEGORY_ID,
    name: "Silk Sarees",
    slug: "silk-sarees",
    description: null,
    imageKey: "category/2026/11/abc.webp",
    imageUrl: "/media/category/2026/11/abc.webp",
    thumbnailUrl: "/media/category/2026/11/abc-thumb.webp",
    displayOrder: 2,
    status: "ACTIVE",
    archivedAt: null,
    createdAt: "2026-11-20T10:00:00.000Z",
    updatedAt: "2026-11-20T10:00:00.000Z",
    productCount: 3,
    activeProductCount: 2,
  };

  it("creates with a generated slug when it is left blank", () => {
    const parsed = createCategorySchema.parse({ ...emptyCategoryFormValues(), name: "  Cotton   Sarees " });
    expect(toCreateCategoryPayload(parsed)).toEqual({
      name: "Cotton Sarees",
      slug: undefined,
      description: null,
      imageKey: null,
      displayOrder: 0,
      status: "ACTIVE",
    });
  });

  it("edits with a blank slug meaning 'make it from the name' and keeps or clears the image", () => {
    const values = categoryToFormValues(category);
    expect(values).toMatchObject({ description: "", imageKey: "category/2026/11/abc.webp", status: "ACTIVE" });
    const unchanged = toUpdateCategoryPayload(createCategorySchema.parse(values));
    expect(unchanged).toMatchObject({ slug: "silk-sarees", imageKey: "category/2026/11/abc.webp", displayOrder: 2 });
    const cleared = toUpdateCategoryPayload(createCategorySchema.parse({ ...values, slug: "", imageKey: null }));
    expect(cleared).toMatchObject({ slug: null, imageKey: null, description: null });
    expect(updateCategorySchema.parse(cleared)).toMatchObject({ slug: null, imageKey: null });
    expect(categoryToFormValues({ ...category, status: "ARCHIVED" }).status).toBe("INACTIVE");
  });

  it("leaves an unchanged image out of the edit so a rename never re-checks it", () => {
    const values = categoryToFormValues(category);
    const renamed = toUpdateCategoryPayload(
      createCategorySchema.parse({ ...values, name: "Pure Silk Sarees" }),
      category,
    );
    expect(renamed).toMatchObject({ name: "Pure Silk Sarees", slug: "silk-sarees" });
    expect(renamed).not.toHaveProperty("imageKey");
    const removed = toUpdateCategoryPayload(createCategorySchema.parse({ ...values, imageKey: null }), category);
    expect(removed).toMatchObject({ imageKey: null });
    const replaced = toUpdateCategoryPayload(
      createCategorySchema.parse({ ...values, imageKey: "categories/2026/11/new.webp" }),
      category,
    );
    expect(replaced).toMatchObject({ imageKey: "categories/2026/11/new.webp" });
  });
});
