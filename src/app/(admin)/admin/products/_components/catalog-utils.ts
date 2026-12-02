/**
 * Pure helpers for the catalogue pages (products, variants, photos, categories). Client-safe, no React,
 * unit-tested in tests/unit/ui-catalog-utils.test.ts. Money is integer paise, rates are basis points.
 * Price figures computed here are previews only — the server recomputes every price on save.
 */
import { UPLOAD_LIMITS } from "@/config/constants";
import { ApiError, getErrorMessage } from "@/lib/http/client";
import { BPS_DENOMINATOR, includedTax } from "@/lib/money";
import { idSchema } from "@/lib/validation/common";
import {
  discountAmount,
  resolveVariantPricing,
  validateProductPricing,
  validateVariantPricing,
  type DiscountKind,
  type ProductPricingFields,
} from "@/modules/products/pricing.rules";
import { stockLevel, type StockLevel } from "@/modules/products/products.rules";
import type { ProductImageDto, ProductVariantDto } from "@/modules/products/products.types";

// ───────────── Numbers ─────────────

const countFormatter = new Intl.NumberFormat("en-IN");

/** 1200 → "1,200" (Indian digit grouping). */
export function formatCount(value: number): string {
  return countFormatter.format(value);
}

/** "2.4 MB" / "640 KB" for file sizes. */
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "";
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}

/** A non-negative whole number of paise / pieces (rejects NaN, fractions, negatives). */
function isWholeAmount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Joins the non-empty parts: ["Red", null, "Paisley"] → "Red · Paisley". */
export function joinParts(parts: readonly (string | null | undefined)[], separator = " · "): string {
  return parts
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(separator);
}

// ───────────── List queries ─────────────

/** Allowed values per query key: a list of values, or "uuid" for id filters. */
export type ListQueryRules = Record<string, readonly string[] | "uuid">;

/**
 * Drops query values the API would reject with a 400 (e.g. a hand-edited URL with `status=FOO`), so a
 * bad link shows the unfiltered list instead of an error.
 */
export function sanitizeListQuery(
  query: Readonly<Record<string, string | number>>,
  rules: ListQueryRules,
): Record<string, string | number> {
  const result: Record<string, string | number> = { ...query };
  for (const [key, allowed] of Object.entries(rules)) {
    const value = result[key];
    if (value === undefined) continue;
    const text = String(value);
    const valid = allowed === "uuid" ? idSchema.safeParse(text).success : allowed.includes(text);
    if (!valid) delete result[key];
  }
  return result;
}

/** The value when it is one of `allowed`, otherwise undefined (narrows URL values to enum types). */
export function pickAllowed<T extends string>(value: string | null | undefined, allowed: readonly T[]): T | undefined {
  return value && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
}

// ───────────── Stock ─────────────

/**
 * Stock badge of a product list row. The list only carries totals, so "low" is judged against the
 * shop's default threshold — except under the "Low stock" filter, where the server has already
 * established (with each variant's own threshold) that every row is running low. "Out of stock"
 * (nothing available in any variant) is always exact.
 */
export function listRowStockLevel(
  stock: { available: number },
  defaultThreshold: number,
  activeStockFilter?: string,
): StockLevel {
  if (stock.available <= 0) return "out_of_stock";
  if (activeStockFilter === "low_stock") return "low_stock";
  return stockLevel(stock.available, defaultThreshold);
}

/**
 * Product-level stock level from its variants (same rules as the list filters): out of stock when no
 * non-archived variant has stock available; low when an ACTIVE variant is at or below its threshold.
 */
export function stockLevelFromVariants(
  variants: readonly Pick<ProductVariantDto, "status" | "inventory">[],
): StockLevel {
  let available = 0;
  let low = false;
  for (const variant of variants) {
    if (variant.status === "ARCHIVED" || !variant.inventory) continue;
    available += variant.inventory.available;
    if (variant.status === "ACTIVE" && variant.inventory.stockLevel === "low_stock") low = true;
  }
  if (available <= 0) return "out_of_stock";
  return low ? "low_stock" : "in_stock";
}

// ───────────── Reordering ─────────────

/** Copy of `items` with the item at `from` moved to `to` (clamped to the list bounds). */
export function moveItem<T>(items: readonly T[], from: number, to: number): T[] {
  const next = [...items];
  if (from < 0 || from >= next.length) return next;
  const target = Math.max(0, Math.min(next.length - 1, to));
  const [item] = next.splice(from, 1);
  next.splice(target, 0, item as T);
  return next;
}

/**
 * Images arranged in the order of `ids` (unknown ids are ignored, images missing from `ids` keep their
 * relative order at the end), with sort order and the primary flag recomputed: first = primary.
 */
export function applyImageOrder(images: readonly ProductImageDto[], ids: readonly string[]): ProductImageDto[] {
  const byId = new Map(images.map((image) => [image.id, image]));
  const listed = new Set<string>();
  const ordered: ProductImageDto[] = [];
  for (const id of ids) {
    const image = byId.get(id);
    if (image && !listed.has(id)) {
      ordered.push(image);
      listed.add(id);
    }
  }
  const rest = images.filter((image) => !listed.has(image.id));
  return [...ordered, ...rest].map((image, index) => ({ ...image, sortOrder: index, isPrimary: index === 0 }));
}

// ───────────── Tags / occasions ─────────────

export interface ChipRules {
  maxItems: number;
  maxLength: number;
  /** Store entries in lower case (tags). */
  lowercase?: boolean;
}

export interface AddChipsResult {
  /** The new list. */
  values: string[];
  added: string[];
  tooLong: string[];
  duplicates: string[];
  overLimit: string[];
}

/** "silk, bridal\nred" → ["silk", "bridal", "red"] (trimmed, inner spaces collapsed, blanks dropped). */
export function splitChipText(text: string): string[] {
  return text
    .split(/[,\n\r]+/)
    .map((part) => part.trim().replace(/\s+/g, " "))
    .filter(Boolean);
}

/** Adds the entries typed or pasted into a tag-style input; duplicates are matched case-insensitively. */
export function addChips(current: readonly string[], text: string, rules: ChipRules): AddChipsResult {
  const values = [...current];
  const seen = new Set(current.map((value) => value.toLowerCase()));
  const result: AddChipsResult = { values, added: [], tooLong: [], duplicates: [], overLimit: [] };
  for (const raw of splitChipText(text)) {
    const value = rules.lowercase ? raw.toLowerCase() : raw;
    if (value.length > rules.maxLength) {
      result.tooLong.push(value);
    } else if (seen.has(value.toLowerCase())) {
      result.duplicates.push(value);
    } else if (values.length >= rules.maxItems) {
      result.overLimit.push(value);
    } else {
      values.push(value);
      seen.add(value.toLowerCase());
      result.added.push(value);
    }
  }
  return result;
}

/** Friendly note about entries that were not added, or null when everything was added. */
export function chipFeedback(
  result: AddChipsResult,
  rules: ChipRules,
  noun: { one: string; many: string },
): string | null {
  if (result.overLimit.length > 0) return `You can add up to ${rules.maxItems} ${noun.many}.`;
  if (result.tooLong.length > 0) {
    return `Each ${noun.one} can be at most ${rules.maxLength} characters long.`;
  }
  if (result.duplicates.length > 0) {
    return `"${result.duplicates[0]}" is already added.`;
  }
  return null;
}

// ───────────── Pricing previews ─────────────

const DISCOUNT_KINDS: readonly DiscountKind[] = ["NONE", "PERCENTAGE", "FIXED"];

export interface PricingPreviewInput {
  costPrice: unknown;
  mrp: unknown;
  sellingPrice: unknown;
  discountType: unknown;
  discountValue: unknown;
  taxRateBps: unknown;
  /** GST is only charged when the business is GST-registered (settings). */
  gstApplicable: boolean;
}

export interface PricingPreview {
  /** What the customer pays per piece (GST included). */
  finalPrice: number;
  /** Discount per piece. */
  discount: number;
  /** False while a percentage/fixed discount has no value yet (the preview then ignores the discount). */
  discountReady: boolean;
  mrp: number | null;
  /** MRP − final price (0 when there is no saving). */
  savings: number;
  /** Saving as basis points of the MRP. */
  savingsBps: number;
  /** GST included in the final price (0 when GST does not apply). */
  gst: number;
  /** Profit per piece after GST and cost; null until the cost price is known. */
  profit: number | null;
  /** Profit as basis points of the final price. */
  profitBps: number | null;
  /** Pricing rule problems (same messages the server would give), empty when valid. */
  issues: string[];
}

/** Live "what the customer pays" preview for the product price fields; null until a selling price is entered. */
export function computePricingPreview(input: PricingPreviewInput): PricingPreview | null {
  const { sellingPrice } = input;
  if (!isWholeAmount(sellingPrice) || sellingPrice <= 0) return null;
  const discountType: DiscountKind = DISCOUNT_KINDS.includes(input.discountType as DiscountKind)
    ? (input.discountType as DiscountKind)
    : "NONE";
  const discountReady =
    discountType === "NONE" || (isWholeAmount(input.discountValue) && (input.discountValue as number) > 0);
  const discountValue = discountType !== "NONE" && discountReady ? (input.discountValue as number) : 0;
  const effectiveType: DiscountKind = discountReady ? discountType : "NONE";
  const mrp = isWholeAmount(input.mrp) && input.mrp > 0 ? input.mrp : null;
  const cost = isWholeAmount(input.costPrice) ? input.costPrice : null;
  const rate = isWholeAmount(input.taxRateBps) ? input.taxRateBps : 0;

  try {
    const discount = Math.min(discountAmount(sellingPrice, effectiveType, discountValue), sellingPrice);
    const finalPrice = sellingPrice - discount;
    const savings = mrp !== null && mrp > finalPrice ? mrp - finalPrice : 0;
    const savingsBps = mrp !== null && savings > 0 ? Math.round((savings * BPS_DENOMINATOR) / mrp) : 0;
    const gst = input.gstApplicable && rate > 0 ? includedTax(finalPrice, rate) : 0;
    const profit = cost === null ? null : finalPrice - gst - cost;
    const profitBps = profit === null || finalPrice <= 0 ? null : Math.round((profit * BPS_DENOMINATOR) / finalPrice);
    const issues =
      cost !== null && mrp !== null && discountReady
        ? validateProductPricing({ costPrice: cost, mrp, sellingPrice, discountType, discountValue }).map(
            (issue) => issue.message,
          )
        : [];
    return { finalPrice, discount, discountReady, mrp, savings, savingsBps, gst, profit, profitBps, issues };
  } catch {
    // Absurdly large amounts overflow the integer maths; the field validation reports them.
    return null;
  }
}

export interface VariantPricePreview {
  sellingPrice: number;
  costPrice: number;
  finalPrice: number;
  issues: string[];
}

/**
 * Effective price of a variant with the given overrides (blank = the product's price). Returns null
 * while an override is not a valid amount.
 */
export function computeVariantPricePreview(
  product: ProductPricingFields,
  overrides: { costPrice: unknown; sellingPrice: unknown },
): VariantPricePreview | null {
  const toOverride = (value: unknown): number | null | "invalid" => {
    if (value === null || value === undefined || value === "") return null;
    return isWholeAmount(value) ? value : "invalid";
  };
  const costPrice = toOverride(overrides.costPrice);
  const sellingPrice = toOverride(overrides.sellingPrice);
  if (costPrice === "invalid" || sellingPrice === "invalid") return null;
  try {
    const issues = validateVariantPricing(product, { costPrice, sellingPrice });
    const resolved = resolveVariantPricing(product, { costPrice, sellingPrice });
    return {
      sellingPrice: resolved.sellingPrice,
      costPrice: resolved.costPrice,
      finalPrice: Math.max(0, resolved.finalPrice),
      issues,
    };
  } catch {
    return null;
  }
}

// ───────────── Uploads ─────────────

export const ACCEPTED_IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp", "image/avif"] as const;
/** `accept` attribute for photo file inputs. */
export const IMAGE_ACCEPT = ACCEPTED_IMAGE_TYPES.join(",");
export const MAX_IMAGE_MB = Math.round(UPLOAD_LIMITS.maxImageBytes / (1024 * 1024));

/** Checks a picked file before uploading it; returns a friendly problem or null. */
export function checkImageFile(file: { name: string; type: string; size: number }): string | null {
  const name = file.name || "This file";
  if (file.size === 0) return `"${name}" is empty. Please choose another photo.`;
  // Some systems report no type for valid photos (e.g. AVIF); the server checks the actual contents.
  if (file.type && !(ACCEPTED_IMAGE_TYPES as readonly string[]).includes(file.type)) {
    return `"${name}" is not a supported photo. Please use a JPG, PNG, WebP or AVIF image.`;
  }
  if (file.size > UPLOAD_LIMITS.maxImageBytes) {
    return `"${name}" is ${formatFileSize(file.size)}. Photos can be at most ${MAX_IMAGE_MB} MB — please choose a smaller one.`;
  }
  return null;
}

/** Friendly message for a failed photo upload (413 too large, 415 unsupported, 429 too many). */
export function uploadErrorMessage(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 413) {
      return `This photo is too large. Photos can be at most ${MAX_IMAGE_MB} MB — please choose a smaller one.`;
    }
    if (error.status === 415) {
      // The server explains what is wrong with the image ("must be at least 100×100 pixels", …).
      const specific = error.code === "UNSUPPORTED_MEDIA_TYPE" && !/content-type/i.test(error.message);
      return specific && error.message
        ? error.message
        : "This file is not a supported photo. Please use a JPG, PNG, WebP or AVIF image.";
    }
    if (error.status === 429) {
      return "Too many photos were uploaded in a short time. Please wait a few minutes and try again.";
    }
  }
  return getErrorMessage(error, "The photo could not be uploaded. Please try again.");
}

// ───────────── Form errors ─────────────

/** First error message in a (possibly nested) React Hook Form error object, e.g. `errors.tags[2]`. */
export function firstErrorMessage(error: unknown, depth = 0): string | undefined {
  if (!error || typeof error !== "object" || depth > 4) return undefined;
  const record = error as Record<string, unknown>;
  if (typeof record.message === "string" && record.message) return record.message;
  for (const [key, value] of Object.entries(record)) {
    if (key === "ref") continue;
    const message = firstErrorMessage(value, depth + 1);
    if (message) return message;
  }
  return undefined;
}
