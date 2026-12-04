import { randomUUID } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { UPLOAD_LIMITS } from "@/config/constants";
import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { getStorage } from "@/lib/storage";
import { BusinessRuleError, ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { reorderProductImagesSchema } from "@/modules/products/products.schemas";
import { deleteProductImage, getProduct, reorderProductImages } from "@/modules/products/products.service";
import { removeUnusedUploads, UNUSED_UPLOAD_HOURS } from "@/modules/uploads/uploads-cleanup";

import { adminContext } from "../helpers/context";
import { makeCategory } from "../helpers/factories";
import {
  auditEntries,
  installTemporaryProductStorage,
  productCommands,
  productInput,
  settle,
  storedFilesExist,
  uploadProductImage,
} from "../helpers/products-fixtures";

installTemporaryProductStorage();

let ctx: ServiceContext;
let categoryId: string;
const { create, createVariant, addImage, updateImage, list } = productCommands(() => ctx);

beforeEach(async () => {
  ctx = await adminContext();
  categoryId = (await makeCategory({ name: "Silk Sarees" })).id;
});

function issuesOf(error: unknown) {
  return ((error as ValidationError).details as { issues: { path: string; message: string }[] }).issues;
}

const NOT_A_PRODUCT_UPLOAD = "Upload the image as a product image first (POST /uploads with purpose 'product').";

describe("addProductImage", () => {
  it("appends uploaded images with their URLs; the first one is the primary image", async () => {
    const product = await create(productInput(categoryId, { name: "Paithani Silk Saree" }));
    const front = await uploadProductImage();
    const back = await uploadProductImage();

    const first = await addImage(product.id, {
      key: front.key,
      altText: "Front drape",
      width: front.width,
      height: front.height,
      sizeBytes: front.sizeBytes,
    });
    expect(first).toMatchObject({
      productId: product.id,
      variantId: null,
      key: front.key,
      url: `/media/${front.key}`,
      thumbnailKey: front.thumbnailKey,
      thumbnailUrl: `/media/${front.thumbnailKey}`,
      altText: "Front drape",
      width: 400,
      height: 400,
      sizeBytes: front.sizeBytes,
      mimeType: "image/webp",
      sortOrder: 0,
      isPrimary: true,
    });

    // Without metadata the service reads it from the stored file; alt text defaults to the product name.
    const second = await addImage(product.id, { key: back.key });
    expect(second).toMatchObject({
      sortOrder: 1,
      isPrimary: false,
      width: 400,
      height: 400,
      sizeBytes: back.sizeBytes,
      altText: "Paithani Silk Saree",
    });

    const detail = await getProduct(product.id);
    expect(detail.images.map((image) => [image.id, image.isPrimary])).toEqual([
      [first.id, true],
      [second.id, false],
    ]);
    const [row] = (await list()).data;
    expect(row!.primaryImage).toEqual({
      url: `/media/${front.key}`,
      thumbnailUrl: `/media/${front.thumbnailKey}`,
      altText: "Front drape",
    });

    expect((await auditEntries(first.id))[0]).toMatchObject({
      action: "product_image.added",
      entityType: "product_image",
      summary: "Added an image to PRD-00001",
      changes: { productId: product.id, variantId: null, key: front.key, sortOrder: 0 },
    });
  });

  it("only accepts keys of existing product uploads that are not attached yet", async () => {
    const product = await create(productInput(categoryId));
    const upload = await uploadProductImage();
    const invalidKeys = [
      "categories/2026/11/0b8f6c1e-2a7d-4d8e-9f00-1234567890ab.webp",
      "branding/logo.webp",
      upload.thumbnailKey,
      "products/../private/labels/label.webp",
      "products/2026/11/photo.png",
      // Well-prefixed but malformed keys are rejected as input errors (the storage layer would throw).
      "products/2026/11/not a key.webp",
      "products//2026/x.webp",
      "products/2026/11/\\x.webp",
    ];
    for (const key of invalidKeys) {
      const error = await settle(addImage(product.id, { key }));
      expect(error, key).toBeInstanceOf(ValidationError);
      expect(issuesOf(error), key).toEqual([{ path: "key", message: NOT_A_PRODUCT_UPLOAD }]);
    }

    const missingKey = `products/2026/11/${randomUUID()}.webp`;
    for (const input of [{ key: missingKey }, { key: missingKey, width: 400, height: 400, sizeBytes: 1000 }]) {
      const missing = await settle(addImage(product.id, input));
      expect(missing).toBeInstanceOf(ValidationError);
      expect((missing as ValidationError).message).toBe("The uploaded image was not found. Please upload it again.");
    }

    await addImage(product.id, { key: upload.key });
    const other = await create(productInput(categoryId));
    const reused = await settle(addImage(other.id, { key: upload.key }));
    expect(reused).toBeInstanceOf(ConflictError);
    expect((reused as ConflictError).message).toBe(
      "This image is already attached to a product. Upload it again to reuse it.",
    );
    expect(await db.productImage.count()).toBe(1);
  });

  it("links an image to a variant of the same product only", async () => {
    const product = await create(productInput(categoryId));
    const other = await create(productInput(categoryId));
    const blue = await createVariant(product.id, { name: "Blue", sku: "IMG-BLU", defaultVariantName: "Red" });
    const upload = await uploadProductImage();

    const wrong = await settle(addImage(product.id, { key: upload.key, variantId: other.variants[0]!.id }));
    expect(wrong).toBeInstanceOf(ValidationError);
    expect(issuesOf(wrong)).toEqual([
      { path: "variantId", message: "The selected variant does not belong to this product." },
    ]);
    const image = await addImage(product.id, { key: upload.key, variantId: blue.id, altText: "Blue pallu" });
    expect(image.variantId).toBe(blue.id);

    const detached = await updateImage(product.id, image.id, { variantId: null, altText: "Pallu close-up" });
    expect(detached).toMatchObject({ variantId: null, altText: "Pallu close-up", isPrimary: true });
    const relinkWrong = await settle(updateImage(product.id, image.id, { variantId: other.variants[0]!.id }));
    expect(relinkWrong).toBeInstanceOf(ValidationError);
    expect((await auditEntries(image.id)).at(-1)).toMatchObject({
      action: "product_image.updated",
      summary: "Updated an image of PRD-00001",
      changes: { altText: { from: "Blue pallu", to: "Pallu close-up" }, variantId: { from: blue.id, to: null } },
    });
  });

  it(`limits a product to ${UPLOAD_LIMITS.maxImagesPerProduct} images`, async () => {
    const product = await create(productInput(categoryId));
    for (let index = 0; index < UPLOAD_LIMITS.maxImagesPerProduct; index += 1) {
      const upload = await uploadProductImage(120);
      await addImage(product.id, { key: upload.key });
    }
    const extra = await uploadProductImage(120);
    const error = await settle(addImage(product.id, { key: extra.key }));
    expect(error).toBeInstanceOf(BusinessRuleError);
    expect((error as BusinessRuleError).message).toBe(
      "A product can have at most 20 images. Delete an image before adding another.",
    );
    expect(await db.productImage.count({ where: { productId: product.id } })).toBe(20);
  });
});

describe("updateProductImage", () => {
  it("replaces the file and deletes the old files only after the change is committed", async () => {
    const product = await create(productInput(categoryId));
    const other = await create(productInput(categoryId));
    const original = await uploadProductImage();
    const image = await addImage(product.id, { key: original.key, altText: "Old photo" });
    const replacement = await uploadProductImage();

    // A failed update changes nothing and deletes nothing.
    const failed = await settle(
      updateImage(product.id, image.id, { key: replacement.key, variantId: other.variants[0]!.id }),
    );
    expect(failed).toBeInstanceOf(ValidationError);
    expect(await storedFilesExist(original.key)).toEqual([true, true]);
    expect(await storedFilesExist(replacement.key)).toEqual([true, true]);
    expect((await getProduct(product.id)).images[0]!.key).toBe(original.key);

    const replaced = await updateImage(product.id, image.id, { key: replacement.key, altText: "New photo" });
    expect(replaced).toMatchObject({
      id: image.id,
      key: replacement.key,
      url: `/media/${replacement.key}`,
      thumbnailKey: replacement.thumbnailKey,
      thumbnailUrl: `/media/${replacement.thumbnailKey}`,
      altText: "New photo",
      width: 400,
      height: 400,
      sizeBytes: replacement.sizeBytes,
      isPrimary: true,
    });
    expect(await storedFilesExist(original.key)).toEqual([false, false]);
    expect(await storedFilesExist(replacement.key)).toEqual([true, true]);

    // Re-sending the current key changes nothing and keeps the files.
    await updateImage(product.id, image.id, { key: replacement.key });
    expect(await storedFilesExist(replacement.key)).toEqual([true, true]);

    const audit = await auditEntries(image.id);
    expect(audit.map((entry) => entry.action)).toEqual(["product_image.added", "product_image.updated"]);
    expect(audit[1]).toMatchObject({
      summary: "Replaced an image of PRD-00001",
      changes: { altText: { from: "Old photo", to: "New photo" }, key: { from: original.key, to: replacement.key } },
    });
  });

  it("rejects invalid replacement keys and images of other products", async () => {
    const product = await create(productInput(categoryId));
    const other = await create(productInput(categoryId));
    const upload = await uploadProductImage();
    const image = await addImage(product.id, { key: upload.key });

    const badKey = await settle(updateImage(product.id, image.id, { key: "products/2026/11/not a key.webp" }));
    expect(issuesOf(badKey)).toEqual([{ path: "key", message: NOT_A_PRODUCT_UPLOAD }]);
    await expect(updateImage(other.id, image.id, { altText: "Hijack" })).rejects.toBeInstanceOf(NotFoundError);
    expect(await storedFilesExist(upload.key)).toEqual([true, true]);
  });
});

describe("deleteProductImage", () => {
  it("deletes the record and then its files; the next image becomes primary", async () => {
    const product = await create(productInput(categoryId));
    const firstUpload = await uploadProductImage();
    const secondUpload = await uploadProductImage();
    const first = await addImage(product.id, { key: firstUpload.key });
    const second = await addImage(product.id, { key: secondUpload.key });

    expect(await deleteProductImage(product.id, first.id, ctx)).toEqual({ id: first.id, deleted: true });
    expect(await storedFilesExist(firstUpload.key)).toEqual([false, false]);
    expect(await storedFilesExist(secondUpload.key)).toEqual([true, true]);
    const detail = await getProduct(product.id);
    expect(detail.images.map((image) => [image.id, image.isPrimary])).toEqual([[second.id, true]]);
    expect((await auditEntries(first.id)).at(-1)).toMatchObject({
      action: "product_image.deleted",
      summary: "Deleted an image of PRD-00001",
      changes: { productId: product.id, key: firstUpload.key },
    });

    await expect(deleteProductImage(product.id, first.id, ctx)).rejects.toBeInstanceOf(NotFoundError);
    const other = await create(productInput(categoryId));
    await expect(deleteProductImage(other.id, second.id, ctx)).rejects.toBeInstanceOf(NotFoundError);
    expect(await storedFilesExist(secondUpload.key)).toEqual([true, true]);
  });
});

describe("reorderProductImages", () => {
  it("requires every image exactly once and makes the first one primary", async () => {
    const product = await create(productInput(categoryId));
    const other = await create(productInput(categoryId));
    const [a, b, c] = await Promise.all([uploadProductImage(), uploadProductImage(), uploadProductImage()]);
    const first = await addImage(product.id, { key: a!.key });
    const second = await addImage(product.id, { key: b!.key });
    const third = await addImage(product.id, { key: c!.key });
    const foreign = await addImage(other.id, { key: (await uploadProductImage()).key });

    const invalidOrders = [
      [first.id, second.id],
      [first.id, second.id, third.id, foreign.id],
      [first.id, second.id, foreign.id],
      [first.id, second.id, randomUUID()],
      [],
    ];
    for (const imageIds of invalidOrders) {
      const error = await settle(reorderProductImages(product.id, imageIds, ctx));
      expect(error, imageIds.join(",")).toBeInstanceOf(ValidationError);
      expect(issuesOf(error)).toEqual([
        { path: "imageIds", message: "Send every image of this product exactly once, in the new order." },
      ]);
    }
    const duplicates = reorderProductImagesSchema.safeParse({ imageIds: [first.id, first.id, second.id] });
    expect(duplicates.error!.issues[0]!.message).toBe("Each image may appear only once.");

    const reordered = await reorderProductImages(product.id, [third.id, first.id, second.id], ctx);
    expect(reordered.map((image) => [image.id, image.sortOrder, image.isPrimary])).toEqual([
      [third.id, 0, true],
      [first.id, 1, false],
      [second.id, 2, false],
    ]);
    expect((await getProduct(product.id)).images.map((image) => image.id)).toEqual([third.id, first.id, second.id]);
    expect((await list({ search: product.sku })).data[0]!.primaryImage!.url).toBe(`/media/${c!.key}`);

    // The same order again writes nothing.
    await reorderProductImages(product.id, [third.id, first.id, second.id], ctx);
    const audit = (await auditEntries(product.id)).filter((entry) => entry.action === "product_image.updated");
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      entityType: "product",
      summary: "Re-ordered the images of PRD-00001",
      changes: { order: { from: [first.id, second.id, third.id], to: [third.id, first.id, second.id] } },
    });
    // An image-less product accepts the empty order.
    expect(await reorderProductImages((await create(productInput(categoryId))).id, [], ctx)).toEqual([]);
  });
});

describe("photos of an archived saree", () => {
  it("cannot be added, changed, removed or reordered until the saree is restored", async () => {
    const product = await create(productInput(categoryId));
    const kept = await addImage(product.id, { key: (await uploadProductImage()).key });
    const second = await addImage(product.id, { key: (await uploadProductImage()).key });
    await db.product.update({ where: { id: product.id }, data: { status: "ARCHIVED", archivedAt: new Date() } });

    const archived = /This saree is archived\. Restore it to change its photos\./;
    const upload = await uploadProductImage();
    await expect(addImage(product.id, { key: upload.key })).rejects.toThrow(archived);
    await expect(updateImage(product.id, kept.id, { altText: "Changed" })).rejects.toThrow(archived);
    await expect(deleteProductImage(product.id, kept.id, ctx)).rejects.toThrow(archived);
    await expect(reorderProductImages(product.id, [second.id, kept.id], ctx)).rejects.toThrow(archived);
    const detail = await getProduct(product.id);
    expect(detail.images.map((image) => image.id)).toEqual([kept.id, second.id]);
  });
});

describe("unused uploads", () => {
  it("are deleted after a day unless something uses them; the records go either way", async () => {
    const attached = await uploadProductImage();
    const forgotten = await uploadProductImage();
    const recent = await uploadProductImage();
    const product = await create(productInput(categoryId));
    await addImage(product.id, { key: attached.key });
    expect(await db.pendingUpload.count()).toBe(3);

    // Two of them a day and a minute old.
    const old = new Date(Date.now() - (UNUSED_UPLOAD_HOURS * 60 + 1) * 60_000);
    await db.pendingUpload.updateMany({
      where: { key: { in: [attached.key, forgotten.key] } },
      data: { createdAt: old },
    });

    expect(await removeUnusedUploads()).toEqual({ deleted: 1, inUse: 1, failed: 0 });
    expect(await storedFilesExist(forgotten.key)).toEqual([false, false]);
    expect(await storedFilesExist(attached.key)).toEqual([true, true]);
    expect(await storedFilesExist(recent.key)).toEqual([true, true]);
    expect((await db.pendingUpload.findMany({ select: { key: true } })).map((row) => row.key)).toEqual([recent.key]);
    // Nothing left to do.
    expect(await removeUnusedUploads()).toEqual({ deleted: 0, inUse: 0, failed: 0 });
  });

  it("go on past one that cannot be removed, which is kept for the next run", async () => {
    const stuck = await uploadProductImage();
    const fine = await uploadProductImage();
    const old = new Date(Date.now() - (UNUSED_UPLOAD_HOURS * 60 + 1) * 60_000);
    // The stuck one is the oldest, so it comes first.
    await db.pendingUpload.update({ where: { key: stuck.key }, data: { createdAt: new Date(old.getTime() - 60_000) } });
    await db.pendingUpload.update({ where: { key: fine.key }, data: { createdAt: old } });
    const storage = getStorage();
    const realDelete = storage.delete.bind(storage);
    const spy = vi.spyOn(storage, "delete").mockImplementation(async (key: string) => {
      if (key === stuck.key) throw new Error("storage unavailable");
      return realDelete(key);
    });
    try {
      expect(await removeUnusedUploads()).toEqual({ deleted: 1, inUse: 0, failed: 1 });
    } finally {
      spy.mockRestore();
    }
    expect(await storedFilesExist(fine.key)).toEqual([false, false]);
    expect((await db.pendingUpload.findMany({ select: { key: true } })).map((row) => row.key)).toEqual([stuck.key]);
    // Next run, with the storage back, it goes too.
    expect(await removeUnusedUploads()).toEqual({ deleted: 1, inUse: 0, failed: 0 });
    expect(await db.pendingUpload.count()).toBe(0);
  });
});
