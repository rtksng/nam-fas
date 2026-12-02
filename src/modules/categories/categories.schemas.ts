/**
 * Category input validation (client-safe: used by the API handlers and the admin forms).
 */
import { z } from "zod";

import { CategoryStatus } from "@/generated/prisma/enums";
import {
  nullableText,
  paginationQuerySchema,
  requiredText,
  searchQuerySchema,
  slugSchema,
} from "@/lib/validation/common";

import { CATEGORY_LIMITS, CATEGORY_SORTS, EDITABLE_CATEGORY_STATUSES, normalizeCategoryName } from "./categories.rules";

const nameSchema = requiredText(CATEGORY_LIMITS.nameMaxLength, "Category name").transform(normalizeCategoryName);

/** Optional description; "" or null clears it. */
const descriptionSchema = nullableText(CATEGORY_LIMITS.descriptionMaxLength);

/**
 * Storage key returned by `POST /uploads` (purpose "category"); "" or null = no image. The service
 * checks that the key belongs to a category upload and that the file exists.
 */
const imageKeySchema = z
  .string({ error: "Image key must be a string." })
  .trim()
  .max(CATEGORY_LIMITS.imageKeyMaxLength, { error: "Image key is too long." })
  .nullable()
  .optional()
  .transform((value) => (value === "" ? null : value));

const displayOrderSchema = z
  .number({ error: "Display order must be a number." })
  .int({ error: "Display order must be a whole number." })
  .min(0, { error: "Display order cannot be negative." })
  .max(CATEGORY_LIMITS.displayOrderMax, { error: `Display order must be at most ${CATEGORY_LIMITS.displayOrderMax}.` });

const editableStatusSchema = z.enum(EDITABLE_CATEGORY_STATUSES, {
  error: "Status must be ACTIVE or INACTIVE. Use the archive action to archive a category.",
});

/** Create: a blank or null slug means "generate it from the name". */
const createSlugSchema = z
  .string({ error: "Slug must be a string." })
  .trim()
  .nullable()
  .optional()
  .transform((value) => (value ? value : undefined))
  .pipe(slugSchema.optional());

/** Update: omitted = keep (also on a rename); "" or null = make it again from the name. */
const updateSlugSchema = z
  .string({ error: "Slug must be a string." })
  .trim()
  .nullable()
  .optional()
  .transform((value) => (value === "" ? null : value))
  .pipe(slugSchema.nullable().optional());

/** `POST /categories`. */
export const createCategorySchema = z.object({
  name: nameSchema,
  slug: createSlugSchema,
  description: descriptionSchema,
  imageKey: imageKeySchema,
  displayOrder: displayOrderSchema.default(0),
  status: editableStatusSchema.default("ACTIVE"),
});

/**
 * `PATCH /categories/{id}`: any of the create fields. Setting `status` on an ARCHIVED category
 * restores it; archiving is only possible through `POST /categories/{id}/archive`.
 */
export const updateCategorySchema = z.object({
  name: nameSchema.optional(),
  slug: updateSlugSchema,
  description: descriptionSchema,
  imageKey: imageKeySchema,
  displayOrder: displayOrderSchema.optional(),
  status: editableStatusSchema.optional(),
});

/** Status filter: omitted = every non-archived category. Case-insensitive. */
const statusFilterSchema = z
  .string()
  .trim()
  .toUpperCase()
  .optional()
  .transform((value) => (value ? value : undefined))
  .pipe(z.enum(CategoryStatus, { error: "Status must be ACTIVE, INACTIVE or ARCHIVED." }).optional());

/** `GET /categories` query string. */
export const listCategoriesQuerySchema = paginationQuerySchema.extend({
  search: searchQuerySchema,
  status: statusFilterSchema,
  sort: z.enum(CATEGORY_SORTS, { error: "Sort must be displayOrder, name or createdAt." }).default("displayOrder"),
});

export type CreateCategoryInput = z.input<typeof createCategorySchema>;
export type CreateCategory = z.output<typeof createCategorySchema>;
export type UpdateCategoryInput = z.input<typeof updateCategorySchema>;
export type UpdateCategory = z.output<typeof updateCategorySchema>;
export type ListCategoriesQueryInput = z.input<typeof listCategoriesQuerySchema>;
export type ListCategoriesQuery = z.output<typeof listCategoriesQuerySchema>;
