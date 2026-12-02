/**
 * The public catalog (pure, client-safe): what the shop website may show, and how
 * (docs/storefront-plan.md §4). Money is integer paise everywhere, as in the admin API.
 *
 * - The website shows only ACTIVE products in an ACTIVE category, with at least one ACTIVE variant
 *   (the admin can also sell INACTIVE products on WhatsApp; the website cannot).
 * - Stock is a status, never a number: "In stock", "Only a few left" (at the `fewLeftAt` shop rule or
 *   fewer) or "Sold out".
 */
import { computeFinalPrice, type DiscountKind } from "@/modules/products/pricing.rules";

/** Products per page of the public list (fixed: the client cannot ask for more). */
export const PUBLIC_PAGE_SIZE = 24;
/** The last page the public list serves (deeper pages are refused rather than scanned). */
export const PUBLIC_MAX_PAGE = 200;
/** Lines and units in one cart quote. */
export const PUBLIC_CART_LIMITS = { maxLines: 30, maxQuantity: 10 } as const;
/** The longest search text, and the most words of it that are matched. */
export const PUBLIC_SEARCH_MAX = 60;
export const PUBLIC_SEARCH_MAX_WORDS = 5;

/** The words of a search (lower case, at most `PUBLIC_SEARCH_MAX_WORDS`, each matched on its own). */
export function searchWords(text: string | undefined): string[] {
  if (!text) return [];
  return [...new Set(text.toLowerCase().split(/\s+/).filter(Boolean))].slice(0, PUBLIC_SEARCH_MAX_WORDS);
}

export const PUBLIC_SORTS = ["newest", "price_asc", "price_desc"] as const;
export type PublicSort = (typeof PUBLIC_SORTS)[number];

export const STOCK_STATUSES = ["IN_STOCK", "FEW_LEFT", "SOLD_OUT"] as const;
export type StockStatus = (typeof STOCK_STATUSES)[number];

export const STOCK_STATUS_LABELS: Record<StockStatus, string> = {
  IN_STOCK: "In stock",
  FEW_LEFT: "Only a few left",
  SOLD_OUT: "Sold out",
};

/** Stock as the website shows it. `fewLeftAt` 0 never says "Only a few left". */
export function stockStatus(available: number, fewLeftAt: number): StockStatus {
  if (available <= 0) return "SOLD_OUT";
  if (available <= fewLeftAt) return "FEW_LEFT";
  return "IN_STOCK";
}

/** A product's stock status over its active variants: what can still be bought of it in all. */
export function productStockStatus(availablePerVariant: readonly number[], fewLeftAt: number): StockStatus {
  const total = availablePerVariant.reduce((sum, available) => sum + Math.max(0, available), 0);
  return stockStatus(total, fewLeftAt);
}

/** A product shows as "New" on the website for this many days after it was added. */
export const NEW_FOR_DAYS = 14;

export function isNewProduct(createdAt: Date, now: Date): boolean {
  const age = now.getTime() - createdAt.getTime();
  return age >= 0 && age < NEW_FOR_DAYS * 24 * 60 * 60 * 1000;
}

/** Colour dots a product card shows at most (its other colours are on the product page). */
export const MAX_CARD_COLORS = 6;

/** Values one list filter (fabric, colour, saree type, occasion) may combine. */
export const MAX_FILTER_VALUES = 10;

/** The whole-percent discount from the MRP to the price, rounded down so it never overstates (0 = none). */
export function discountPercent(mrp: number, price: number): number {
  if (mrp <= 0 || price >= mrp) return 0;
  return Math.floor(((mrp - price) * 100) / mrp);
}

export interface PublicPricingSource {
  mrp: number;
  sellingPrice: number;
  discountType: DiscountKind;
  discountValue: number;
}

/** A variant's price for customers: its own selling price (else the product's) less the product discount. */
export function publicVariantPrice(product: PublicPricingSource, variantSellingPrice: number | null): number {
  return computeFinalPrice(variantSellingPrice ?? product.sellingPrice, product.discountType, product.discountValue);
}

/**
 * True when a variant's stored prices can be charged: a positive selling price at most the MRP, and a
 * discount below it (what order totals require). Anything else is not sold on the website.
 */
export function isChargeable(prices: { sellingPrice: number; discountPerUnit: number; mrp: number }): boolean {
  const { sellingPrice, discountPerUnit, mrp } = prices;
  return (
    Number.isSafeInteger(sellingPrice) &&
    sellingPrice > 0 &&
    sellingPrice <= mrp &&
    discountPerUnit >= 0 &&
    discountPerUnit < sellingPrice
  );
}

/** Indian PIN code: six digits, the first not 0. */
export const PINCODE_PATTERN = /^[1-9][0-9]{5}$/;

export function isValidPincode(value: string): boolean {
  return PINCODE_PATTERN.test(value);
}
