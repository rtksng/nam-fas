/**
 * Request schemas of the public catalog API (`/api/public/...`; client-safe). Unknown query parameters
 * are ignored; prices are paise.
 */
import { z } from "zod";

import { idSchema } from "@/lib/validation/common";

import {
  MAX_FILTER_VALUES,
  PINCODE_PATTERN,
  PUBLIC_CART_LIMITS,
  PUBLIC_MAX_PAGE,
  PUBLIC_SEARCH_MAX,
  PUBLIC_SORTS,
} from "./catalog.rules";

/** An optional filter value: trimmed, blank = not set. */
function filterText(max: number) {
  return z
    .string()
    .trim()
    .max(max, { error: `At most ${max} characters.` })
    .optional()
    .transform((value) => (value ? value : undefined));
}

/** The values of one list filter: trimmed, blanks dropped, each once (whatever its case). */
function distinctValues(values: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of values) {
    const text = entry.trim();
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    result.push(text);
  }
  return result;
}

/**
 * An optional list filter (a product matches any of its values): one value, values joined by "|" (the
 * HTTP API's query string), or a list (the shop's pages). At most MAX_FILTER_VALUES values of at most
 * `max` characters; none = not set.
 */
function filterList(max: number) {
  const tooMany = `Choose at most ${MAX_FILTER_VALUES} values.`;
  return z
    .union([
      z.string().max(MAX_FILTER_VALUES * (max + 1), { error: tooMany }),
      z
        .array(z.string().max(max, { error: `At most ${max} characters.` }))
        .max(MAX_FILTER_VALUES * 5, { error: tooMany }),
    ])
    .optional()
    .transform((value) => distinctValues(value === undefined ? [] : Array.isArray(value) ? value : value.split("|")))
    .pipe(
      z.array(z.string().max(max, { error: `At most ${max} characters.` })).max(MAX_FILTER_VALUES, { error: tooMany }),
    )
    .transform((values) => (values.length > 0 ? values : undefined));
}

/** "true"/"1" = on; anything else (or nothing) = off. */
const flagSchema = z
  .string()
  .optional()
  .transform((value) => value === "true" || value === "1");

const pricePaiseSchema = z.coerce
  .number({ error: "Enter a price in paise." })
  .int({ error: "Enter a price in whole paise." })
  .min(0, { error: "A price cannot be negative." })
  .max(100_000_000, { error: "That price is too large." })
  .optional();

/** A product's or category's web address name (lower-case letters, numbers, single hyphens). */
export const publicSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, { error: "Enter an address name." })
  .max(220, { error: "That address is too long." })
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Not a valid address name." });

/** GET /api/public/products. */
export const publicProductsQuerySchema = z
  .object({
    /** Search words: each must appear in the name, fabric, colour, saree type or category name. */
    q: filterText(PUBLIC_SEARCH_MAX),
    category: publicSlugSchema.optional(),
    fabric: filterList(80),
    color: filterList(60),
    sareeType: filterList(80),
    occasion: filterList(40),
    minPrice: pricePaiseSchema,
    maxPrice: pricePaiseSchema,
    featured: flagSchema,
    inStock: flagSchema,
    sort: z.enum(PUBLIC_SORTS, { error: `Sort by ${PUBLIC_SORTS.join(", ")}.` }).default("newest"),
    page: z.coerce
      .number({ error: "Enter a page number." })
      .int({ error: "Enter a whole page number." })
      .min(1, { error: "Pages start at 1." })
      .max(PUBLIC_MAX_PAGE, { error: `There are at most ${PUBLIC_MAX_PAGE} pages.` })
      .default(1),
  })
  .refine((query) => query.minPrice === undefined || query.maxPrice === undefined || query.minPrice <= query.maxPrice, {
    path: ["maxPrice"],
    error: "The highest price must be at least the lowest.",
  });

/** GET /api/public/filters. */
export const publicFiltersQuerySchema = z.object({ category: publicSlugSchema.optional() });

/** GET /api/public/products/{slug}. */
export const publicProductParamsSchema = z.object({ slug: publicSlugSchema });

/** GET /api/public/delivery. */
export const deliveryQuerySchema = z.object({
  pincode: z
    .string({ error: "Enter a PIN code." })
    .trim()
    .regex(PINCODE_PATTERN, { error: "Enter a 6-digit PIN code." }),
});

/** POST /api/public/cart/quote. */
export const cartQuoteSchema = z.object({
  items: z
    .array(
      z.object({
        variantId: idSchema,
        quantity: z
          .number({ error: "Enter a quantity." })
          .int({ error: "Enter a whole number." })
          .min(1, { error: "At least 1." })
          .max(PUBLIC_CART_LIMITS.maxQuantity, { error: `At most ${PUBLIC_CART_LIMITS.maxQuantity} of one item.` }),
      }),
      { error: "Add at least one item." },
    )
    .min(1, { error: "Add at least one item." })
    .max(PUBLIC_CART_LIMITS.maxLines, { error: `A cart can hold at most ${PUBLIC_CART_LIMITS.maxLines} items.` })
    .refine((items) => new Set(items.map((item) => item.variantId)).size === items.length, {
      error: "The same item appears more than once.",
    }),
  paymentMode: z.enum(["PREPAID", "COD"], { error: "Choose PREPAID or COD." }).default("PREPAID"),
});

export type PublicProductsQuery = z.output<typeof publicProductsQuerySchema>;
export type PublicFiltersQuery = z.output<typeof publicFiltersQuerySchema>;
export type CartQuote = z.output<typeof cartQuoteSchema>;
export type CartQuoteInput = z.input<typeof cartQuoteSchema>;
