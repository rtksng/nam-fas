import "server-only";

import { Prisma } from "@/generated/prisma/client";
import type { CategoryStatus } from "@/generated/prisma/enums";
import type { Tx } from "@/lib/db";
import { BusinessRuleError, ValidationError } from "@/lib/errors";
import { idSchema } from "@/lib/validation/common";

/**
 * Category primitives that run inside the caller's transaction (also used by the products module).
 *
 * Locking protocol (prevents ACTIVE products in archived categories):
 * - `archiveCategory` locks the category row FOR UPDATE and only then counts its ACTIVE products.
 * - Writers that put a product into a category or make a product ACTIVE call
 *   `assertCategoryAssignable`, which locks the row FOR SHARE until their transaction ends.
 * The two locks conflict, so either the archive sees the product, or the writer sees the archive.
 */

/** A category row read under a row lock (held until the transaction ends). */
export type LockedCategory = {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  imageKey: string | null;
  displayOrder: number;
  status: CategoryStatus;
  archivedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
};

interface RawCategoryRow {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  image_key: string | null;
  display_order: number;
  status: CategoryStatus;
  archived_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

/**
 * Reads a category and locks its row: `"update"` (FOR UPDATE) before changing the category itself,
 * `"share"` (FOR SHARE) for work that relies on it staying unarchived. Returns null when the id is
 * unknown or not a UUID.
 */
export async function lockCategory(
  tx: Tx,
  categoryId: string,
  mode: "update" | "share" = "update",
): Promise<LockedCategory | null> {
  if (!idSchema.safeParse(categoryId).success) return null;
  const lockClause = mode === "share" ? Prisma.sql`FOR SHARE` : Prisma.sql`FOR UPDATE`;
  const rows = await tx.$queryRaw<RawCategoryRow[]>`
    SELECT id, name, slug, description, image_key, display_order, status::text AS status, archived_at, created_at, updated_at
    FROM categories
    WHERE id = ${categoryId}::uuid
    ${lockClause}`;
  const row = rows[0];
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    imageKey: row.image_key,
    displayOrder: Number(row.display_order),
    status: row.status,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/**
 * Ensures products may be placed in the category (it exists and is not archived) and keeps it locked
 * FOR SHARE until the caller's transaction ends, so it cannot be archived concurrently. Call it
 * whenever a product is created, moved to another category or becomes ACTIVE.
 * Throws ValidationError (unknown category) or BusinessRuleError (archived category).
 */
export async function assertCategoryAssignable(tx: Tx, categoryId: string): Promise<LockedCategory> {
  const category = await lockCategory(tx, categoryId, "share");
  if (!category) {
    const message = "The selected category does not exist.";
    throw new ValidationError(message, [{ path: "categoryId", message }]);
  }
  if (category.status === "ARCHIVED") {
    const message = `The category "${category.name}" is archived. Choose another category or restore it first.`;
    throw new BusinessRuleError(message, { details: { issues: [{ path: "categoryId", message }] } });
  }
  return category;
}
