/**
 * Reusable Zod schemas and helpers shared by client forms and server validation. Client-safe.
 */
import { z } from "zod";

import { MONEY_LIMITS, PAGINATION } from "@/config/constants";
import { isValidDateOnly } from "@/lib/datetime";

import { normalizePhone } from "./phone";

/** UUID (any version). */
export const idSchema = z.uuid({ error: "Invalid id." });

/**
 * Optional trimmed text; empty strings become undefined. `.optional()` comes last so the key is
 * optional in the parsed (output) type too, and an omitted key stays omitted.
 */
export function optionalText(max: number) {
  return z
    .string()
    .trim()
    .max(max, { error: `Must be at most ${max} characters.` })
    .transform((value) => (value === "" ? undefined : value))
    .optional();
}

/** Nullable trimmed text for PATCH payloads: "" → null (clears the field). */
export function nullableText(max: number) {
  return z
    .string()
    .trim()
    .max(max, { error: `Must be at most ${max} characters.` })
    .transform((value) => (value === "" ? null : value))
    .nullable()
    .optional();
}

export function requiredText(max: number, label = "This field") {
  return z
    .string({ error: `${label} is required.` })
    .trim()
    .min(1, { error: `${label} is required.` })
    .max(max, { error: `${label} must be at most ${max} characters.` });
}

/** Money in paise: a safe non-negative integer within the given maximum. */
export function paiseSchema(options: { min?: number; max?: number; label?: string } = {}) {
  const { min = 0, max = MONEY_LIMITS.maxOrderTotal, label = "Amount" } = options;
  return (
    z
      .number({ error: `${label} must be a number.` })
      // API amounts are integer paise; the UI's money inputs never send fractions of a paisa.
      .int({ error: `${label} cannot have more than 2 decimal places.` })
      .min(min, { error: min > 0 ? `${label} must be greater than zero.` : `${label} cannot be negative.` })
      .max(max, { error: `${label} is too large.` })
  );
}

/** Basis points (0–10000). */
export const bpsSchema = z
  .number()
  .int({ error: "Must be a whole number of basis points." })
  .min(0, { error: "Cannot be negative." })
  .max(10_000, { error: "Cannot exceed 100%." });

export const positiveIntSchema = (max: number, label = "Quantity") =>
  z
    .number({ error: `${label} must be a number.` })
    .int({ error: `${label} must be a whole number.` })
    .min(1, { error: `${label} must be at least 1.` })
    .max(max, { error: `${label} must be at most ${max}.` });

/** "YYYY-MM-DD" calendar date. */
export const dateOnlySchema = z.string().refine(isValidDateOnly, { error: "Use the format YYYY-MM-DD." });

/** ISO date-time string → Date. */
export const isoDateTimeSchema = z.iso
  .datetime({ offset: true, error: "Invalid date/time." })
  .transform((value) => new Date(value));

export const slugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, { error: "Slug is required." })
  .max(140, { error: "Slug is too long." })
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, { error: "Use lowercase letters, numbers and single hyphens." });

export const skuSchema = z
  .string()
  .trim()
  .toUpperCase()
  .min(2, { error: "SKU must be at least 2 characters." })
  .max(64, { error: "SKU is too long." })
  .regex(/^[A-Z0-9][A-Z0-9._-]*$/, { error: "SKU may contain letters, numbers, dot, dash and underscore." });

export const phoneSchema = z
  .string({ error: "Phone number is required." })
  .trim()
  .transform((value, ctx) => {
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({
        code: "custom",
        message: "Enter a valid phone number (10-digit Indian mobile or +country code).",
      });
      return z.NEVER;
    }
    return normalized;
  });

export const optionalPhoneSchema = z
  .string()
  .trim()
  .transform((value, ctx) => {
    if (!value) return undefined;
    const normalized = normalizePhone(value);
    if (!normalized) {
      ctx.addIssue({ code: "custom", message: "Enter a valid phone number." });
      return z.NEVER;
    }
    return normalized;
  })
  .optional();

export const emailSchema = z.email({ error: "Enter a valid email address." }).trim().toLowerCase().max(254);

export const optionalEmailSchema = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .transform((value, ctx) => {
    if (!value) return undefined;
    if (!z.email().safeParse(value).success) {
      ctx.addIssue({ code: "custom", message: "Enter a valid email address." });
      return z.NEVER;
    }
    return value;
  })
  .optional();

/** Indian PIN code (6 digits, first digit 1–9). */
export const indianPincodeSchema = z
  .string()
  .trim()
  .regex(/^[1-9][0-9]{5}$/, { error: "Enter a valid 6-digit PIN code." });

/** GSTIN: 2-digit state code + PAN (10) + entity + 'Z' + checksum. */
export const gstinSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, { error: "Enter a valid 15-character GSTIN." });

export const hsnSchema = z
  .string()
  .trim()
  .regex(/^[0-9]{4,8}$/, { error: "HSN code must be 4 to 8 digits." });

// ───────────── Pagination & list queries ─────────────

export const pageSchema = z.coerce.number().int().min(1).max(100_000).default(1);
export const pageSizeSchema = z.coerce
  .number()
  .int()
  .min(1)
  .max(PAGINATION.maxPageSize)
  .default(PAGINATION.defaultPageSize);

export const paginationQuerySchema = z.object({
  page: pageSchema,
  pageSize: pageSizeSchema,
});

export type PaginationQuery = z.output<typeof paginationQuerySchema>;

/** Optional search string from a query parameter. */
export const searchQuerySchema = z
  .string()
  .trim()
  .max(100)
  .optional()
  .transform((value) => (value ? value : undefined));

/** Query-string boolean ("true"/"false"/"1"/"0"). */
export const queryBooleanSchema = z
  .enum(["true", "false", "1", "0"])
  .optional()
  .transform((value) => (value === undefined ? undefined : value === "true" || value === "1"));

/** Date range filter in the business time zone (inclusive). */
export const dateRangeQuerySchema = z
  .object({
    from: dateOnlySchema.optional(),
    to: dateOnlySchema.optional(),
  })
  .refine((range) => !range.from || !range.to || range.from <= range.to, {
    error: "The end date must be on or after the start date.",
    path: ["to"],
  });

/** Idempotency-Key header value. */
export const idempotencyKeySchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{8,100}$/, { error: "Idempotency-Key must be 8-100 characters (letters, digits, _ or -)." });
