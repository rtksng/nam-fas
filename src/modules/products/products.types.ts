/**
 * DTOs returned by the products service (plain JSON-friendly objects; dates are ISO strings).
 * Money in paise, rates in basis points. Cost prices are admin-only data.
 */
import type { CategoryStatus, DiscountType, ProductStatus, VariantStatus } from "@/generated/prisma/enums";

import type { ResolvedPricing } from "./pricing.rules";
import type { StockLevel } from "./products.rules";

export interface StockTotalsDto {
  physical: number;
  available: number;
  reserved: number;
}

export interface ProductImageSummaryDto {
  url: string;
  thumbnailUrl: string;
  altText: string;
}

/** Row of GET /products. Stock and variant counts cover non-archived variants. */
export interface ProductListItemDto {
  id: string;
  productCode: string;
  name: string;
  sku: string;
  slug: string;
  status: ProductStatus;
  isFeatured: boolean;
  category: { id: string; name: string };
  mrp: number;
  sellingPrice: number;
  finalPrice: number;
  primaryImage: ProductImageSummaryDto | null;
  variantCount: number;
  stock: StockTotalsDto;
  updatedAt: string;
}

export interface ProductImageDto {
  id: string;
  productId: string;
  variantId: string | null;
  key: string;
  url: string;
  thumbnailKey: string | null;
  thumbnailUrl: string;
  altText: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: string;
  sortOrder: number;
  /** Lowest sort order = primary image. */
  isPrimary: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface VariantInventoryDto {
  physical: number;
  reserved: number;
  available: number;
  damaged: number;
  /** Variant-specific threshold (null = business default). */
  lowStockThreshold: number | null;
  effectiveLowStockThreshold: number;
  stockLevel: StockLevel;
}

export interface ProductVariantDto {
  id: string;
  productId: string;
  sku: string;
  name: string;
  /** Internal default variant of a product without customer-selectable variants. */
  isDefault: boolean;
  color: string | null;
  pattern: string | null;
  design: string | null;
  /** Override in paise; null = inherits the product's cost price. */
  costPrice: number | null;
  /** Override in paise; null = inherits the product's selling price. */
  sellingPrice: number | null;
  status: VariantStatus;
  sortOrder: number;
  /** Effective prices (overrides resolved, product discount applied). */
  pricing: ResolvedPricing;
  inventory: VariantInventoryDto | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProductPricingDto {
  costPrice: number;
  mrp: number;
  sellingPrice: number;
  discountType: DiscountType;
  /** Basis points (PERCENTAGE), paise (FIXED) or 0 (NONE). */
  discountValue: number;
  /** Discount per unit in paise. */
  discountAmount: number;
  finalPrice: number;
  taxRateBps: number;
  hsnCode: string | null;
}

export interface AdditionalSpecDto {
  label: string;
  value: string;
}

/** GET /products/{id} */
export interface ProductDetailDto {
  id: string;
  productCode: string;
  name: string;
  slug: string;
  sku: string;
  categoryId: string;
  category: { id: string; name: string; slug: string; status: CategoryStatus };
  shortDescription: string | null;
  description: string | null;
  tags: string[];
  status: ProductStatus;
  isFeatured: boolean;
  fabric: string | null;
  sareeType: string | null;
  color: string | null;
  pattern: string | null;
  design: string | null;
  weavingType: string | null;
  borderType: string | null;
  palluDesign: string | null;
  workType: string | null;
  occasions: string[];
  sareeLengthCm: number | null;
  sareeWidthCm: number | null;
  hasBlousePiece: boolean;
  blousePieceDetails: string | null;
  washCare: string | null;
  weightGrams: number | null;
  packageLengthCm: number | null;
  packageWidthCm: number | null;
  packageHeightCm: number | null;
  countryOfOrigin: string;
  additionalSpecs: AdditionalSpecDto[];
  pricing: ProductPricingDto;
  /** True once the product has named (customer-selectable) variants instead of its internal default. */
  hasVariants: boolean;
  /** Non-archived variants first, then by sort order. */
  variants: ProductVariantDto[];
  /** Sorted; the first one is the primary image. */
  images: ProductImageDto[];
  /** Totals over non-archived variants. */
  stock: StockTotalsDto & { damaged: number };
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Row of GET /products/variants (order form picker). */
export interface SellableVariantDto {
  productId: string;
  variantId: string;
  productCode: string;
  productName: string;
  productStatus: ProductStatus;
  /** null for the internal default variant. */
  variantName: string | null;
  sku: string;
  hsnCode: string | null;
  pricing: ResolvedPricing;
  available: number;
  thumbnailUrl: string | null;
}

export interface DeletedProductImageDto {
  id: string;
  deleted: true;
}
