import { describe, expect, it } from "vitest";

import {
  archiveBlockedMessage,
  type CategorySnapshot,
  categorySlugBase,
  normalizeCategoryName,
  planCategoryUpdate,
  slugConflictMessage,
} from "@/modules/categories/categories.rules";
import {
  createCategorySchema,
  listCategoriesQuerySchema,
  updateCategorySchema,
} from "@/modules/categories/categories.schemas";

function issuesOf(result: { success: boolean; error?: { issues: { path: PropertyKey[]; message: string }[] } }) {
  return (result.error?.issues ?? []).map((issue) => ({
    path: issue.path.map(String).join("."),
    message: issue.message,
  }));
}

describe("createCategorySchema", () => {
  it("applies defaults and normalizes the name", () => {
    const parsed = createCategorySchema.parse({ name: "  Silk   Sarees \n" });
    expect(parsed).toEqual({ name: "Silk Sarees", displayOrder: 0, status: "ACTIVE" });
    expect(parsed.slug).toBeUndefined();
    expect(parsed.description ?? null).toBeNull();
    expect(parsed.imageKey ?? null).toBeNull();
  });

  it("normalizes a custom slug and treats blank or null slugs as 'generate'", () => {
    expect(createCategorySchema.parse({ name: "Kanjivaram", slug: "  Kanchi-Silk " }).slug).toBe("kanchi-silk");
    expect(createCategorySchema.parse({ name: "Kanjivaram", slug: "" }).slug).toBeUndefined();
    expect(createCategorySchema.parse({ name: "Kanjivaram", slug: "   " }).slug).toBeUndefined();
    expect(createCategorySchema.parse({ name: "Kanjivaram", slug: null }).slug).toBeUndefined();
  });

  it.each(["silk sarees", "-silk", "silk-", "silk--sarees", "silk_sarees", "सिल्क", "a".repeat(141)])(
    "rejects the slug %j",
    (slug) => {
      const result = createCategorySchema.safeParse({ name: "Silk", slug });
      expect(result.success).toBe(false);
      expect(issuesOf(result)[0]?.path).toBe("slug");
    },
  );

  it("requires a name of at most 120 characters", () => {
    expect(issuesOf(createCategorySchema.safeParse({}))[0]).toEqual({
      path: "name",
      message: "Category name is required.",
    });
    expect(issuesOf(createCategorySchema.safeParse({ name: "   " }))[0]).toEqual({
      path: "name",
      message: "Category name is required.",
    });
    expect(createCategorySchema.safeParse({ name: "a".repeat(120) }).success).toBe(true);
    expect(issuesOf(createCategorySchema.safeParse({ name: "a".repeat(121) }))[0]?.message).toBe(
      "Category name must be at most 120 characters.",
    );
  });

  it("limits the description to 2000 characters and maps blank values to null", () => {
    expect(createCategorySchema.parse({ name: "Silk", description: "  Pure mulberry silk.  " }).description).toBe(
      "Pure mulberry silk.",
    );
    expect(createCategorySchema.parse({ name: "Silk", description: "" }).description).toBeNull();
    expect(createCategorySchema.parse({ name: "Silk", description: null }).description).toBeNull();
    expect(createCategorySchema.safeParse({ name: "Silk", description: "x".repeat(2000) }).success).toBe(true);
    expect(issuesOf(createCategorySchema.safeParse({ name: "Silk", description: "x".repeat(2001) }))[0]?.path).toBe(
      "description",
    );
  });

  it("accepts an image key, and blank/null as 'no image'", () => {
    const key = "categories/2026/11/0b6f4c1e-1f0c-4d6b-9d55-2a3a9c1e9f00.webp";
    expect(createCategorySchema.parse({ name: "Silk", imageKey: ` ${key} ` }).imageKey).toBe(key);
    expect(createCategorySchema.parse({ name: "Silk", imageKey: "" }).imageKey).toBeNull();
    expect(createCategorySchema.parse({ name: "Silk", imageKey: null }).imageKey).toBeNull();
    expect(createCategorySchema.safeParse({ name: "Silk", imageKey: "x".repeat(513) }).success).toBe(false);
    expect(createCategorySchema.safeParse({ name: "Silk", imageKey: 42 }).success).toBe(false);
  });

  it("bounds the display order to whole numbers from 0 to 100000", () => {
    expect(createCategorySchema.parse({ name: "Silk", displayOrder: 100_000 }).displayOrder).toBe(100_000);
    for (const displayOrder of [-1, 100_001, 1.5, "3", Number.NaN]) {
      const result = createCategorySchema.safeParse({ name: "Silk", displayOrder });
      expect(result.success).toBe(false);
      expect(issuesOf(result)[0]?.path).toBe("displayOrder");
    }
  });

  it("allows ACTIVE/INACTIVE only and points to the archive action for ARCHIVED", () => {
    expect(createCategorySchema.parse({ name: "Silk", status: "INACTIVE" }).status).toBe("INACTIVE");
    const result = createCategorySchema.safeParse({ name: "Silk", status: "ARCHIVED" });
    expect(issuesOf(result)[0]).toEqual({
      path: "status",
      message: "Status must be ACTIVE or INACTIVE. Use the archive action to archive a category.",
    });
  });
});

describe("updateCategorySchema", () => {
  it("accepts an empty patch", () => {
    expect(updateCategorySchema.parse({})).toEqual({});
  });

  it("distinguishes keep (omitted), regenerate (blank/null) and explicit slugs", () => {
    expect(updateCategorySchema.parse({ name: "Silk" }).slug).toBeUndefined();
    expect(updateCategorySchema.parse({ slug: "" }).slug).toBeNull();
    expect(updateCategorySchema.parse({ slug: "  " }).slug).toBeNull();
    expect(updateCategorySchema.parse({ slug: null }).slug).toBeNull();
    expect(updateCategorySchema.parse({ slug: "Bridal-Collection" }).slug).toBe("bridal-collection");
    expect(updateCategorySchema.safeParse({ slug: "bridal collection" }).success).toBe(false);
  });

  it("clears nullable fields and validates the rest", () => {
    expect(updateCategorySchema.parse({ description: "", imageKey: "" })).toEqual({
      description: null,
      imageKey: null,
    });
    expect(updateCategorySchema.parse({ description: null, imageKey: null })).toEqual({
      description: null,
      imageKey: null,
    });
    expect(updateCategorySchema.safeParse({ name: "" }).success).toBe(false);
    expect(updateCategorySchema.safeParse({ displayOrder: -5 }).success).toBe(false);
    expect(updateCategorySchema.safeParse({ status: "ARCHIVED" }).success).toBe(false);
    expect(updateCategorySchema.parse({ status: "ACTIVE", displayOrder: 3 })).toEqual({
      status: "ACTIVE",
      displayOrder: 3,
    });
  });
});

describe("listCategoriesQuerySchema", () => {
  it("applies defaults", () => {
    expect(listCategoriesQuerySchema.parse({})).toEqual({ page: 1, pageSize: 20, sort: "displayOrder" });
  });

  it("coerces query-string values and normalizes the status", () => {
    expect(
      listCategoriesQuerySchema.parse({
        page: "2",
        pageSize: "50",
        status: "archived",
        search: "  silk ",
        sort: "name",
      }),
    ).toEqual({
      page: 2,
      pageSize: 50,
      status: "ARCHIVED",
      search: "silk",
      sort: "name",
    });
    expect(listCategoriesQuerySchema.parse({ status: "", search: "   " })).toEqual({
      page: 1,
      pageSize: 20,
      sort: "displayOrder",
    });
  });

  it("rejects unknown statuses, sorts and oversized pages", () => {
    expect(issuesOf(listCategoriesQuerySchema.safeParse({ status: "DELETED" }))[0]).toEqual({
      path: "status",
      message: "Status must be ACTIVE, INACTIVE or ARCHIVED.",
    });
    expect(issuesOf(listCategoriesQuerySchema.safeParse({ sort: "price" }))[0]?.path).toBe("sort");
    expect(listCategoriesQuerySchema.safeParse({ pageSize: "101" }).success).toBe(false);
    expect(listCategoriesQuerySchema.safeParse({ page: "0" }).success).toBe(false);
  });
});

describe("category rules", () => {
  const current: CategorySnapshot = {
    name: "Silk Sarees",
    slug: "silk-sarees",
    description: "Pure silk",
    imageKey: "categories/2026/11/old.webp",
    displayOrder: 2,
    status: "ACTIVE",
    archivedAt: null,
  };
  const archived: CategorySnapshot = { ...current, status: "ARCHIVED", archivedAt: new Date("2026-11-01T00:00:00Z") };

  it("normalizes names and picks a slug base", () => {
    expect(normalizeCategoryName("  Banarasi \t  Silk ")).toBe("Banarasi Silk");
    expect(categorySlugBase("Silk & Cotton")).toBe("Silk & Cotton");
    expect(categorySlugBase("Café Prints")).toBe("Café Prints");
    expect(categorySlugBase("साड़ी")).toBe("category");
    expect(categorySlugBase("★★★")).toBe("category");
  });

  it("plans nothing for an unchanged patch", () => {
    const plan = planCategoryUpdate(current, {
      name: "Silk Sarees",
      slug: "silk-sarees",
      description: "Pure silk",
      imageKey: current.imageKey,
      displayOrder: 2,
      status: "ACTIVE",
    });
    expect(plan).toEqual({ changes: {}, slug: { kind: "keep" }, restored: false, replacedImageKey: null });
    expect(planCategoryUpdate(current, {})).toEqual(plan);
  });

  it("keeps the slug on rename unless the client sends one", () => {
    expect(planCategoryUpdate(current, { name: "Silk Collection" })).toMatchObject({
      changes: { name: "Silk Collection" },
      slug: { kind: "keep" },
    });
    expect(planCategoryUpdate(current, { name: "Silk Collection", slug: "silk-sarees" }).slug).toEqual({
      kind: "keep",
    });
    expect(planCategoryUpdate(current, { name: "Silk Collection", slug: "silk" }).slug).toEqual({
      kind: "set",
      slug: "silk",
    });
    expect(planCategoryUpdate(current, { slug: "silk" }).slug).toEqual({ kind: "set", slug: "silk" });
  });

  it("regenerates from the current or new name when the slug is null", () => {
    expect(planCategoryUpdate(current, { slug: null }).slug).toEqual({ kind: "generate", from: "Silk Sarees" });
    expect(planCategoryUpdate(current, { slug: null, name: "Tussar Silk" }).slug).toEqual({
      kind: "generate",
      from: "Tussar Silk",
    });
  });

  it("restores an archived category when a status is set", () => {
    expect(planCategoryUpdate(archived, { status: "INACTIVE" })).toEqual({
      changes: { status: "INACTIVE", archivedAt: null },
      slug: { kind: "keep" },
      restored: true,
      replacedImageKey: null,
    });
    // Editing an archived category without a status keeps it archived.
    expect(planCategoryUpdate(archived, { displayOrder: 9 })).toMatchObject({
      changes: { displayOrder: 9 },
      restored: false,
    });
    // ACTIVE → INACTIVE is a plain status change.
    expect(planCategoryUpdate(current, { status: "INACTIVE" })).toMatchObject({
      changes: { status: "INACTIVE" },
      restored: false,
    });
    expect(planCategoryUpdate(current, { status: "INACTIVE" }).changes).not.toHaveProperty("archivedAt");
  });

  it("reports the replaced image key only when the image changes", () => {
    expect(planCategoryUpdate(current, { imageKey: "categories/2026/11/new.webp" })).toMatchObject({
      changes: { imageKey: "categories/2026/11/new.webp" },
      replacedImageKey: "categories/2026/11/old.webp",
    });
    expect(planCategoryUpdate(current, { imageKey: null })).toMatchObject({
      changes: { imageKey: null },
      replacedImageKey: current.imageKey,
    });
    expect(
      planCategoryUpdate({ ...current, imageKey: null }, { imageKey: "categories/2026/11/new.webp" }).replacedImageKey,
    ).toBeNull();
    expect(planCategoryUpdate(current, { description: null }).changes).toEqual({ description: null });
  });

  it("builds friendly conflict messages", () => {
    expect(slugConflictMessage("silk")).toBe('The web address name "silk" is already in use. Choose a different one.');
    expect(slugConflictMessage("silk", { name: "Silk Sarees", status: "ACTIVE" })).toBe(
      'The web address name "silk" is already used by the category "Silk Sarees". Choose a different one.',
    );
    expect(slugConflictMessage("silk", { name: "Old Silk", status: "ARCHIVED" })).toContain(
      'archived category "Old Silk"',
    );
    expect(archiveBlockedMessage(1)).toBe(
      "This category has 1 active product. Move it to another category or deactivate it before archiving the category.",
    );
    expect(archiveBlockedMessage(12)).toContain("has 12 active products");
  });
});
