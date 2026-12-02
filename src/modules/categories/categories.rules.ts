/**
 * Pure category rules (client-safe, no I/O): limits, list sort options, PATCH planning and the
 * user-facing conflict messages. See docs/api.md ("Categories") and project.md §7.
 */
import type { CategoryStatus } from "@/generated/prisma/enums";

export const CATEGORY_LIMITS = {
  nameMaxLength: 120,
  /** Matches the `categories.slug` VARCHAR(140) column. */
  slugMaxLength: 140,
  descriptionMaxLength: 2_000,
  imageKeyMaxLength: 512,
  displayOrderMax: 100_000,
} as const;

/** Statuses the admin can pick when creating/editing; ARCHIVED is reached only via the archive action. */
export const EDITABLE_CATEGORY_STATUSES = ["ACTIVE", "INACTIVE"] as const;
export type EditableCategoryStatus = (typeof EDITABLE_CATEGORY_STATUSES)[number];

/** Sort options of `GET /categories` (displayOrder and name ascending, createdAt newest first). */
export const CATEGORY_SORTS = ["displayOrder", "name", "createdAt"] as const;
export type CategorySort = (typeof CATEGORY_SORTS)[number];

/** Slug base used when a name contains no Latin letters or digits (e.g. "साड़ी"). */
export const FALLBACK_CATEGORY_SLUG_BASE = "category";

/** Trims a category name and collapses inner runs of whitespace ("Silk   Sarees" → "Silk Sarees"). */
export function normalizeCategoryName(name: string): string {
  return name.trim().replace(/\s+/g, " ");
}

/** Text a slug is generated from: the name itself, or "category" when it has no Latin letters/digits. */
export function categorySlugBase(name: string): string {
  return /[A-Za-z0-9]/.test(name.normalize("NFKD")) ? name : FALLBACK_CATEGORY_SLUG_BASE;
}

/** The persisted fields of a category that a PATCH can change (plus its archive marker). */
export type CategorySnapshot = {
  name: string;
  slug: string;
  description: string | null;
  imageKey: string | null;
  displayOrder: number;
  status: CategoryStatus;
  archivedAt: Date | null;
};

/** Validated PATCH payload (output of `updateCategorySchema`). */
export type CategoryPatch = {
  name?: string;
  /** New slug; `null` = make it again from the (new) name; omitted = keep (also when the name changes). */
  slug?: string | null;
  description?: string | null;
  imageKey?: string | null;
  displayOrder?: number;
  status?: EditableCategoryStatus;
};

export type SlugPlan =
  /** Leave the slug as it is. */
  | { kind: "keep" }
  /** Use the slug the client sent (must be free). */
  | { kind: "set"; slug: string }
  /** Generate a unique slug from this text. */
  | { kind: "generate"; from: string };

export interface CategoryUpdatePlan {
  /** Column values that differ from the current row (the slug is decided separately, see `slug`). */
  changes: Partial<Omit<CategorySnapshot, "slug">>;
  slug: SlugPlan;
  /** True when an ARCHIVED category is moved back to ACTIVE/INACTIVE (archivedAt is cleared). */
  restored: boolean;
  /** The previous image key when the image is replaced or removed (its files can be deleted after commit). */
  replacedImageKey: string | null;
}

/**
 * Decides what a PATCH changes. Only fields that differ from `current` are included, so an
 * unchanged payload yields no changes. Slug rules: an explicit slug wins; `slug: null` makes it again
 * from the (new) name; otherwise it stays, even when the name changes, so the shop's links (and search
 * engines' copies of them) keep working, as with products.
 */
export function planCategoryUpdate(current: CategorySnapshot, patch: CategoryPatch): CategoryUpdatePlan {
  const changes: Partial<Omit<CategorySnapshot, "slug">> = {};
  if (patch.name !== undefined && patch.name !== current.name) changes.name = patch.name;
  if (patch.description !== undefined && patch.description !== current.description)
    changes.description = patch.description;
  if (patch.imageKey !== undefined && patch.imageKey !== current.imageKey) changes.imageKey = patch.imageKey;
  if (patch.displayOrder !== undefined && patch.displayOrder !== current.displayOrder)
    changes.displayOrder = patch.displayOrder;

  let restored = false;
  if (patch.status !== undefined && patch.status !== current.status) {
    changes.status = patch.status;
    if (current.status === "ARCHIVED") {
      changes.archivedAt = null;
      restored = true;
    }
  }

  let slug: SlugPlan = { kind: "keep" };
  if (typeof patch.slug === "string") {
    if (patch.slug !== current.slug) slug = { kind: "set", slug: patch.slug };
  } else if (patch.slug === null) {
    slug = { kind: "generate", from: changes.name ?? current.name };
  }

  return {
    changes,
    slug,
    restored,
    replacedImageKey: changes.imageKey !== undefined ? current.imageKey : null,
  };
}

/** Message for a slug that already belongs to another category. */
export function slugConflictMessage(slug: string, owner?: { name: string; status: CategoryStatus } | null): string {
  if (!owner) return `The web address name "${slug}" is already in use. Choose a different one.`;
  if (owner.status === "ARCHIVED") {
    return `The web address name "${slug}" is already used by the archived category "${owner.name}". Choose a different one or restore that category.`;
  }
  return `The web address name "${slug}" is already used by the category "${owner.name}". Choose a different one.`;
}

/** Message shown when a category cannot be archived because it still has ACTIVE products. */
export function archiveBlockedMessage(activeProductCount: number): string {
  return activeProductCount === 1
    ? "This category has 1 active product. Move it to another category or deactivate it before archiving the category."
    : `This category has ${activeProductCount} active products. Move them to another category or deactivate them before archiving the category.`;
}
