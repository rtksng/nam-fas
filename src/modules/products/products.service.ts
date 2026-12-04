import "server-only";

import sharp from "sharp";

import { UPLOAD_LIMITS } from "@/config/constants";
import { type CategoryStatus, Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { type Paginated, pageMeta, pageToSkipTake } from "@/lib/api/pagination";
import { type Db, type Tx, db, withTransaction } from "@/lib/db";
import {
  BusinessRuleError,
  ConflictError,
  type FieldIssue,
  isAppError,
  NotFoundError,
  UnsupportedMediaTypeError,
  ValidationError,
} from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { logger } from "@/lib/logger";
import { formatINR } from "@/lib/money";
import { nextSequenceValue, padSequence } from "@/lib/sequences";
import { slugify, uniqueSlug } from "@/lib/slug";
import { assertValidKey, getStorage } from "@/lib/storage";
import { deleteStoredImage, isKeyForPurpose, thumbnailKeyFor } from "@/lib/storage/images";
import { idSchema } from "@/lib/validation/common";
import { diffFields, recordAudit } from "@/modules/audit/audit.service";
import { createInventoryForVariant, lockInventoryRows } from "@/modules/inventory/inventory.core";
import { SETTINGS_ID } from "@/modules/settings/settings.service";

import {
  computeFinalPrice,
  discountAmount,
  type PricingInput,
  type PricingIssue,
  type ProductPricingFields,
  resolveVariantPricing,
  validateProductPricing,
  validateVariantPricing,
  type VariantPricingFields,
} from "./pricing.rules";
import { assertSkuAvailable, findSkuOwner, lockProductRow, lockVariantRow, skuConflictError } from "./products.core";
import {
  affectsVariantPricing,
  DEFAULT_VARIANT_NAME,
  effectiveLowStockThreshold,
  escapeLikePattern,
  FALLBACK_LOW_STOCK_THRESHOLD,
  isExactPermutation,
  mergePricing,
  PRODUCT_CODE_PREFIX,
  PRODUCT_CODE_SEQUENCE,
  PRODUCT_LIMITS,
  productActivationBlocker,
  type ProductSort,
  type ProductStockFilter,
  stockLevel,
  variantArchiveBlocker,
  variantPricingFieldIssues,
} from "./products.rules";
import type {
  AddProductImage,
  CreateProduct,
  CreateVariant,
  ListProductsQuery,
  ProductPricingPatch,
  SearchSellableVariantsQuery,
  UpdateProduct,
  UpdateProductImage,
  UpdateVariant,
} from "./products.schemas";
import type {
  AdditionalSpecDto,
  DeletedProductImageDto,
  ProductDetailDto,
  ProductImageDto,
  ProductListItemDto,
  ProductVariantDto,
  SellableVariantDto,
} from "./products.types";

/**
 * Product management: products with their internal default variant, named variants and images.
 * Every write runs in one transaction that first locks the product row (FOR NO KEY UPDATE), so all
 * writers of one product are serialized and re-check state under the lock. Stock is owned by the
 * inventory module (opening stock goes through `createInventoryForVariant`). See docs/api.md.
 */

const SLUG_MAX_LENGTH = 120;

const PRICING_AUDIT_FIELDS = [
  "costPrice",
  "mrp",
  "sellingPrice",
  "discountType",
  "discountValue",
  "finalPrice",
  "taxRateBps",
  "hsnCode",
] as const;

/** Fields copied as-is from a PATCH body (validated by the schema). */
const SIMPLE_UPDATE_FIELDS = [
  "name",
  "isFeatured",
  "shortDescription",
  "description",
  "tags",
  "fabric",
  "sareeType",
  "color",
  "pattern",
  "design",
  "weavingType",
  "borderType",
  "palluDesign",
  "workType",
  "occasions",
  "sareeLengthCm",
  "sareeWidthCm",
  "hasBlousePiece",
  "blousePieceDetails",
  "washCare",
  "weightGrams",
  "packageLengthCm",
  "packageWidthCm",
  "packageHeightCm",
  "countryOfOrigin",
  "additionalSpecs",
] as const;

const PRODUCT_AUDIT_FIELDS = [...SIMPLE_UPDATE_FIELDS, "sku", "slug", "categoryId", "status"] as const;

/** Optional create fields stored as NULL when omitted. */
const NULLABLE_DETAIL_FIELDS = [
  "shortDescription",
  "description",
  "fabric",
  "sareeType",
  "color",
  "pattern",
  "design",
  "weavingType",
  "borderType",
  "palluDesign",
  "workType",
  "sareeLengthCm",
  "sareeWidthCm",
  "blousePieceDetails",
  "washCare",
  "weightGrams",
  "packageLengthCm",
  "packageWidthCm",
  "packageHeightCm",
] as const;

const VARIANT_UPDATE_FIELDS = [
  "name",
  "sku",
  "color",
  "pattern",
  "design",
  "costPrice",
  "sellingPrice",
  "status",
] as const;

// ───────────── Selects & row types ─────────────

const pricingSelect = {
  costPrice: true,
  mrp: true,
  sellingPrice: true,
  discountType: true,
  discountValue: true,
  taxRateBps: true,
} satisfies Prisma.ProductSelect;

const variantSelect = {
  id: true,
  productId: true,
  sku: true,
  name: true,
  isDefault: true,
  color: true,
  pattern: true,
  design: true,
  costPrice: true,
  sellingPrice: true,
  status: true,
  sortOrder: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
  inventory: {
    select: {
      physicalQuantity: true,
      reservedQuantity: true,
      availableQuantity: true,
      damagedQuantity: true,
      lowStockThreshold: true,
    },
  },
} satisfies Prisma.ProductVariantSelect;
type VariantRow = Prisma.ProductVariantGetPayload<{ select: typeof variantSelect }>;

const imageSelect = {
  id: true,
  productId: true,
  variantId: true,
  storageKey: true,
  thumbnailKey: true,
  altText: true,
  width: true,
  height: true,
  sizeBytes: true,
  mimeType: true,
  sortOrder: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.ProductImageSelect;
type ImageRow = Prisma.ProductImageGetPayload<{ select: typeof imageSelect }>;

const imageOrder = [
  { sortOrder: "asc" },
  { createdAt: "asc" },
  { id: "asc" },
] satisfies Prisma.ProductImageOrderByWithRelationInput[];

const productDetailInclude = {
  category: { select: { id: true, name: true, slug: true, status: true } },
  variants: { select: variantSelect, orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }] },
  images: { select: imageSelect, orderBy: imageOrder },
} satisfies Prisma.ProductInclude;

interface CategoryRow {
  id: string;
  name: string;
  status: CategoryStatus;
}

type ProductPricingRow = ProductPricingFields;

// ───────────── Small helpers ─────────────

function iso(date: Date): string {
  return date.toISOString();
}

function isoOrNull(date: Date | null): string | null {
  return date ? date.toISOString() : null;
}

/** Copies the keys of `source` whose value is not undefined. */
function definedFields<T extends object, K extends keyof T>(
  source: T,
  keys: readonly K[],
): { [P in K]?: Exclude<T[P], undefined> } {
  const output: { [P in K]?: Exclude<T[P], undefined> } = {};
  for (const key of keys) {
    const value = source[key];
    if (value !== undefined) output[key] = value as Exclude<T[K], undefined>;
  }
  return output;
}

/** Picks the keys of `values` that appear in `changes`. */
function pickChanged(values: Record<string, unknown>, changes: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([key]) => key in changes));
}

/**
 * `{ field: { from, to } }` for the listed fields present in `after` whose value really differs (exact
 * JSON comparison). Decides what an update writes, so it must not use diffFields, which compares
 * sanitized values (long texts truncated to 500 characters) and would miss edits past that point.
 * recordAudit still sanitizes the stored `changes`.
 */
function changedFields(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  fields: readonly string[],
): Record<string, { from: unknown; to: unknown }> {
  const changes: Record<string, { from: unknown; to: unknown }> = {};
  for (const field of fields) {
    if (!(field in after)) continue;
    const from = before[field] ?? null;
    const to = after[field] ?? null;
    if (JSON.stringify(from) !== JSON.stringify(to)) changes[field] = { from, to };
  }
  return changes;
}

function pricingValidationError(issues: PricingIssue[]): ValidationError {
  const fieldIssues: FieldIssue[] = issues.map((issue) => ({ path: `pricing.${issue.field}`, message: issue.message }));
  return new ValidationError(issues[0]?.message ?? "The pricing is not valid.", fieldIssues);
}

function fieldError(path: string, message: string): ValidationError {
  return new ValidationError(message, [{ path, message }]);
}

function parseSpecs(value: Prisma.JsonValue): AdditionalSpecDto[] {
  if (!Array.isArray(value)) return [];
  const specs: AdditionalSpecDto[] = [];
  for (const entry of value) {
    if (entry && typeof entry === "object" && !Array.isArray(entry)) {
      const { label, value: specValue } = entry as Record<string, unknown>;
      if (typeof label === "string" && typeof specValue === "string") specs.push({ label, value: specValue });
    }
  }
  return specs;
}

function toCorePricing(row: ProductPricingRow): PricingInput {
  return {
    costPrice: row.costPrice,
    mrp: row.mrp,
    sellingPrice: row.sellingPrice,
    discountType: row.discountType,
    discountValue: row.discountValue,
  };
}

/** Business default low-stock threshold (read-only; falls back to the column default). */
async function getDefaultLowStockThreshold(client: Db): Promise<number> {
  const settings = await client.businessSettings.findUnique({
    where: { id: SETTINGS_ID },
    select: { defaultLowStockThreshold: true },
  });
  return settings?.defaultLowStockThreshold ?? FALLBACK_LOW_STOCK_THRESHOLD;
}

// ───────────── DTO mapping ─────────────

function toImageDto(image: ImageRow, primaryImageId: string | null): ProductImageDto {
  const storage = getStorage();
  const url = storage.publicUrl(image.storageKey);
  return {
    id: image.id,
    productId: image.productId,
    variantId: image.variantId,
    key: image.storageKey,
    url,
    thumbnailKey: image.thumbnailKey,
    thumbnailUrl: image.thumbnailKey ? storage.publicUrl(image.thumbnailKey) : url,
    altText: image.altText,
    width: image.width,
    height: image.height,
    sizeBytes: image.sizeBytes,
    mimeType: image.mimeType,
    sortOrder: image.sortOrder,
    isPrimary: image.id === primaryImageId,
    createdAt: iso(image.createdAt),
    updatedAt: iso(image.updatedAt),
  };
}

function toVariantDto(variant: VariantRow, product: ProductPricingRow, defaultThreshold: number): ProductVariantDto {
  const inventory = variant.inventory;
  const threshold = effectiveLowStockThreshold(inventory?.lowStockThreshold, defaultThreshold);
  return {
    id: variant.id,
    productId: variant.productId,
    sku: variant.sku,
    name: variant.name,
    isDefault: variant.isDefault,
    color: variant.color,
    pattern: variant.pattern,
    design: variant.design,
    costPrice: variant.costPrice,
    sellingPrice: variant.sellingPrice,
    status: variant.status,
    sortOrder: variant.sortOrder,
    pricing: resolveVariantPricing(product, variant),
    inventory: inventory
      ? {
          physical: inventory.physicalQuantity,
          reserved: inventory.reservedQuantity,
          available: inventory.availableQuantity,
          damaged: inventory.damagedQuantity,
          lowStockThreshold: inventory.lowStockThreshold,
          effectiveLowStockThreshold: threshold,
          stockLevel: stockLevel(inventory.availableQuantity, threshold),
        }
      : null,
    archivedAt: isoOrNull(variant.archivedAt),
    createdAt: iso(variant.createdAt),
    updatedAt: iso(variant.updatedAt),
  };
}

async function loadProductDetail(client: Db, productId: string): Promise<ProductDetailDto> {
  const product = await client.product.findUnique({ where: { id: productId }, include: productDetailInclude });
  if (!product) throw new NotFoundError("Product");
  const defaultThreshold = await getDefaultLowStockThreshold(client);

  // Non-archived variants first; Array.prototype.sort is stable, so sort order is kept within groups.
  const variants = [...product.variants].sort(
    (a, b) => Number(a.status === "ARCHIVED") - Number(b.status === "ARCHIVED"),
  );
  const stock = { physical: 0, available: 0, reserved: 0, damaged: 0 };
  for (const variant of variants) {
    if (variant.status === "ARCHIVED" || !variant.inventory) continue;
    stock.physical += variant.inventory.physicalQuantity;
    stock.available += variant.inventory.availableQuantity;
    stock.reserved += variant.inventory.reservedQuantity;
    stock.damaged += variant.inventory.damagedQuantity;
  }
  const primaryImageId = product.images[0]?.id ?? null;

  return {
    id: product.id,
    productCode: product.productCode,
    name: product.name,
    slug: product.slug,
    sku: product.sku,
    categoryId: product.categoryId,
    category: product.category,
    shortDescription: product.shortDescription,
    description: product.description,
    tags: product.tags,
    status: product.status,
    isFeatured: product.isFeatured,
    fabric: product.fabric,
    sareeType: product.sareeType,
    color: product.color,
    pattern: product.pattern,
    design: product.design,
    weavingType: product.weavingType,
    borderType: product.borderType,
    palluDesign: product.palluDesign,
    workType: product.workType,
    occasions: product.occasions,
    sareeLengthCm: product.sareeLengthCm,
    sareeWidthCm: product.sareeWidthCm,
    hasBlousePiece: product.hasBlousePiece,
    blousePieceDetails: product.blousePieceDetails,
    washCare: product.washCare,
    weightGrams: product.weightGrams,
    packageLengthCm: product.packageLengthCm,
    packageWidthCm: product.packageWidthCm,
    packageHeightCm: product.packageHeightCm,
    countryOfOrigin: product.countryOfOrigin,
    additionalSpecs: parseSpecs(product.additionalSpecs),
    pricing: {
      costPrice: product.costPrice,
      mrp: product.mrp,
      sellingPrice: product.sellingPrice,
      discountType: product.discountType,
      discountValue: product.discountValue,
      discountAmount: discountAmount(product.sellingPrice, product.discountType, product.discountValue),
      finalPrice: product.finalPrice,
      taxRateBps: product.taxRateBps,
      hsnCode: product.hsnCode,
    },
    hasVariants: !product.variants.some((variant) => variant.isDefault),
    variants: variants.map((variant) => toVariantDto(variant, product, defaultThreshold)),
    images: product.images.map((image) => toImageDto(image, primaryImageId)),
    stock,
    archivedAt: isoOrNull(product.archivedAt),
    createdAt: iso(product.createdAt),
    updatedAt: iso(product.updatedAt),
  };
}

async function loadVariantDto(client: Db, product: ProductPricingRow, variantId: string): Promise<ProductVariantDto> {
  const variant = await client.productVariant.findUnique({ where: { id: variantId }, select: variantSelect });
  if (!variant) throw new NotFoundError("Variant");
  return toVariantDto(variant, product, await getDefaultLowStockThreshold(client));
}

async function primaryImageIdOf(client: Db, productId: string): Promise<string | null> {
  const first = await client.productImage.findFirst({
    where: { productId },
    orderBy: imageOrder,
    select: { id: true },
  });
  return first?.id ?? null;
}

// ───────────── Shared checks ─────────────

async function lockCategory(tx: Tx, categoryId: string): Promise<CategoryRow | null> {
  // FOR SHARE: a concurrent category archive (which must see no ACTIVE products) waits for us.
  const rows = await tx.$queryRaw<CategoryRow[]>`
    SELECT id, name, status::text AS status FROM categories WHERE id = ${categoryId}::uuid FOR SHARE`;
  return rows[0] ?? null;
}

/** Locks the category a product is placed in; it must exist and not be archived. */
async function lockAssignableCategory(tx: Tx, categoryId: string): Promise<CategoryRow> {
  const category = await lockCategory(tx, categoryId);
  if (!category) throw fieldError("categoryId", "The selected category does not exist.");
  if (category.status === "ARCHIVED") {
    const message = `The category "${category.name}" is archived. Choose another category or restore it first.`;
    throw new BusinessRuleError(message, { details: { issues: [{ path: "categoryId", message }] } });
  }
  return category;
}

function slugConflictError(slug: string, ownerProductCode: string | null): ConflictError {
  const message = `The web address name "${slug}" is already used by ${ownerProductCode ? `product ${ownerProductCode}` : "another product"}.`;
  return new ConflictError(message, { details: { issues: [{ path: "slug", message }] } });
}

async function findSlugOwner(client: Db, slug: string, excludeProductId?: string): Promise<string | null> {
  const existing = await client.product.findFirst({
    where: { slug, ...(excludeProductId ? { id: { not: excludeProductId } } : {}) },
    select: { productCode: true },
  });
  return existing?.productCode ?? null;
}

async function assertSlugAvailable(tx: Tx, slug: string, excludeProductId?: string): Promise<void> {
  const owner = await findSlugOwner(tx, slug, excludeProductId);
  if (owner) throw slugConflictError(slug, owner);
}

/** Attempts for a write whose *generated* slug lost a race (each retry sees the winner's slug). */
const MAX_GENERATED_SLUG_ATTEMPTS = 3;

/**
 * Runs a write transaction that sets a SKU and/or slug. The in-transaction pre-checks give friendly
 * 409s; a unique violation means a concurrent writer that bypasses them (or, for slugs, that is not
 * serialized with us) committed the same value first. It becomes the same friendly 409, except for a
 * generated slug, where the whole transaction is retried and picks the next free slug.
 */
async function withUniqueValueGuard<T>(
  values: { sku?: string; slug?: string; generatedSlug?: boolean },
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      // Our own errors are final (isUniqueViolation also scans message text, e.g. a SKU "X-23505").
      if (isAppError(error)) throw error;
      if (values.sku && isUniqueViolation(error, "sku")) {
        throw skuConflictError(values.sku, await findSkuOwner(db, values.sku));
      }
      if (isUniqueViolation(error, "slug")) {
        if (values.slug) throw slugConflictError(values.slug, await findSlugOwner(db, values.slug));
        if (values.generatedSlug && attempt < MAX_GENERATED_SLUG_ATTEMPTS) continue;
      }
      throw error;
    }
  }
}

/** First free slug for `name` ("silk-saree", "silk-saree-2", …), checked with a single query. */
async function generateProductSlug(tx: Tx, name: string): Promise<string> {
  const root = slugify(name, SLUG_MAX_LENGTH - 6);
  const rows = await tx.$queryRaw<{ slug: string }[]>`
    SELECT slug FROM products WHERE slug = ${root} OR slug LIKE ${`${escapeLikePattern(root)}-%`}`;
  const taken = new Set(rows.map((row) => row.slug));
  return uniqueSlug(name, async (candidate) => taken.has(candidate), SLUG_MAX_LENGTH);
}

function assertVariantOverrides(product: ProductPricingRow, overrides: VariantPricingFields): void {
  const issues = variantPricingFieldIssues(product, overrides);
  if (issues.length > 0) {
    throw new ValidationError(
      issues[0]!.message,
      issues.map((issue) => ({ path: issue.field, message: issue.message })),
    );
  }
}

/** Every non-archived variant's price overrides must remain valid under the product's new pricing. */
async function assertVariantsAcceptPricing(tx: Tx, productId: string, pricing: ProductPricingRow): Promise<void> {
  const variants = await tx.productVariant.findMany({
    where: { productId, status: { not: "ARCHIVED" } },
    select: { id: true, name: true, sku: true, costPrice: true, sellingPrice: true },
    orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
  });
  const problems = variants.flatMap((variant) => {
    const issues = validateVariantPricing(pricing, variant);
    return issues.length > 0 ? [{ variantId: variant.id, name: variant.name, sku: variant.sku, issues }] : [];
  });
  const first = problems[0];
  if (first) {
    throw new BusinessRuleError(
      `The new pricing does not work for variant "${first.name}" (${first.sku}): ${first.issues[0]} Update the variant's price first.`,
      { details: { variants: problems } },
    );
  }
}

function duplicateVariantNameError(name: string, path: string): ConflictError {
  const message = `A variant named "${name}" already exists for this product.`;
  return new ConflictError(message, { details: { issues: [{ path, message }] } });
}

async function assertVariantBelongsToProduct(tx: Tx, productId: string, variantId: string): Promise<void> {
  const variant = await tx.productVariant.findFirst({ where: { id: variantId, productId }, select: { id: true } });
  if (!variant) throw fieldError("variantId", "The selected variant does not belong to this product.");
}

// ───────────── Products ─────────────

/**
 * Creates a product with its internal default variant ("Default", same SKU) and that variant's
 * inventory row (+ OPENING_STOCK movement when `openingStock` > 0). The product code comes from the
 * gapless "product" sequence; the slug is generated from the name unless given.
 */
export async function createProduct(input: CreateProduct, ctx: ServiceContext): Promise<ProductDetailDto> {
  const pricingIssues = validateProductPricing(input.pricing);
  if (pricingIssues.length > 0) throw pricingValidationError(pricingIssues);

  const uniqueValues = { sku: input.sku, slug: input.slug, generatedSlug: !input.slug };
  return withUniqueValueGuard(uniqueValues, () =>
    withTransaction(async (tx) => {
      // The sequence row lock serializes product creation, which also makes slug generation race-free.
      const productCode = `${PRODUCT_CODE_PREFIX}${padSequence(await nextSequenceValue(tx, PRODUCT_CODE_SEQUENCE))}`;
      const category = await lockAssignableCategory(tx, input.categoryId);
      await assertSkuAvailable(tx, input.sku);
      let slug: string;
      if (input.slug) {
        await assertSlugAvailable(tx, input.slug);
        slug = input.slug;
      } else {
        slug = await generateProductSlug(tx, input.name);
      }

      const { pricing } = input;
      const finalPrice = computeFinalPrice(pricing.sellingPrice, pricing.discountType, pricing.discountValue);
      const details = Object.fromEntries(NULLABLE_DETAIL_FIELDS.map((field) => [field, input[field] ?? null])) as {
        [K in (typeof NULLABLE_DETAIL_FIELDS)[number]]: Exclude<CreateProduct[K], undefined>;
      };

      const product = await tx.product.create({
        data: {
          productCode,
          name: input.name,
          slug,
          sku: input.sku,
          categoryId: category.id,
          tags: input.tags,
          status: input.status,
          isFeatured: input.isFeatured,
          occasions: input.occasions,
          hasBlousePiece: input.hasBlousePiece,
          countryOfOrigin: input.countryOfOrigin,
          additionalSpecs: input.additionalSpecs,
          ...details,
          costPrice: pricing.costPrice,
          mrp: pricing.mrp,
          sellingPrice: pricing.sellingPrice,
          discountType: pricing.discountType,
          discountValue: pricing.discountValue,
          finalPrice,
          taxRateBps: pricing.taxRateBps,
          hsnCode: pricing.hsnCode ?? null,
        },
        select: { id: true },
      });
      const variant = await tx.productVariant.create({
        data: {
          productId: product.id,
          sku: input.sku,
          name: DEFAULT_VARIANT_NAME,
          isDefault: true,
          defaultForProductId: product.id,
          sortOrder: 0,
        },
        select: { id: true },
      });
      await createInventoryForVariant(tx, {
        productId: product.id,
        variantId: variant.id,
        openingStock: input.openingStock,
        lowStockThreshold: input.lowStockThreshold ?? null,
        adminId: ctx.adminId,
      });

      await recordAudit(tx, ctx, {
        action: "product.created",
        entityType: "product",
        entityId: product.id,
        summary: `Created product ${productCode} "${input.name}" (SKU ${input.sku})`,
        changes: {
          status: input.status,
          categoryId: category.id,
          mrp: pricing.mrp,
          sellingPrice: pricing.sellingPrice,
          discountType: pricing.discountType,
          discountValue: pricing.discountValue,
          finalPrice,
          openingStock: input.openingStock,
        },
      });
      return loadProductDetail(tx, product.id);
    }),
  );
}

/** Full product with category, variants (inventory + resolved pricing) and images. NotFoundError for unknown ids. */
export async function getProduct(productId: string): Promise<ProductDetailDto> {
  // Pages may pass a raw URL segment: a malformed id is "not found", not a database error.
  if (!idSchema.safeParse(productId).success) throw new NotFoundError("Product");
  return loadProductDetail(db, productId);
}

/**
 * Partial update. Pricing is merged with the stored values, validated and the final price
 * recomputed; every non-archived variant's overrides must stay valid. A SKU change also renames the
 * internal default variant. Activation needs a non-archived category and an ACTIVE variant; a
 * `status` on an archived product restores it. Price changes are audited separately.
 */
export async function updateProduct(
  productId: string,
  input: UpdateProduct,
  ctx: ServiceContext,
): Promise<ProductDetailDto> {
  return withUniqueValueGuard({ sku: input.sku, slug: input.slug }, () =>
    withTransaction(async (tx) => {
      await lockProductRow(tx, productId);
      const current = await tx.product.findUniqueOrThrow({ where: { id: productId } });

      // Pricing: merge, validate, recompute.
      const patch: Partial<ProductPricingPatch> = input.pricing ?? {};
      const currentCore = toCorePricing(current);
      const merged = mergePricing(currentCore, patch);
      if (merged.issues.length > 0) throw pricingValidationError(merged.issues);
      const nextPricing = {
        ...merged.pricing,
        finalPrice: computeFinalPrice(
          merged.pricing.sellingPrice,
          merged.pricing.discountType,
          merged.pricing.discountValue,
        ),
        taxRateBps: patch.taxRateBps ?? current.taxRateBps,
        hsnCode: patch.hsnCode !== undefined ? patch.hsnCode : current.hsnCode,
      };
      const currentPricing = {
        ...currentCore,
        finalPrice: current.finalPrice,
        taxRateBps: current.taxRateBps,
        hsnCode: current.hsnCode,
      };
      const priceChanges = diffFields(currentPricing, nextPricing, PRICING_AUDIT_FIELDS);

      // Other fields.
      const nextValues: Record<string, unknown> = {
        ...definedFields(input, SIMPLE_UPDATE_FIELDS),
        ...definedFields(input, ["sku", "slug", "categoryId", "status"] as const),
      };
      const before: Record<string, unknown> = { ...current, additionalSpecs: parseSpecs(current.additionalSpecs) };
      const productChanges = changedFields(before, nextValues, PRODUCT_AUDIT_FIELDS);

      if (Object.keys(priceChanges).length === 0 && Object.keys(productChanges).length === 0) {
        return loadProductDetail(tx, productId);
      }

      const data: Prisma.ProductUncheckedUpdateInput = pickChanged(nextValues, productChanges);

      let newCategory: CategoryRow | null = null;
      if ("categoryId" in productChanges && input.categoryId) {
        newCategory = await lockAssignableCategory(tx, input.categoryId);
      }
      const nextStatus = input.status ?? current.status;
      if ("status" in productChanges && current.status === "ARCHIVED") data.archivedAt = null;
      if (nextStatus === "ACTIVE" && ("status" in productChanges || newCategory)) {
        const category = newCategory ?? (await lockCategory(tx, current.categoryId));
        const activeVariantCount = await tx.productVariant.count({ where: { productId, status: "ACTIVE" } });
        const blocker = productActivationBlocker({
          categoryStatus: category?.status ?? "ARCHIVED",
          activeVariantCount,
        });
        if (blocker) throw new BusinessRuleError(blocker);
      }

      if ("sku" in productChanges && input.sku) {
        await assertSkuAvailable(tx, input.sku, { productId });
        await tx.productVariant.updateMany({ where: { defaultForProductId: productId }, data: { sku: input.sku } });
      }
      if ("slug" in productChanges && input.slug) await assertSlugAvailable(tx, input.slug, productId);

      if (Object.keys(priceChanges).length > 0) {
        if (affectsVariantPricing(currentCore, merged.pricing)) {
          await assertVariantsAcceptPricing(tx, productId, { ...merged.pricing, taxRateBps: nextPricing.taxRateBps });
        }
        Object.assign(data, nextPricing);
      }

      await tx.product.update({ where: { id: productId }, data });

      if (Object.keys(priceChanges).length > 0) {
        const finalChange = priceChanges.finalPrice;
        await recordAudit(tx, ctx, {
          action: "product.price_changed",
          entityType: "product",
          entityId: productId,
          summary:
            `Changed pricing of ${current.productCode} (${Object.keys(priceChanges).join(", ")})` +
            (finalChange
              ? `: final price ${formatINR(current.finalPrice)} → ${formatINR(nextPricing.finalPrice)}`
              : ""),
          changes: priceChanges,
        });
      }
      if (Object.keys(productChanges).length > 0) {
        const restored = "status" in productChanges && current.status === "ARCHIVED";
        await recordAudit(tx, ctx, {
          action: "product.updated",
          entityType: "product",
          entityId: productId,
          summary: `${restored ? "Restored" : "Updated"} product ${current.productCode}: ${Object.keys(productChanges).join(", ")}`,
          changes: productChanges,
        });
      }
      return loadProductDetail(tx, productId);
    }),
  );
}

/** Archives a product (status ARCHIVED + archivedAt; never deleted). Archiving twice is a no-op. */
export async function archiveProduct(productId: string, ctx: ServiceContext): Promise<ProductDetailDto> {
  return withTransaction(async (tx) => {
    await lockProductRow(tx, productId);
    const current = await tx.product.findUniqueOrThrow({
      where: { id: productId },
      select: { status: true, productCode: true, name: true },
    });
    if (current.status !== "ARCHIVED") {
      await tx.product.update({ where: { id: productId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
      await recordAudit(tx, ctx, {
        action: "product.archived",
        entityType: "product",
        entityId: productId,
        summary: `Archived product ${current.productCode} "${current.name}"`,
        changes: { status: { from: current.status, to: "ARCHIVED" } },
      });
    }
    return loadProductDetail(tx, productId);
  });
}

// ───────────── Listing ─────────────

const PRODUCT_ORDER_BY: Record<ProductSort, Prisma.Sql> = {
  created_desc: Prisma.sql`p.created_at DESC, p.id DESC`,
  created_asc: Prisma.sql`p.created_at ASC, p.id ASC`,
  price_asc: Prisma.sql`p.final_price ASC, p.id ASC`,
  price_desc: Prisma.sql`p.final_price DESC, p.id DESC`,
  name_asc: Prisma.sql`lower(p.name) ASC, p.id ASC`,
};

/**
 * Stock filter as a semi-join on the product's non-archived variants. Available stock is never
 * negative (CHECK), so "sum(available) > 0" ⇔ "some variant has available > 0".
 */
function stockCondition(filter: ProductStockFilter): Prisma.Sql {
  const hasAvailable = Prisma.sql`EXISTS (
    SELECT 1 FROM product_variants sv JOIN inventory si ON si.variant_id = sv.id
     WHERE sv.product_id = p.id AND sv.status <> 'ARCHIVED' AND si.available_quantity > 0)`;
  switch (filter) {
    case "in_stock":
      return hasAvailable;
    case "out_of_stock":
      return Prisma.sql`NOT ${hasAvailable}`;
    case "low_stock":
      return Prisma.sql`EXISTS (
        SELECT 1 FROM product_variants sv JOIN inventory si ON si.variant_id = sv.id
         WHERE sv.product_id = p.id AND sv.status = 'ACTIVE' AND si.available_quantity > 0
           AND si.available_quantity <= COALESCE(
             si.low_stock_threshold,
             (SELECT bs.default_low_stock_threshold FROM business_settings bs WHERE bs.id = ${SETTINGS_ID}),
             ${FALLBACK_LOW_STOCK_THRESHOLD}))`;
  }
}

interface ListStockRow {
  product_id: string;
  variant_count: number;
  physical: bigint | number;
  available: bigint | number;
  reserved: bigint | number;
}

interface PrimaryImageRow {
  product_id: string;
  storage_key: string;
  thumbnail_key: string | null;
  alt_text: string;
}

/**
 * Paginated product list. Filters: search (name, SKU, product code or any variant SKU), category,
 * status (default: everything except ARCHIVED), stock (in/low/out of stock). Rows carry stock totals
 * and variant counts over non-archived variants and the primary image.
 */
export async function listProducts(query: ListProductsQuery): Promise<Paginated<ProductListItemDto>> {
  const conditions: Prisma.Sql[] = [
    query.status ? Prisma.sql`p.status = ${query.status}::"ProductStatus"` : Prisma.sql`p.status <> 'ARCHIVED'`,
  ];
  if (query.categoryId) conditions.push(Prisma.sql`p.category_id = ${query.categoryId}::uuid`);
  if (query.search) {
    const pattern = `%${escapeLikePattern(query.search)}%`;
    conditions.push(Prisma.sql`(
      p.name ILIKE ${pattern} OR p.sku ILIKE ${pattern} OR p.product_code ILIKE ${pattern}
      OR EXISTS (SELECT 1 FROM product_variants sv WHERE sv.product_id = p.id AND sv.sku ILIKE ${pattern}))`);
  }
  if (query.stock) conditions.push(stockCondition(query.stock));
  const where = Prisma.join(conditions, " AND ");
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);

  const [countRows, idRows] = await Promise.all([
    db.$queryRaw<{ total: bigint | number }[]>`SELECT count(*) AS total FROM products p WHERE ${where}`,
    db.$queryRaw<{ id: string }[]>`
      SELECT p.id FROM products p WHERE ${where} ORDER BY ${PRODUCT_ORDER_BY[query.sort]} LIMIT ${take} OFFSET ${skip}`,
  ]);
  const meta = pageMeta(query.page, query.pageSize, Number(countRows[0]?.total ?? 0));
  const ids = idRows.map((row) => row.id);
  if (ids.length === 0) return { data: [], meta };

  const idList = Prisma.join(ids.map((id) => Prisma.sql`${id}::uuid`));
  const [products, stockRows, imageRows] = await Promise.all([
    db.product.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        productCode: true,
        name: true,
        sku: true,
        slug: true,
        status: true,
        isFeatured: true,
        mrp: true,
        sellingPrice: true,
        finalPrice: true,
        updatedAt: true,
        category: { select: { id: true, name: true } },
      },
    }),
    db.$queryRaw<ListStockRow[]>`
      SELECT v.product_id,
             count(*)::int AS variant_count,
             COALESCE(sum(i.physical_quantity), 0)::bigint AS physical,
             COALESCE(sum(i.available_quantity), 0)::bigint AS available,
             COALESCE(sum(i.reserved_quantity), 0)::bigint AS reserved
        FROM product_variants v
        LEFT JOIN inventory i ON i.variant_id = v.id
       WHERE v.product_id IN (${idList}) AND v.status <> 'ARCHIVED'
       GROUP BY v.product_id`,
    db.$queryRaw<PrimaryImageRow[]>`
      SELECT DISTINCT ON (product_id) product_id, storage_key, thumbnail_key, alt_text
        FROM product_images
       WHERE product_id IN (${idList})
       ORDER BY product_id, sort_order, created_at, id`,
  ]);

  const storage = getStorage();
  const productById = new Map(products.map((product) => [product.id, product]));
  const stockById = new Map(stockRows.map((row) => [row.product_id, row]));
  const imageById = new Map(imageRows.map((row) => [row.product_id, row]));
  const data: ProductListItemDto[] = [];
  for (const id of ids) {
    const product = productById.get(id);
    if (!product) continue;
    const stock = stockById.get(id);
    const image = imageById.get(id);
    const imageUrl = image ? storage.publicUrl(image.storage_key) : null;
    data.push({
      id: product.id,
      productCode: product.productCode,
      name: product.name,
      sku: product.sku,
      slug: product.slug,
      status: product.status,
      isFeatured: product.isFeatured,
      category: product.category,
      mrp: product.mrp,
      sellingPrice: product.sellingPrice,
      finalPrice: product.finalPrice,
      primaryImage:
        image && imageUrl
          ? {
              url: imageUrl,
              thumbnailUrl: image.thumbnail_key ? storage.publicUrl(image.thumbnail_key) : imageUrl,
              altText: image.alt_text,
            }
          : null,
      variantCount: stock ? Number(stock.variant_count) : 0,
      stock: {
        physical: stock ? Number(stock.physical) : 0,
        available: stock ? Number(stock.available) : 0,
        reserved: stock ? Number(stock.reserved) : 0,
      },
      updatedAt: iso(product.updatedAt),
    });
  }
  return { data, meta };
}

interface SellableVariantRow {
  variant_id: string;
  product_id: string;
  variant_name: string;
  sku: string;
  is_default: boolean;
  variant_cost_price: number | null;
  variant_selling_price: number | null;
  product_code: string;
  product_name: string;
  product_status: "ACTIVE" | "INACTIVE";
  cost_price: number;
  mrp: number;
  selling_price: number;
  discount_type: "NONE" | "PERCENTAGE" | "FIXED";
  discount_value: number;
  tax_rate_bps: number;
  hsn_code: string | null;
  available: number;
  storage_key: string | null;
  thumbnail_key: string | null;
}

/**
 * Sellable variants for the order form: ACTIVE variants of ACTIVE or INACTIVE products (never DRAFT
 * or ARCHIVED), matched on product name, product SKU/code and variant SKU/name. Exact SKU matches
 * come first. Includes resolved prices, available stock and a thumbnail (variant image, else the
 * product's first general image).
 */
export async function searchSellableVariants(query: SearchSellableVariantsQuery): Promise<SellableVariantDto[]> {
  const conditions: Prisma.Sql[] = [Prisma.sql`p.status IN ('ACTIVE', 'INACTIVE')`, Prisma.sql`v.status = 'ACTIVE'`];
  let rank: Prisma.Sql = Prisma.empty;
  if (query.search) {
    const pattern = `%${escapeLikePattern(query.search)}%`;
    const exact = query.search.toUpperCase();
    conditions.push(Prisma.sql`(
      p.name ILIKE ${pattern} OR p.sku ILIKE ${pattern} OR p.product_code ILIKE ${pattern}
      OR v.sku ILIKE ${pattern} OR (NOT v.is_default AND v.name ILIKE ${pattern}))`);
    rank = Prisma.sql`(v.sku = ${exact}) DESC, (p.sku = ${exact}) DESC,`;
  }
  const limit = Math.min(Math.max(query.limit, 1), PRODUCT_LIMITS.maxSellableSearchResults);
  // The matches are ranked and cut to `limit` first; only those few then look up their thumbnail.
  const rows = await db.$queryRaw<SellableVariantRow[]>`
    SELECT m.*, img.storage_key, img.thumbnail_key
      FROM (
        SELECT v.id AS variant_id, v.product_id, v.name AS variant_name, v.sku, v.is_default,
               v.cost_price AS variant_cost_price, v.selling_price AS variant_selling_price,
               p.product_code, p.name AS product_name, p.status::text AS product_status,
               p.cost_price, p.mrp, p.selling_price, p.discount_type::text AS discount_type, p.discount_value,
               p.tax_rate_bps, p.hsn_code,
               COALESCE(i.available_quantity, 0) AS available,
               row_number() OVER (ORDER BY ${rank} lower(p.name), p.id, v.sort_order, v.created_at, v.id) AS position
          FROM product_variants v
          JOIN products p ON p.id = v.product_id
          LEFT JOIN inventory i ON i.variant_id = v.id
         WHERE ${Prisma.join(conditions, " AND ")}
         ORDER BY position
         LIMIT ${limit}
      ) m
      LEFT JOIN LATERAL (
        SELECT pi.storage_key, pi.thumbnail_key
          FROM product_images pi
         WHERE pi.product_id = m.product_id
         ORDER BY CASE WHEN pi.variant_id = m.variant_id THEN 0 WHEN pi.variant_id IS NULL THEN 1 ELSE 2 END,
                  pi.sort_order, pi.created_at, pi.id
         LIMIT 1
      ) img ON true
     ORDER BY m.position`;

  const storage = getStorage();
  return rows.map((row) => {
    const thumbnailKey = row.thumbnail_key ?? row.storage_key;
    return {
      productId: row.product_id,
      variantId: row.variant_id,
      productCode: row.product_code,
      productName: row.product_name,
      productStatus: row.product_status,
      variantName: row.is_default ? null : row.variant_name,
      sku: row.sku,
      hsnCode: row.hsn_code,
      pricing: resolveVariantPricing(
        {
          costPrice: row.cost_price,
          mrp: row.mrp,
          sellingPrice: row.selling_price,
          discountType: row.discount_type,
          discountValue: row.discount_value,
          taxRateBps: row.tax_rate_bps,
        },
        { costPrice: row.variant_cost_price, sellingPrice: row.variant_selling_price },
      ),
      available: Number(row.available),
      thumbnailUrl: thumbnailKey ? storage.publicUrl(thumbnailKey) : null,
    };
  });
}

// ───────────── Variants ─────────────

const productForVariantSelect = {
  productCode: true,
  name: true,
  status: true,
  ...pricingSelect,
} satisfies Prisma.ProductSelect;

/**
 * Adds a named variant with its own inventory (+ opening stock). While the product still has its
 * internal default variant, the first named variant converts that default variant into a regular
 * variant called `defaultVariantName` (required then), keeping its stock and movement history.
 */
export async function createVariant(
  productId: string,
  input: CreateVariant,
  ctx: ServiceContext,
): Promise<ProductVariantDto> {
  return withUniqueValueGuard({ sku: input.sku }, () =>
    withTransaction(async (tx) => {
      await lockProductRow(tx, productId);
      const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: productForVariantSelect });
      if (product.status === "ARCHIVED") {
        throw new BusinessRuleError("This product is archived. Restore it before adding variants.");
      }
      assertVariantOverrides(product, { costPrice: input.costPrice ?? null, sellingPrice: input.sellingPrice ?? null });

      const existing = await tx.productVariant.findMany({
        where: { productId },
        select: { id: true, name: true, isDefault: true, status: true, sortOrder: true },
      });
      const takenNames = new Set(
        existing
          .filter((variant) => !variant.isDefault && variant.status !== "ARCHIVED")
          .map((variant) => variant.name.toLowerCase()),
      );
      if (takenNames.has(input.name.toLowerCase())) throw duplicateVariantNameError(input.name, "name");

      const defaultVariant = existing.find((variant) => variant.isDefault) ?? null;
      let convertedName: string | null = null;
      if (defaultVariant) {
        convertedName = input.defaultVariantName ?? null;
        if (!convertedName) {
          throw fieldError(
            "defaultVariantName",
            "This product's existing stock has no variant name yet. Enter a name for it (e.g. its colour) to add variants.",
          );
        }
        if (convertedName.toLowerCase() === input.name.toLowerCase()) {
          throw fieldError(
            "defaultVariantName",
            "Use a different name for the existing stock than for the new variant.",
          );
        }
        if (takenNames.has(convertedName.toLowerCase()))
          throw duplicateVariantNameError(convertedName, "defaultVariantName");
      }

      await assertSkuAvailable(tx, input.sku);

      if (defaultVariant && convertedName) {
        await tx.productVariant.update({
          where: { id: defaultVariant.id },
          data: { isDefault: false, defaultForProductId: null, name: convertedName },
        });
        await recordAudit(tx, ctx, {
          action: "variant.updated",
          entityType: "variant",
          entityId: defaultVariant.id,
          summary: `Converted the default variant of ${product.productCode} into variant "${convertedName}"`,
          changes: { isDefault: { from: true, to: false }, name: { from: defaultVariant.name, to: convertedName } },
        });
      }

      const sortOrder = existing.reduce((max, variant) => Math.max(max, variant.sortOrder), -1) + 1;
      const variant = await tx.productVariant.create({
        data: {
          productId,
          sku: input.sku,
          name: input.name,
          color: input.color ?? null,
          pattern: input.pattern ?? null,
          design: input.design ?? null,
          costPrice: input.costPrice ?? null,
          sellingPrice: input.sellingPrice ?? null,
          status: input.status,
          sortOrder,
        },
        select: { id: true },
      });
      await createInventoryForVariant(tx, {
        productId,
        variantId: variant.id,
        openingStock: input.openingStock,
        lowStockThreshold: input.lowStockThreshold ?? null,
        adminId: ctx.adminId,
      });
      await recordAudit(tx, ctx, {
        action: "variant.created",
        entityType: "variant",
        entityId: variant.id,
        summary: `Added variant "${input.name}" (SKU ${input.sku}) to ${product.productCode}`,
        changes: {
          productId,
          status: input.status,
          costPrice: input.costPrice ?? null,
          sellingPrice: input.sellingPrice ?? null,
          openingStock: input.openingStock,
        },
      });
      return loadVariantDto(tx, product, variant.id);
    }),
  );
}

/**
 * Updates a named variant (not its stock). Price overrides are validated against the product; an
 * active product keeps at least one ACTIVE variant; `status` on an archived variant restores it.
 * The internal default variant is managed through the product.
 */
export async function updateVariant(
  productId: string,
  variantId: string,
  input: UpdateVariant,
  ctx: ServiceContext,
): Promise<ProductVariantDto> {
  return withUniqueValueGuard({ sku: input.sku }, () =>
    withTransaction(async (tx) => {
      await lockProductRow(tx, productId);
      const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: productForVariantSelect });
      await lockVariantRow(tx, productId, variantId);
      const variant = await tx.productVariant.findUniqueOrThrow({ where: { id: variantId } });
      if (variant.isDefault) {
        throw new BusinessRuleError(
          "This is the product's internal default variant. Edit the product instead, or add a named variant first.",
        );
      }

      const nextValues: Record<string, unknown> = definedFields(input, VARIANT_UPDATE_FIELDS);
      const changes = diffFields(variant as unknown as Record<string, unknown>, nextValues, VARIANT_UPDATE_FIELDS);
      if (Object.keys(changes).length === 0) return loadVariantDto(tx, product, variantId);

      // An archived variant is skipped by the product's pricing and name checks, so restoring it
      // re-validates its (possibly stale) price overrides and name like an edit would.
      const restoring = "status" in changes && variant.status === "ARCHIVED";
      if ("costPrice" in changes || "sellingPrice" in changes || restoring) {
        assertVariantOverrides(product, {
          costPrice: input.costPrice !== undefined ? input.costPrice : variant.costPrice,
          sellingPrice: input.sellingPrice !== undefined ? input.sellingPrice : variant.sellingPrice,
        });
      }
      if ("name" in changes || restoring) {
        // Compared in JS like createVariant: Prisma's case-insensitive `equals` is an unescaped ILIKE,
        // so "_" and "%" in a name would match other names.
        const name = input.name ?? variant.name;
        const siblings = await tx.productVariant.findMany({
          where: { productId, id: { not: variantId }, status: { not: "ARCHIVED" } },
          select: { name: true },
        });
        if (siblings.some((sibling) => sibling.name.toLowerCase() === name.toLowerCase())) {
          throw duplicateVariantNameError(name, "name");
        }
      }
      if ("sku" in changes && input.sku) await assertSkuAvailable(tx, input.sku, { variantId });

      const data: Prisma.ProductVariantUncheckedUpdateInput = pickChanged(nextValues, changes);
      if ("status" in changes) {
        if (variant.status === "ARCHIVED") data.archivedAt = null;
        if (variant.status === "ACTIVE" && input.status !== "ACTIVE" && product.status === "ACTIVE") {
          const otherActive = await tx.productVariant.count({
            where: { productId, status: "ACTIVE", id: { not: variantId } },
          });
          if (otherActive === 0) {
            throw new BusinessRuleError(
              "An active product needs at least one active variant. Activate another variant or deactivate the product first.",
            );
          }
        }
      }

      await tx.productVariant.update({ where: { id: variantId }, data });
      await recordAudit(tx, ctx, {
        action: "variant.updated",
        entityType: "variant",
        entityId: variantId,
        summary: `${restoring ? "Restored" : "Updated"} variant "${input.name ?? variant.name}" of ${product.productCode}: ${Object.keys(changes).join(", ")}`,
        changes,
      });
      return loadVariantDto(tx, product, variantId);
    }),
  );
}

/**
 * Archives a named variant (ARCHIVED + archivedAt). Not allowed for the internal default variant,
 * for the last ACTIVE variant of an ACTIVE product, or while units are reserved (the inventory row is
 * locked for the check). Archiving twice is a no-op.
 */
export async function archiveVariant(
  productId: string,
  variantId: string,
  ctx: ServiceContext,
): Promise<ProductVariantDto> {
  return withTransaction(async (tx) => {
    await lockProductRow(tx, productId);
    const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: productForVariantSelect });
    await lockVariantRow(tx, productId, variantId);
    const variant = await tx.productVariant.findUniqueOrThrow({
      where: { id: variantId },
      select: { name: true, sku: true, status: true, isDefault: true },
    });
    if (variant.status === "ARCHIVED") return loadVariantDto(tx, product, variantId);

    const otherActiveVariantCount = await tx.productVariant.count({
      where: { productId, status: "ACTIVE", id: { not: variantId } },
    });
    const inventory = (await lockInventoryRows(tx, [variantId])).get(variantId);
    const blocker = variantArchiveBlocker({
      isDefault: variant.isDefault,
      productStatus: product.status,
      variantStatus: variant.status,
      otherActiveVariantCount,
      reservedQuantity: inventory?.reserved ?? 0,
    });
    if (blocker) throw new BusinessRuleError(blocker);

    await tx.productVariant.update({ where: { id: variantId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
    await recordAudit(tx, ctx, {
      action: "variant.archived",
      entityType: "variant",
      entityId: variantId,
      summary: `Archived variant "${variant.name}" (SKU ${variant.sku}) of ${product.productCode}`,
      changes: { status: { from: variant.status, to: "ARCHIVED" } },
    });
    return loadVariantDto(tx, product, variantId);
  });
}

// ───────────── Images ─────────────

interface StoredImageFile {
  key: string;
  thumbnailKey: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: string;
}

/**
 * Checks an uploaded product image key against storage (outside any transaction) and returns its
 * metadata: from the upload response when complete, otherwise read from the stored file with sharp.
 */
async function resolveStoredImage(input: {
  key: string;
  width?: number;
  height?: number;
  sizeBytes?: number;
}): Promise<StoredImageFile> {
  // The storage providers throw (→ 500) on malformed keys, so check the key format here too.
  if (!isKeyForPurpose(input.key, "product") || !isValidStorageKey(input.key)) {
    throw fieldError("key", "Upload the image as a product image first (POST /uploads with purpose 'product').");
  }
  const missing = () => fieldError("key", "The uploaded image was not found. Please upload it again.");
  const storage = getStorage();
  const base = { key: input.key, thumbnailKey: thumbnailKeyFor(input.key), mimeType: "image/webp" };
  if (input.width && input.height && input.sizeBytes) {
    if (!(await storage.exists(input.key))) throw missing();
    return { ...base, width: input.width, height: input.height, sizeBytes: input.sizeBytes };
  }
  const object = await storage.read(input.key);
  if (!object) throw missing();
  const metadata = await sharp(object.body, { failOn: "error", limitInputPixels: UPLOAD_LIMITS.maxImageDimension ** 2 })
    .metadata()
    .catch(() => {
      throw new UnsupportedMediaTypeError("The stored image could not be read. Please upload it again.");
    });
  if (!metadata.width || !metadata.height) {
    throw new UnsupportedMediaTypeError("The stored image could not be read. Please upload it again.");
  }
  return { ...base, width: metadata.width, height: metadata.height, sizeBytes: object.size };
}

/** One storage key must belong to one image record (deleting it removes the shared files). */
async function assertImageKeyUnused(tx: Tx, key: string, exceptImageId?: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`products.image:${key}`}, 0))`;
  const existing = await tx.productImage.findFirst({
    where: { storageKey: key, ...(exceptImageId ? { id: { not: exceptImageId } } : {}) },
    select: { id: true },
  });
  if (existing) throw new ConflictError("This image is already attached to a product. Upload it again to reuse it.");
}

function isValidStorageKey(key: string): boolean {
  try {
    assertValidKey(key);
    return true;
  } catch {
    return false;
  }
}

/**
 * Deletes an image's files after its record is gone (skipped if still referenced). Runs after the
 * commit and is best effort: a failure is logged, never reported, because the change itself succeeded.
 */
async function deleteImageFilesIfUnused(storageKey: string, thumbnailKey: string | null): Promise<void> {
  try {
    const stillUsed = await db.productImage.count({ where: { storageKey } });
    if (stillUsed > 0) return;
    await deleteStoredImage(storageKey);
    if (thumbnailKey && thumbnailKey !== thumbnailKeyFor(storageKey)) await getStorage().delete(thumbnailKey);
  } catch (error) {
    logger.warn("product image cleanup failed", { key: storageKey, error });
  }
}

/**
 * Locks the product row for a change to its photos, which archived products do not allow (the admin
 * screens show them read-only; the server refuses the same, the owner's choice of 30 Nov 2026).
 */
async function lockProductForPhotos(tx: Tx, productId: string): Promise<void> {
  await lockProductRow(tx, productId);
  const { status } = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { status: true } });
  if (status === "ARCHIVED") {
    throw new BusinessRuleError("This saree is archived. Restore it to change its photos.", {
      details: { reason: "PRODUCT_ARCHIVED" },
    });
  }
}

/**
 * Attaches an uploaded image (purpose "product") to a product, appended after the existing images
 * (the first image is the primary one). At most 20 images; `variantId` must belong to the product.
 */
export async function addProductImage(
  productId: string,
  input: AddProductImage,
  ctx: ServiceContext,
): Promise<ProductImageDto> {
  const file = await resolveStoredImage(input);
  return withTransaction(async (tx) => {
    await lockProductForPhotos(tx, productId);
    const product = await tx.product.findUniqueOrThrow({
      where: { id: productId },
      select: { name: true, productCode: true },
    });
    if (input.variantId) await assertVariantBelongsToProduct(tx, productId, input.variantId);
    await assertImageKeyUnused(tx, file.key);
    const stats = await tx.productImage.aggregate({
      where: { productId },
      _count: { _all: true },
      _max: { sortOrder: true },
    });
    if (stats._count._all >= UPLOAD_LIMITS.maxImagesPerProduct) {
      throw new BusinessRuleError(
        `A product can have at most ${UPLOAD_LIMITS.maxImagesPerProduct} images. Delete an image before adding another.`,
      );
    }
    const image = await tx.productImage.create({
      data: {
        productId,
        variantId: input.variantId ?? null,
        storageKey: file.key,
        thumbnailKey: file.thumbnailKey,
        altText: input.altText ?? product.name.slice(0, PRODUCT_LIMITS.maxAltTextLength),
        width: file.width,
        height: file.height,
        sizeBytes: file.sizeBytes,
        mimeType: file.mimeType,
        sortOrder: (stats._max.sortOrder ?? -1) + 1,
      },
      select: imageSelect,
    });
    await recordAudit(tx, ctx, {
      action: "product_image.added",
      entityType: "product_image",
      entityId: image.id,
      summary: `Added an image to ${product.productCode}`,
      changes: { productId, variantId: image.variantId, key: image.storageKey, sortOrder: image.sortOrder },
    });
    return toImageDto(image, await primaryImageIdOf(tx, productId));
  });
}

/**
 * Updates an image's alt text / variant link, or replaces its file with a newly uploaded `key`
 * (the old files are deleted after the change is committed).
 */
export async function updateProductImage(
  productId: string,
  imageId: string,
  input: UpdateProductImage,
  ctx: ServiceContext,
): Promise<ProductImageDto> {
  const file = input.key !== undefined ? await resolveStoredImage({ ...input, key: input.key }) : null;
  const result = await withTransaction(async (tx) => {
    await lockProductForPhotos(tx, productId);
    const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { productCode: true } });
    const current = await tx.productImage.findFirst({ where: { id: imageId, productId }, select: imageSelect });
    if (!current) throw new NotFoundError("Image");

    const data: Prisma.ProductImageUncheckedUpdateInput = {};
    const changes: Record<string, { from: unknown; to: unknown }> = {};
    if (input.altText !== undefined && input.altText !== current.altText) {
      data.altText = input.altText;
      changes.altText = { from: current.altText, to: input.altText };
    }
    if (input.variantId !== undefined && input.variantId !== current.variantId) {
      if (input.variantId) await assertVariantBelongsToProduct(tx, productId, input.variantId);
      data.variantId = input.variantId;
      changes.variantId = { from: current.variantId, to: input.variantId };
    }
    const replacesFile = file !== null && file.key !== current.storageKey;
    if (replacesFile) {
      await assertImageKeyUnused(tx, file.key, imageId);
      Object.assign(data, {
        storageKey: file.key,
        thumbnailKey: file.thumbnailKey,
        width: file.width,
        height: file.height,
        sizeBytes: file.sizeBytes,
        mimeType: file.mimeType,
      });
      changes.key = { from: current.storageKey, to: file.key };
    }
    if (Object.keys(changes).length === 0) {
      return { image: current, replaced: null, primaryImageId: await primaryImageIdOf(tx, productId) };
    }

    const image = await tx.productImage.update({ where: { id: imageId }, data, select: imageSelect });
    await recordAudit(tx, ctx, {
      action: "product_image.updated",
      entityType: "product_image",
      entityId: imageId,
      summary: `${replacesFile ? "Replaced" : "Updated"} an image of ${product.productCode}`,
      changes,
    });
    return {
      image,
      replaced: replacesFile ? { storageKey: current.storageKey, thumbnailKey: current.thumbnailKey } : null,
      primaryImageId: await primaryImageIdOf(tx, productId),
    };
  });
  if (result.replaced) await deleteImageFilesIfUnused(result.replaced.storageKey, result.replaced.thumbnailKey);
  return toImageDto(result.image, result.primaryImageId);
}

/** Deletes an image record and, after the commit, its stored files. */
export async function deleteProductImage(
  productId: string,
  imageId: string,
  ctx: ServiceContext,
): Promise<DeletedProductImageDto> {
  const removed = await withTransaction(async (tx) => {
    await lockProductForPhotos(tx, productId);
    const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { productCode: true } });
    const image = await tx.productImage.findFirst({
      where: { id: imageId, productId },
      select: { id: true, storageKey: true, thumbnailKey: true, variantId: true },
    });
    if (!image) throw new NotFoundError("Image");
    await tx.productImage.delete({ where: { id: imageId } });
    await recordAudit(tx, ctx, {
      action: "product_image.deleted",
      entityType: "product_image",
      entityId: imageId,
      summary: `Deleted an image of ${product.productCode}`,
      changes: { productId, variantId: image.variantId, key: image.storageKey },
    });
    return image;
  });
  await deleteImageFilesIfUnused(removed.storageKey, removed.thumbnailKey);
  return { id: removed.id, deleted: true };
}

/**
 * Re-orders a product's images. `imageIds` must contain every image id of the product exactly once;
 * the first becomes the primary image.
 */
export async function reorderProductImages(
  productId: string,
  imageIds: string[],
  ctx: ServiceContext,
): Promise<ProductImageDto[]> {
  return withTransaction(async (tx) => {
    await lockProductForPhotos(tx, productId);
    const product = await tx.product.findUniqueOrThrow({ where: { id: productId }, select: { productCode: true } });
    const currentOrder = (
      await tx.productImage.findMany({ where: { productId }, orderBy: imageOrder, select: { id: true } })
    ).map((image) => image.id);
    if (!isExactPermutation(currentOrder, imageIds)) {
      throw fieldError("imageIds", "Send every image of this product exactly once, in the new order.");
    }
    if (imageIds.length > 0 && imageIds.some((id, index) => currentOrder[index] !== id)) {
      const values = Prisma.join(imageIds.map((id, index) => Prisma.sql`(${id}::uuid, ${index}::int)`));
      await tx.$executeRaw`
        UPDATE product_images AS pi
           SET sort_order = v.sort_order, updated_at = now()
          FROM (VALUES ${values}) AS v(id, sort_order)
         WHERE pi.id = v.id AND pi.product_id = ${productId}::uuid`;
      await recordAudit(tx, ctx, {
        action: "product_image.updated",
        entityType: "product",
        entityId: productId,
        summary: `Re-ordered the images of ${product.productCode}`,
        changes: { order: { from: currentOrder, to: imageIds } },
      });
    }
    const images = await tx.productImage.findMany({ where: { productId }, orderBy: imageOrder, select: imageSelect });
    const primaryImageId = images[0]?.id ?? null;
    return images.map((image) => toImageDto(image, primaryImageId));
  });
}
