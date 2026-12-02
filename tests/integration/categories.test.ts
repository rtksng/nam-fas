import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db, type Tx, withTransaction } from "@/lib/db";
import { BusinessRuleError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { assertCategoryAssignable, lockCategory } from "@/modules/categories/categories.core";
import {
  createCategorySchema,
  type CreateCategoryInput,
  listCategoriesQuerySchema,
  type ListCategoriesQueryInput,
  updateCategorySchema,
  type UpdateCategoryInput,
} from "@/modules/categories/categories.schemas";
import {
  archiveCategory,
  createCategory,
  getCategory,
  listActiveCategoryOptions,
  listCategories,
  updateCategory,
} from "@/modules/categories/categories.service";

import { installTemporaryCategoryStorage, storedImageExists, storeUploadedImage } from "../helpers/categories-storage";
import { adminContext } from "../helpers/context";
import { makeProduct } from "../helpers/factories";

installTemporaryCategoryStorage();

let ctx: ServiceContext;

beforeEach(async () => {
  ctx = await adminContext();
});

const create = (input: CreateCategoryInput) => createCategory(createCategorySchema.parse(input), ctx);
const update = (id: string, input: UpdateCategoryInput) => updateCategory(id, updateCategorySchema.parse(input), ctx);
const list = (query: ListCategoriesQueryInput = {}) => listCategories(listCategoriesQuerySchema.parse(query));

/** Settles a promise into its value or its error (keeps rejections handled while other work runs). */
function settle<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

async function auditEntries(entityId: string) {
  return db.auditLog.findMany({ where: { entityType: "category", entityId }, orderBy: { createdAt: "asc" } });
}

async function archivedProduct(categoryId: string) {
  const { product } = await makeProduct({ categoryId, status: "INACTIVE" });
  await db.product.update({ where: { id: product.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });
  return product;
}

/** Inserts an ACTIVE product with valid pricing inside the caller's transaction. */
async function insertActiveProduct(tx: Tx, categoryId: string) {
  const suffix = randomUUID().slice(0, 8).toUpperCase();
  return tx.product.create({
    data: {
      productCode: `PRD-T-${suffix}`,
      name: `Saree ${suffix}`,
      slug: `saree-${suffix.toLowerCase()}`,
      sku: `SKU-${suffix}`,
      categoryId,
      status: "ACTIVE",
      costPrice: 50_000,
      mrp: 100_000,
      sellingPrice: 100_000,
      finalPrice: 100_000,
    },
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("createCategory", () => {
  it("generates the slug from the name and records an audit entry", async () => {
    const category = await create({ name: "  Silk   Sarees ", description: "Pure mulberry silk" });
    expect(category).toMatchObject({
      name: "Silk Sarees",
      slug: "silk-sarees",
      description: "Pure mulberry silk",
      imageKey: null,
      imageUrl: null,
      thumbnailUrl: null,
      displayOrder: 0,
      status: "ACTIVE",
      archivedAt: null,
      productCount: 0,
      activeProductCount: 0,
    });
    expect(typeof category.createdAt).toBe("string");
    expect(new Date(category.createdAt).toISOString()).toBe(category.createdAt);

    const stored = await db.category.findUniqueOrThrow({ where: { id: category.id } });
    expect(stored).toMatchObject({ name: "Silk Sarees", slug: "silk-sarees", status: "ACTIVE", archivedAt: null });

    const audit = await auditEntries(category.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      action: "category.created",
      adminId: ctx.adminId,
      summary: 'Created category "Silk Sarees"',
      changes: { name: "Silk Sarees", slug: "silk-sarees", status: "ACTIVE", displayOrder: 0, imageKey: null },
    });
  });

  it("uses a custom slug, display order and status", async () => {
    const category = await create({
      name: "Kanjivaram Sarees",
      slug: "Kanchipuram-Silk",
      displayOrder: 7,
      status: "INACTIVE",
    });
    expect(category).toMatchObject({ slug: "kanchipuram-silk", displayOrder: 7, status: "INACTIVE" });
  });

  it("adds a numeric suffix when the generated slug is taken", async () => {
    const first = await create({ name: "Cotton Sarees" });
    const second = await create({ name: "Cotton sarees" });
    const third = await create({ name: "COTTON SAREES!" });
    expect([first.slug, second.slug, third.slug]).toEqual(["cotton-sarees", "cotton-sarees-2", "cotton-sarees-3"]);
  });

  it("builds slugs from ampersands and falls back for names without Latin letters", async () => {
    expect((await create({ name: "Silk & Cotton" })).slug).toBe("silk-and-cotton");
    expect((await create({ name: "साड़ी" })).slug).toBe("category");
    expect((await create({ name: "रेशम" })).slug).toBe("category-2");
  });

  it("rejects a custom slug that another category uses, naming the owner", async () => {
    const bridal = await create({ name: "Bridal Sarees", slug: "bridal" });

    const taken = await settle(create({ name: "Wedding Sarees", slug: "bridal" }));
    expect(taken).toBeInstanceOf(ConflictError);
    expect((taken as ConflictError).message).toBe(
      'The web address name "bridal" is already used by the category "Bridal Sarees". Choose a different one.',
    );
    expect((taken as ConflictError).details).toEqual({
      issues: [{ path: "slug", message: (taken as ConflictError).message }],
    });

    await archiveCategory(bridal.id, ctx);
    const archivedOwner = await settle(create({ name: "Wedding Sarees", slug: "bridal" }));
    expect(archivedOwner).toBeInstanceOf(ConflictError);
    expect((archivedOwner as ConflictError).message).toContain('archived category "Bridal Sarees"');
    expect(await db.category.count()).toBe(1);
  });

  it("gives concurrent creates of the same name distinct slugs", async () => {
    const results = await Promise.all(Array.from({ length: 4 }, () => create({ name: "Banarasi Sarees" })));
    expect(results.map((category) => category.slug).sort()).toEqual([
      "banarasi-sarees",
      "banarasi-sarees-2",
      "banarasi-sarees-3",
      "banarasi-sarees-4",
    ]);
    expect(await db.category.count()).toBe(4);
  });

  it("turns a lost race for the same custom slug into a conflict", async () => {
    const results = await Promise.all(
      Array.from({ length: 3 }, (_, index) => settle(create({ name: `Georgette ${index}`, slug: "georgette" }))),
    );
    const created = results.filter((result) => !(result instanceof Error));
    const conflicts = results.filter((result) => result instanceof ConflictError);
    expect(created).toHaveLength(1);
    expect(conflicts).toHaveLength(2);
    for (const conflict of conflicts) {
      expect((conflict as ConflictError).message).toMatch(
        /^The web address name "georgette" is already used by the category "Georgette \d"\./,
      );
    }
    expect(await db.category.count()).toBe(1);
  });

  /**
   * Holds an uncommitted category with `slug` so a concurrent request passes its slug pre-check,
   * blocks on the unique index and then fails with a unique violation once this commits.
   */
  async function raceAgainstUncommittedSlug<T>(slug: string, contender: () => Promise<T>) {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let signalInserted!: () => void;
    const inserted = new Promise<void>((resolve) => (signalInserted = resolve));
    const blocker = withTransaction(async (tx) => {
      await tx.category.create({ data: { name: "Silk Sarees", slug } });
      signalInserted();
      await gate;
    });
    await inserted;
    const outcome = settle(contender());
    await sleep(300); // the contender is now waiting on the unique index
    release();
    await blocker;
    return outcome;
  }

  it("retries a generated slug that loses a race and takes the next free one", async () => {
    const outcome = await raceAgainstUncommittedSlug("silk-sarees", () => create({ name: "Silk Sarees" }));
    expect(outcome).toMatchObject({ slug: "silk-sarees-2" });
    expect((await auditEntries((outcome as { id: string }).id)).map((entry) => entry.action)).toEqual([
      "category.created",
    ]);
  });

  it("reports a requested slug that loses a race as a conflict naming the winner", async () => {
    const outcome = await raceAgainstUncommittedSlug("silk-sarees", () =>
      create({ name: "Pure Silk", slug: "silk-sarees" }),
    );
    expect(outcome).toBeInstanceOf(ConflictError);
    expect((outcome as ConflictError).message).toBe(
      'The web address name "silk-sarees" is already used by the category "Silk Sarees". Choose a different one.',
    );

    const existing = await create({ name: "Mulberry Silk" });
    const onUpdate = await raceAgainstUncommittedSlug("mulberry", () => update(existing.id, { slug: "mulberry" }));
    expect(onUpdate).toBeInstanceOf(ConflictError);
    expect((await getCategory(existing.id)).slug).toBe("mulberry-silk");
    expect(await db.category.count()).toBe(3);
  });
});

describe("category images", () => {
  it("accepts an uploaded category image and exposes its URLs", async () => {
    const key = await storeUploadedImage();
    const category = await create({ name: "Organza Sarees", imageKey: key });
    expect(category.imageKey).toBe(key);
    expect(category.imageUrl).toBe(`/media/${key}`);
    expect(category.thumbnailUrl).toBe(`/media/${key.replace(/\.webp$/, "-thumb.webp")}`);
  });

  it("rejects keys that are not existing category uploads", async () => {
    const productKey = await storeUploadedImage("products/2026/11");
    const categoryKey = await storeUploadedImage();
    const invalidKeys = [
      productKey,
      "branding/logo.webp",
      categoryKey.replace(/\.webp$/, "-thumb.webp"),
      "categories/../private/labels/x.webp",
      "categories/2026/11/not a key.webp",
      "categories/2026/11/photo.png",
    ];
    for (const imageKey of invalidKeys) {
      const error = await settle(create({ name: "Linen Sarees", imageKey }));
      expect(error, imageKey).toBeInstanceOf(ValidationError);
      expect((error as ValidationError).message).toBe(
        "This image was not uploaded as a category image. Please upload the image again.",
      );
      expect((error as ValidationError).details).toEqual({
        issues: [{ path: "imageKey", message: (error as ValidationError).message }],
      });
    }

    const missing = await settle(create({ name: "Linen Sarees", imageKey: `categories/2026/11/${randomUUID()}.webp` }));
    expect(missing).toBeInstanceOf(ValidationError);
    expect((missing as ValidationError).message).toBe("The uploaded image could not be found. Please upload it again.");

    const category = await create({ name: "Linen Sarees" });
    const onUpdate = await settle(update(category.id, { imageKey: productKey }));
    expect(onUpdate).toBeInstanceOf(ValidationError);
    expect(await db.category.count()).toBe(1);
    expect((await getCategory(category.id)).imageKey).toBeNull();
  });

  it("deletes replaced and removed images after the update commits", async () => {
    const firstKey = await storeUploadedImage();
    const secondKey = await storeUploadedImage();
    const category = await create({ name: "Chanderi Sarees", imageKey: firstKey });

    const replaced = await update(category.id, { imageKey: secondKey });
    expect(replaced.imageUrl).toBe(`/media/${secondKey}`);
    expect(await storedImageExists(firstKey)).toEqual([false, false]);
    expect(await storedImageExists(secondKey)).toEqual([true, true]);

    // Re-sending the current key changes nothing and keeps the files.
    await update(category.id, { imageKey: secondKey, name: "Chanderi Silk" });
    expect(await storedImageExists(secondKey)).toEqual([true, true]);

    const removed = await update(category.id, { imageKey: null });
    expect(removed).toMatchObject({ imageKey: null, imageUrl: null, thumbnailUrl: null });
    expect(await storedImageExists(secondKey)).toEqual([false, false]);

    const audit = await auditEntries(category.id);
    expect(audit.map((entry) => entry.changes)).toContainEqual({ imageKey: { from: secondKey, to: null } });
  });

  it("keeps image files that another category still uses", async () => {
    const key = await storeUploadedImage();
    const first = await create({ name: "Printed Sarees", imageKey: key });
    const second = await create({ name: "Digital Prints", imageKey: key });
    await update(first.id, { imageKey: null });
    expect(await storedImageExists(key)).toEqual([true, true]);
    await update(second.id, { imageKey: null });
    expect(await storedImageExists(key)).toEqual([false, false]);
  });

  it("keeps the image when the category is archived", async () => {
    const key = await storeUploadedImage();
    const category = await create({ name: "Handloom Sarees", imageKey: key });
    const archived = await archiveCategory(category.id, ctx);
    expect(archived.imageKey).toBe(key);
    expect(await storedImageExists(key)).toEqual([true, true]);
  });
});

describe("updateCategory", () => {
  it("keeps the slug on rename, takes a sent one, makes it again when cleared, and audits the diff", async () => {
    const category = await create({ name: "Chiffon Sarees" });

    // The shop's links to the category keep working after a rename.
    const renamed = await update(category.id, { name: "Chiffon & Georgette" });
    expect(renamed).toMatchObject({ name: "Chiffon & Georgette", slug: "chiffon-sarees" });

    const custom = await update(category.id, { name: "Chiffon Collection", slug: "chiffon" });
    expect(custom).toMatchObject({ name: "Chiffon Collection", slug: "chiffon" });

    const regenerated = await update(category.id, { slug: null });
    expect(regenerated.slug).toBe("chiffon-collection");

    const audit = await auditEntries(category.id);
    expect(audit.map((entry) => entry.action)).toEqual([
      "category.created",
      "category.updated",
      "category.updated",
      "category.updated",
    ]);
    expect(audit[1]).toMatchObject({
      summary: 'Updated category "Chiffon & Georgette": name',
      changes: { name: { from: "Chiffon Sarees", to: "Chiffon & Georgette" } },
    });
    expect(audit[2]?.changes).toEqual({
      name: { from: "Chiffon & Georgette", to: "Chiffon Collection" },
      slug: { from: "chiffon-sarees", to: "chiffon" },
    });
    expect(audit[3]?.changes).toEqual({ slug: { from: "chiffon", to: "chiffon-collection" } });
  });

  it("suffixes a regenerated slug that is taken and keeps it when only the case changes", async () => {
    const linen = await create({ name: "Linen Sarees" });
    const other = await create({ name: "Linen" });
    expect((await update(other.id, { name: "Linen Sarees", slug: null })).slug).toBe("linen-sarees-2");
    expect((await update(linen.id, { name: "LINEN SAREES", slug: null })).slug).toBe("linen-sarees");
    expect((await update(other.id, { name: "Linen", slug: null })).slug).toBe("linen");
  });

  it("rejects a slug used by another category and accepts the category's own slug", async () => {
    await create({ name: "Silk Sarees" });
    const cotton = await create({ name: "Cotton Sarees", displayOrder: 1 });
    const error = await settle(update(cotton.id, { slug: "silk-sarees" }));
    expect(error).toBeInstanceOf(ConflictError);
    expect((error as ConflictError).message).toContain('already used by the category "Silk Sarees"');
    expect((await update(cotton.id, { slug: "cotton-sarees", displayOrder: 4 })).displayOrder).toBe(4);
  });

  it("writes nothing for an unchanged payload", async () => {
    const category = await create({ name: "Tussar Sarees", description: "Wild silk", displayOrder: 3 });
    const unchanged = await update(category.id, {
      name: "Tussar Sarees",
      description: "Wild silk",
      displayOrder: 3,
      status: "ACTIVE",
    });
    expect(unchanged.updatedAt).toBe(category.updatedAt);
    expect(await update(category.id, {})).toMatchObject({ updatedAt: category.updatedAt, slug: "tussar-sarees" });
    expect(await auditEntries(category.id)).toHaveLength(1);
  });

  it("updates the description, display order and status", async () => {
    const category = await create({ name: "Paithani Sarees", description: "Peacock motifs" });
    const updated = await update(category.id, { description: "", displayOrder: 12, status: "INACTIVE" });
    expect(updated).toMatchObject({ description: null, displayOrder: 12, status: "INACTIVE", archivedAt: null });
    const audit = await auditEntries(category.id);
    expect(audit[1]?.changes).toEqual({
      description: { from: "Peacock motifs", to: null },
      displayOrder: { from: 0, to: 12 },
      status: { from: "ACTIVE", to: "INACTIVE" },
    });
  });

  it("restores an archived category and allows editing it while archived", async () => {
    const category = await create({ name: "Bandhani Sarees" });
    const archived = await archiveCategory(category.id, ctx);

    const edited = await update(category.id, { description: "Tie and dye" });
    expect(edited).toMatchObject({ status: "ARCHIVED", archivedAt: archived.archivedAt, description: "Tie and dye" });

    const restored = await update(category.id, { status: "INACTIVE" });
    expect(restored).toMatchObject({ status: "INACTIVE", archivedAt: null });
    const row = await db.category.findUniqueOrThrow({ where: { id: category.id } });
    expect(row).toMatchObject({ status: "INACTIVE", archivedAt: null });

    const audit = await auditEntries(category.id);
    const last = audit.at(-1);
    expect(last?.summary).toBe('Restored category "Bandhani Sarees" from the archive (status INACTIVE)');
    expect(last?.changes).toEqual({
      status: { from: "ARCHIVED", to: "INACTIVE" },
      archivedAt: { from: archived.archivedAt, to: null },
    });
    expect((await list()).data.map((row) => row.id)).toEqual([category.id]);
  });

  it("throws NotFoundError for unknown or malformed ids", async () => {
    await expect(update(randomUUID(), { name: "Ghost" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(update("not-a-uuid", { name: "Ghost" })).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCategory(randomUUID())).rejects.toThrow("Category not found.");
    await expect(getCategory("not-a-uuid")).rejects.toBeInstanceOf(NotFoundError);
  });

  it("resolves concurrent updates to the same slug with one conflict", async () => {
    const first = await create({ name: "Zari Work" });
    const second = await create({ name: "Zardozi Work" });
    const results = await Promise.all([
      settle(update(first.id, { slug: "embroidered" })),
      settle(update(second.id, { slug: "embroidered" })),
    ]);
    expect(results.filter((result) => result instanceof ConflictError)).toHaveLength(1);
    expect(await db.category.count({ where: { slug: "embroidered" } })).toBe(1);
  });
});

describe("archiveCategory", () => {
  it("refuses while the category has ACTIVE products and reports how many", async () => {
    const category = await create({ name: "Silk Sarees" });
    const { product: first } = await makeProduct({ categoryId: category.id, status: "ACTIVE" });
    const { product: second } = await makeProduct({ categoryId: category.id, status: "ACTIVE" });
    await makeProduct({ categoryId: category.id, status: "DRAFT" });

    const blocked = await settle(archiveCategory(category.id, ctx));
    expect(blocked).toBeInstanceOf(ConflictError);
    expect((blocked as ConflictError).message).toBe(
      "This category has 2 active products. Move them to another category or deactivate them before archiving the category.",
    );
    expect((blocked as ConflictError).details).toEqual({ activeProductCount: 2 });
    expect((await getCategory(category.id)).status).toBe("ACTIVE");

    await db.product.update({ where: { id: first.id }, data: { status: "INACTIVE" } });
    const single = await settle(archiveCategory(category.id, ctx));
    expect((single as ConflictError).message).toContain("has 1 active product.");

    await db.product.update({ where: { id: second.id }, data: { status: "DRAFT" } });
    await archivedProduct(category.id);
    const archived = await archiveCategory(category.id, ctx);
    expect(archived).toMatchObject({ status: "ARCHIVED", productCount: 3, activeProductCount: 0 });
    expect(archived.archivedAt).not.toBeNull();

    const audit = await auditEntries(category.id);
    expect(audit.at(-1)).toMatchObject({
      action: "category.archived",
      summary: 'Archived category "Silk Sarees"',
      changes: { status: { from: "ACTIVE", to: "ARCHIVED" } },
    });
  });

  it("is a no-op for an archived category", async () => {
    const category = await create({ name: "Kota Doria" });
    const archived = await archiveCategory(category.id, ctx);
    const again = await archiveCategory(category.id, ctx);
    expect(again).toMatchObject({ status: "ARCHIVED", archivedAt: archived.archivedAt, updatedAt: archived.updatedAt });
    expect((await auditEntries(category.id)).filter((entry) => entry.action === "category.archived")).toHaveLength(1);
  });

  it("throws NotFoundError for unknown categories", async () => {
    await expect(archiveCategory(randomUUID(), ctx)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("waits for a concurrent product assignment and then refuses to archive", async () => {
    const category = await create({ name: "Mysore Silk" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let signalLocked!: () => void;
    const locked = new Promise<void>((resolve) => (signalLocked = resolve));

    const assignment = withTransaction(async (tx) => {
      await assertCategoryAssignable(tx, category.id);
      await insertActiveProduct(tx, category.id);
      signalLocked();
      await gate;
    });
    await locked;
    const archive = settle(archiveCategory(category.id, ctx));
    await sleep(300); // the archive is now waiting for the share lock
    release();
    await assignment;

    const outcome = await archive;
    expect(outcome).toBeInstanceOf(ConflictError);
    expect((outcome as ConflictError).message).toContain("has 1 active product.");
    expect((await getCategory(category.id)).status).toBe("ACTIVE");
  });

  it("stops new product assignments once archived", async () => {
    const category = await create({ name: "Pochampally Ikat" });
    await withTransaction(async (tx) => {
      await expect(assertCategoryAssignable(tx, category.id)).resolves.toMatchObject({
        id: category.id,
        status: "ACTIVE",
      });
    });
    await archiveCategory(category.id, ctx);

    const archivedError = await settle(withTransaction((tx) => assertCategoryAssignable(tx, category.id)));
    expect(archivedError).toBeInstanceOf(BusinessRuleError);
    expect((archivedError as BusinessRuleError).message).toBe(
      'The category "Pochampally Ikat" is archived. Choose another category or restore it first.',
    );
    const missing = await settle(withTransaction((tx) => assertCategoryAssignable(tx, randomUUID())));
    expect(missing).toBeInstanceOf(ValidationError);
    expect((missing as ValidationError).details).toEqual({
      issues: [{ path: "categoryId", message: "The selected category does not exist." }],
    });
    expect(await withTransaction((tx) => lockCategory(tx, "bogus", "share"))).toBeNull();
  });
});

describe("listCategories", () => {
  it("hides archived categories unless they are requested and filters by status", async () => {
    const silk = await create({ name: "Silk Sarees" });
    const cotton = await create({ name: "Cotton Sarees", status: "INACTIVE" });
    const old = await create({ name: "Old Collection" });
    await archiveCategory(old.id, ctx);

    expect((await list()).data.map((row) => row.id).sort()).toEqual([silk.id, cotton.id].sort());
    expect((await list({ status: "ARCHIVED" })).data.map((row) => row.id)).toEqual([old.id]);
    expect((await list({ status: "INACTIVE" })).data.map((row) => row.id)).toEqual([cotton.id]);
    expect((await list({ status: "ACTIVE" })).data.map((row) => row.id)).toEqual([silk.id]);
  });

  it("searches names case-insensitively and treats wildcards literally", async () => {
    await create({ name: "Banarasi Silk" });
    await create({ name: "Tussar silk" });
    await create({ name: "Cotton Sarees" });
    await create({ name: "50% Off Sarees" });
    await create({ name: "500 Club" });
    await create({ name: "Under_Price" });
    await create({ name: "UnderXPrice" });
    await create({ name: "Back\\Slash" });

    expect((await list({ search: "SILK", sort: "name" })).data.map((row) => row.name)).toEqual([
      "Banarasi Silk",
      "Tussar silk",
    ]);
    expect((await list({ search: "50%" })).data.map((row) => row.name)).toEqual(["50% Off Sarees"]);
    expect((await list({ search: "under_" })).data.map((row) => row.name)).toEqual(["Under_Price"]);
    expect((await list({ search: "k\\s" })).data.map((row) => row.name)).toEqual(["Back\\Slash"]);
    expect((await list({ search: "zari" })).data).toEqual([]);
  });

  it("sorts by display order, name or newest first", async () => {
    const a = await create({ name: "Bridal Sarees", displayOrder: 2 });
    const b = await create({ name: "Art Silk", displayOrder: 1 });
    const c = await create({ name: "Cotton Sarees", displayOrder: 1 });
    await db.category.update({ where: { id: a.id }, data: { createdAt: new Date("2026-01-01T00:00:00Z") } });
    await db.category.update({ where: { id: b.id }, data: { createdAt: new Date("2026-03-01T00:00:00Z") } });
    await db.category.update({ where: { id: c.id }, data: { createdAt: new Date("2026-02-01T00:00:00Z") } });

    expect((await list()).data.map((row) => row.name)).toEqual(["Art Silk", "Cotton Sarees", "Bridal Sarees"]);
    expect((await list({ sort: "name" })).data.map((row) => row.name)).toEqual([
      "Art Silk",
      "Bridal Sarees",
      "Cotton Sarees",
    ]);
    expect((await list({ sort: "createdAt" })).data.map((row) => row.name)).toEqual([
      "Art Silk",
      "Cotton Sarees",
      "Bridal Sarees",
    ]);
  });

  it("paginates with metadata", async () => {
    for (let index = 0; index < 5; index += 1) await create({ name: `Category ${index}`, displayOrder: index });

    const first = await list({ page: 1, pageSize: 2 });
    expect(first.meta).toEqual({ page: 1, pageSize: 2, total: 5, totalPages: 3 });
    expect(first.data.map((row) => row.name)).toEqual(["Category 0", "Category 1"]);
    const last = await list({ page: 3, pageSize: 2 });
    expect(last.data.map((row) => row.name)).toEqual(["Category 4"]);
    const beyond = await list({ page: 4, pageSize: 2 });
    expect(beyond).toEqual({ data: [], meta: { page: 4, pageSize: 2, total: 5, totalPages: 3 } });
  });

  it("counts non-archived and active products per category", async () => {
    const silk = await create({ name: "Silk Sarees", displayOrder: 1 });
    const cotton = await create({ name: "Cotton Sarees", displayOrder: 2 });
    const empty = await create({ name: "Empty", displayOrder: 3 });
    await makeProduct({ categoryId: silk.id, status: "ACTIVE" });
    await makeProduct({ categoryId: silk.id, status: "ACTIVE" });
    await makeProduct({ categoryId: silk.id, status: "DRAFT" });
    await archivedProduct(silk.id);
    await makeProduct({ categoryId: cotton.id, status: "INACTIVE" });

    const rows = (await list()).data;
    expect(rows.map((row) => [row.name, row.productCount, row.activeProductCount])).toEqual([
      ["Silk Sarees", 3, 2],
      ["Cotton Sarees", 1, 0],
      ["Empty", 0, 0],
    ]);
    expect(await getCategory(silk.id)).toMatchObject({ productCount: 3, activeProductCount: 2 });
    expect(await getCategory(empty.id)).toMatchObject({ productCount: 0, activeProductCount: 0 });
  });

  it("lists picker options for every non-archived category", async () => {
    const silk = await create({ name: "Silk Sarees", displayOrder: 2 });
    const art = await create({ name: "Art Silk", displayOrder: 2, status: "INACTIVE" });
    const bridal = await create({ name: "Bridal", displayOrder: 1 });
    const gone = await create({ name: "Discontinued", displayOrder: 0 });
    await archiveCategory(gone.id, ctx);

    expect(await listActiveCategoryOptions()).toEqual([
      { id: bridal.id, name: "Bridal", status: "ACTIVE" },
      { id: art.id, name: "Art Silk", status: "INACTIVE" },
      { id: silk.id, name: "Silk Sarees", status: "ACTIVE" },
    ]);
  });
});
