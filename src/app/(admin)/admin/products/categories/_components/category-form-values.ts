/**
 * Category form ↔ API mapping (pure, client-safe; unit-tested in tests/unit/ui-catalog-forms.test.ts).
 * Create and edit share `createCategorySchema`; the edit form sends the result as a PATCH body where a
 * blank slug means "create it again from the name".
 */
import type { CreateCategory, CreateCategoryInput, UpdateCategoryInput } from "@/modules/categories/categories.schemas";
import type { CategoryDto } from "@/modules/categories/categories.types";

export type CategoryFormInput = CreateCategoryInput;
export type CategoryFormValues = CreateCategory;

export function emptyCategoryFormValues(): CategoryFormInput {
  return { name: "", slug: "", description: "", imageKey: null, displayOrder: 0, status: "ACTIVE" };
}

/** Archived categories are never edited in the form (they are restored first). */
export function categoryToFormValues(category: CategoryDto): CategoryFormInput {
  return {
    name: category.name,
    slug: category.slug,
    description: category.description ?? "",
    imageKey: category.imageKey,
    displayOrder: category.displayOrder,
    status: category.status === "ARCHIVED" ? "INACTIVE" : category.status,
  };
}

/** POST /categories body (a blank slug is generated from the name by the server). */
export function toCreateCategoryPayload(values: CategoryFormValues): CreateCategoryInput {
  return {
    name: values.name,
    slug: values.slug,
    description: values.description ?? null,
    imageKey: values.imageKey ?? null,
    displayOrder: values.displayOrder,
    status: values.status,
  };
}

/**
 * PATCH /categories/{id} body. `slug: null` asks the server to create it again from the name. Given the
 * category being edited, an unchanged image is left out: the server re-checks every image key it gets
 * (it must still exist in storage), which must not block a simple rename.
 */
export function toUpdateCategoryPayload(
  values: CategoryFormValues,
  current?: Pick<CategoryDto, "imageKey">,
): UpdateCategoryInput {
  const imageKey = values.imageKey ?? null;
  return {
    name: values.name,
    slug: values.slug ?? null,
    description: values.description ?? null,
    ...(current && imageKey === current.imageKey ? {} : { imageKey }),
    displayOrder: values.displayOrder,
    status: values.status,
  };
}
