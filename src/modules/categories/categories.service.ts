import "server-only";

import { CategoryStatus, type Prisma, ProductStatus } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { pageMeta, pageToSkipTake, type Paginated } from "@/lib/api/pagination";
import { db, type Db, type Tx, withTransaction } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { isUniqueViolation } from "@/lib/errors/prisma";
import { escapeLikePattern } from "@/lib/like-pattern";
import { logger } from "@/lib/logger";
import { uniqueSlug } from "@/lib/slug";
import { assertValidKey, getStorage } from "@/lib/storage";
import { deleteStoredImage, isKeyForPurpose, thumbnailKeyFor } from "@/lib/storage/images";
import { idSchema } from "@/lib/validation/common";
import { diffFields, recordAudit } from "@/modules/audit/audit.service";

import { lockCategory, type LockedCategory } from "./categories.core";
import {
  archiveBlockedMessage,
  CATEGORY_LIMITS,
  type CategorySort,
  categorySlugBase,
  planCategoryUpdate,
  slugConflictMessage,
} from "./categories.rules";
import type { CreateCategory, ListCategoriesQuery, UpdateCategory } from "./categories.schemas";
import type { CategoryDto, CategoryOptionDto } from "./categories.types";

/**
 * Category management (project.md §7, docs/api.md "Categories"). Categories are never deleted:
 * they are archived (blocked while they still hold ACTIVE products) and can be restored by PATCHing
 * their status. Slugs are unique; generated slugs get a numeric suffix (`silk-sarees-2`) when taken.
 */

/**
 * `uniqueSlug` may fall back to `<base>-<timestamp>` (+9 characters); generating from at most
 * 137 characters keeps even that within the 140-character column.
 */
const GENERATED_SLUG_MAX_LENGTH = CATEGORY_LIMITS.slugMaxLength - 3;
/** Concurrent requests generating the same slug retry; each retry sees the winner's slug. */
const MAX_SLUG_ATTEMPTS = 5;
const NON_ARCHIVED_STATUSES: CategoryStatus[] = [CategoryStatus.ACTIVE, CategoryStatus.INACTIVE];

const CATEGORY_SELECT = {
  id: true,
  name: true,
  slug: true,
  description: true,
  imageKey: true,
  displayOrder: true,
  status: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CategorySelect;

type CategoryRow = Prisma.CategoryGetPayload<{ select: typeof CATEGORY_SELECT }>;

const ORDER_BY: Record<CategorySort, Prisma.CategoryOrderByWithRelationInput[]> = {
  displayOrder: [{ displayOrder: "asc" }, { name: "asc" }, { id: "asc" }],
  name: [{ name: "asc" }, { id: "asc" }],
  createdAt: [{ createdAt: "desc" }, { id: "desc" }],
};

/** Fields compared for `category.updated` audit entries (no personal data in this table). */
const AUDITED_FIELDS = ["name", "slug", "description", "imageKey", "displayOrder", "status", "archivedAt"] as const;

interface ProductCounts {
  productCount: number;
  activeProductCount: number;
}

const NO_PRODUCTS: ProductCounts = { productCount: 0, activeProductCount: 0 };

// ───────────── Helpers ─────────────

function publicUrl(key: string): string | null {
  try {
    return getStorage().publicUrl(key);
  } catch {
    return null;
  }
}

function toCategoryDto(row: CategoryRow | LockedCategory, counts: ProductCounts = NO_PRODUCTS): CategoryDto {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    description: row.description,
    imageKey: row.imageKey,
    imageUrl: row.imageKey ? publicUrl(row.imageKey) : null,
    thumbnailUrl: row.imageKey ? publicUrl(thumbnailKeyFor(row.imageKey)) : null,
    displayOrder: row.displayOrder,
    status: row.status,
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    productCount: counts.productCount,
    activeProductCount: counts.activeProductCount,
  };
}

/** Non-archived / ACTIVE product counts for the given categories with a single GROUP BY. */
async function countProductsByCategory(client: Db, categoryIds: string[]): Promise<Map<string, ProductCounts>> {
  const counts = new Map<string, ProductCounts>();
  if (categoryIds.length === 0) return counts;
  const groups = await client.product.groupBy({
    by: ["categoryId", "status"],
    where: { categoryId: { in: categoryIds }, status: { not: ProductStatus.ARCHIVED } },
    _count: { _all: true },
  });
  for (const group of groups) {
    const entry = counts.get(group.categoryId) ?? { productCount: 0, activeProductCount: 0 };
    entry.productCount += group._count._all;
    if (group.status === ProductStatus.ACTIVE) entry.activeProductCount += group._count._all;
    counts.set(group.categoryId, entry);
  }
  return counts;
}

async function countProducts(client: Db, categoryId: string): Promise<ProductCounts> {
  return (await countProductsByCategory(client, [categoryId])).get(categoryId) ?? NO_PRODUCTS;
}

function invalidImage(message: string): ValidationError {
  return new ValidationError(message, [{ path: "imageKey", message }]);
}

/** The key must come from a category upload (`POST /uploads`, purpose "category") and the file must exist. */
async function assertCategoryImageAvailable(key: string): Promise<void> {
  let valid = isKeyForPurpose(key, "category");
  if (valid) {
    try {
      assertValidKey(key);
    } catch {
      valid = false;
    }
  }
  if (!valid) throw invalidImage("This image was not uploaded as a category image. Please upload the image again.");
  const stored = await getStorage().exists(key);
  if (!stored) throw invalidImage("The uploaded image could not be found. Please upload it again.");
}

/** Deletes an image (and thumbnail) that no category references any more. Best effort, after commit. */
async function deleteImageIfUnused(key: string): Promise<void> {
  try {
    const stillUsed = await db.category.count({ where: { imageKey: key } });
    if (stillUsed === 0) await deleteStoredImage(key);
  } catch (error) {
    logger.warn("category image cleanup failed", { key, error });
  }
}

function findSlugOwner(client: Db, slug: string, excludeId?: string) {
  return client.category.findFirst({
    where: { slug, ...(excludeId && { id: { not: excludeId } }) },
    select: { name: true, status: true },
  });
}

function slugConflict(slug: string, owner: { name: string; status: CategoryStatus } | null): ConflictError {
  const message = slugConflictMessage(slug, owner);
  return new ConflictError(message, { details: { issues: [{ path: "slug", message }] } });
}

async function assertSlugAvailable(tx: Tx, slug: string, excludeId?: string): Promise<void> {
  const owner = await findSlugOwner(tx, slug, excludeId);
  if (owner) throw slugConflict(slug, owner);
}

/** First free slug for `name` (`base`, `base-2`, …), ignoring the category being edited. */
function generateCategorySlug(tx: Tx, name: string, excludeId?: string): Promise<string> {
  return uniqueSlug(
    categorySlugBase(name),
    async (candidate) => (await findSlugOwner(tx, candidate, excludeId)) !== null,
    GENERATED_SLUG_MAX_LENGTH,
  );
}

/**
 * Runs `operation` (a whole transaction) and handles slug unique-violation races: when a concurrent
 * request commits the same *generated* slug first, the transaction is retried and picks the next
 * free one; a *requested* slug that loses the race becomes a friendly 409.
 */
async function retryOnSlugCollision<T>(
  requestedSlug: string | null | undefined,
  operation: () => Promise<T>,
): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      if (!isUniqueViolation(error, "slug")) throw error;
      if (typeof requestedSlug === "string") {
        throw slugConflict(requestedSlug, await findSlugOwner(db, requestedSlug));
      }
      if (attempt >= MAX_SLUG_ATTEMPTS) {
        throw new ConflictError("A unique slug could not be generated. Please try again or enter a slug.", {
          cause: error,
        });
      }
    }
  }
}

// ───────────── Queries ─────────────

/**
 * Lists categories: non-archived by default, or only the requested status. `search` matches the
 * name (case-insensitive substring). Each row carries product counts for its category.
 */
export async function listCategories(query: ListCategoriesQuery): Promise<Paginated<CategoryDto>> {
  const where: Prisma.CategoryWhereInput = {
    status: query.status ?? { in: NON_ARCHIVED_STATUSES },
    ...(query.search && { name: { contains: escapeLikePattern(query.search), mode: "insensitive" } }),
  };
  const { skip, take } = pageToSkipTake(query.page, query.pageSize);
  const [total, rows] = await Promise.all([
    db.category.count({ where }),
    db.category.findMany({ where, orderBy: ORDER_BY[query.sort], skip, take, select: CATEGORY_SELECT }),
  ]);
  const counts = await countProductsByCategory(
    db,
    rows.map((row) => row.id),
  );
  return {
    data: rows.map((row) => toCategoryDto(row, counts.get(row.id))),
    meta: pageMeta(query.page, query.pageSize, total),
  };
}

/** Every non-archived category (ACTIVE and INACTIVE) for pickers, ordered by display order then name. */
export async function listActiveCategoryOptions(): Promise<CategoryOptionDto[]> {
  return db.category.findMany({
    where: { status: { in: NON_ARCHIVED_STATUSES } },
    select: { id: true, name: true, status: true },
    orderBy: ORDER_BY.displayOrder,
  });
}

/** One category (any status) with its product counts. Throws NotFoundError. */
export async function getCategory(id: string): Promise<CategoryDto> {
  if (!idSchema.safeParse(id).success) throw new NotFoundError("Category");
  const row = await db.category.findUnique({ where: { id }, select: CATEGORY_SELECT });
  if (!row) throw new NotFoundError("Category");
  return toCategoryDto(row, await countProducts(db, id));
}

// ───────────── Commands ─────────────

/**
 * Creates a category. The slug is generated from the name when omitted; a requested slug that is
 * already used → ConflictError. `imageKey` must be an existing category upload.
 */
export async function createCategory(input: CreateCategory, ctx: ServiceContext): Promise<CategoryDto> {
  const imageKey = input.imageKey ?? null;
  if (imageKey) await assertCategoryImageAvailable(imageKey);

  return retryOnSlugCollision(input.slug, () =>
    withTransaction(async (tx) => {
      let slug: string;
      if (input.slug) {
        await assertSlugAvailable(tx, input.slug);
        slug = input.slug;
      } else {
        slug = await generateCategorySlug(tx, input.name);
      }

      const row = await tx.category.create({
        data: {
          name: input.name,
          slug,
          description: input.description ?? null,
          imageKey,
          displayOrder: input.displayOrder,
          status: input.status,
        },
        select: CATEGORY_SELECT,
      });

      await recordAudit(tx, ctx, {
        action: "category.created",
        entityType: "category",
        entityId: row.id,
        summary: `Created category "${row.name}"`,
        changes: {
          name: row.name,
          slug: row.slug,
          status: row.status,
          displayOrder: row.displayOrder,
          imageKey: row.imageKey,
        },
      });
      return toCategoryDto(row);
    }),
  );
}

/**
 * Updates a category (PATCH semantics; unchanged fields are ignored and an unchanged payload writes
 * nothing). Renaming keeps the slug (the shop's links stay valid); `slug: null` makes it again from
 * the name. `status` on an ARCHIVED category restores it. A replaced or removed image is deleted from
 * storage after the commit.
 */
export async function updateCategory(id: string, input: UpdateCategory, ctx: ServiceContext): Promise<CategoryDto> {
  // Only a new image must exist in storage: re-sending the current key (even if its file went missing)
  // must not block a rename.
  if (input.imageKey) {
    const existing = await db.category.findUnique({ where: { id }, select: { imageKey: true } });
    if (input.imageKey !== existing?.imageKey) await assertCategoryImageAvailable(input.imageKey);
  }

  const result = await retryOnSlugCollision(input.slug, () =>
    withTransaction(async (tx) => {
      const current = await lockCategory(tx, id, "update");
      if (!current) throw new NotFoundError("Category");
      const plan = planCategoryUpdate(current, input);

      let slug = current.slug;
      if (plan.slug.kind === "set") {
        await assertSlugAvailable(tx, plan.slug.slug, id);
        slug = plan.slug.slug;
      } else if (plan.slug.kind === "generate") {
        slug = await generateCategorySlug(tx, plan.slug.from, id);
      }

      const data = { ...plan.changes, ...(slug !== current.slug && { slug }) };
      const counts = await countProducts(tx, id);
      if (Object.keys(data).length === 0) {
        return { category: toCategoryDto(current, counts), replacedImageKey: null };
      }

      const row = await tx.category.update({ where: { id }, data, select: CATEGORY_SELECT });
      const changes = diffFields(current, data, AUDITED_FIELDS);
      await recordAudit(tx, ctx, {
        action: "category.updated",
        entityType: "category",
        entityId: id,
        summary: plan.restored
          ? `Restored category "${row.name}" from the archive (status ${row.status})`
          : `Updated category "${row.name}": ${Object.keys(changes).join(", ")}`,
        changes,
      });
      return { category: toCategoryDto(row, counts), replacedImageKey: plan.replacedImageKey };
    }),
  );

  if (result.replacedImageKey) await deleteImageIfUnused(result.replacedImageKey);
  return result.category;
}

/**
 * Archives a category (status ARCHIVED + archivedAt). Refused with ConflictError while the category
 * still has ACTIVE products. Archiving an archived category is a no-op.
 */
export async function archiveCategory(id: string, ctx: ServiceContext): Promise<CategoryDto> {
  return withTransaction(async (tx) => {
    const current = await lockCategory(tx, id, "update");
    if (!current) throw new NotFoundError("Category");
    // Counted after taking the lock: writers holding the category's share lock have committed by now.
    const counts = await countProducts(tx, id);
    if (current.status === CategoryStatus.ARCHIVED) return toCategoryDto(current, counts);
    if (counts.activeProductCount > 0) {
      throw new ConflictError(archiveBlockedMessage(counts.activeProductCount), {
        details: { activeProductCount: counts.activeProductCount },
      });
    }

    const row = await tx.category.update({
      where: { id },
      data: { status: CategoryStatus.ARCHIVED, archivedAt: new Date() },
      select: CATEGORY_SELECT,
    });
    await recordAudit(tx, ctx, {
      action: "category.archived",
      entityType: "category",
      entityId: id,
      summary: `Archived category "${row.name}"`,
      changes: { status: { from: current.status, to: row.status } },
    });
    return toCategoryDto(row, counts);
  });
}
