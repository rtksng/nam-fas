import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import sharp from "sharp";
import { afterAll, beforeAll } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { getStorage, setStorageForTesting } from "@/lib/storage";
import { processAndStoreImage, type ProcessedImage, thumbnailKeyFor } from "@/lib/storage/images";
import { LocalStorageProvider } from "@/lib/storage/local";
import {
  addProductImageSchema,
  type AddProductImageInput,
  createProductSchema,
  type CreateProductInput,
  createVariantSchema,
  type CreateVariantInput,
  listProductsQuerySchema,
  type ListProductsQueryInput,
  updateProductImageSchema,
  type UpdateProductImageInput,
  updateProductSchema,
  type UpdateProductInput,
  updateVariantSchema,
  type UpdateVariantInput,
} from "@/modules/products/products.schemas";
import {
  addProductImage,
  createProduct,
  createVariant,
  listProducts,
  updateProduct,
  updateProductImage,
  updateVariant,
} from "@/modules/products/products.service";

/**
 * Helpers for the products integration tests: payload builders that go through the module's Zod
 * schemas (exactly like the API), a temporary storage directory and real uploaded images.
 */

let sequence = 0;

/** A valid POST /products payload (DRAFT, ₹2,000 MRP, ₹1,500 selling, no discount). */
export function productInput(categoryId: string, overrides: Partial<CreateProductInput> = {}): CreateProductInput {
  sequence += 1;
  return {
    name: `Banarasi Silk Saree ${sequence}`,
    sku: `BSS-${String(sequence).padStart(4, "0")}`,
    categoryId,
    pricing: { costPrice: 80_000, mrp: 200_000, sellingPrice: 150_000 },
    ...overrides,
  };
}

/** Service calls with schema-parsed input (what the route handlers pass). */
export function productCommands(getContext: () => ServiceContext) {
  return {
    create: (input: CreateProductInput) => createProduct(createProductSchema.parse(input), getContext()),
    update: (id: string, input: UpdateProductInput) =>
      updateProduct(id, updateProductSchema.parse(input), getContext()),
    createVariant: (productId: string, input: CreateVariantInput) =>
      createVariant(productId, createVariantSchema.parse(input), getContext()),
    updateVariant: (productId: string, variantId: string, input: UpdateVariantInput) =>
      updateVariant(productId, variantId, updateVariantSchema.parse(input), getContext()),
    addImage: (productId: string, input: AddProductImageInput) =>
      addProductImage(productId, addProductImageSchema.parse(input), getContext()),
    updateImage: (productId: string, imageId: string, input: UpdateProductImageInput) =>
      updateProductImage(productId, imageId, updateProductImageSchema.parse(input), getContext()),
    list: (query: ListProductsQueryInput = {}) => listProducts(listProductsQuerySchema.parse(query)),
  };
}

/** Settles a promise into its value or its error (keeps rejections handled while other work runs). */
export function settle<T>(promise: Promise<T>): Promise<T | unknown> {
  return promise.then(
    (value) => value,
    (error: unknown) => error,
  );
}

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Audit entries of one entity, oldest first. */
export function auditEntries(entityId: string) {
  return db.auditLog.findMany({ where: { entityId }, orderBy: [{ createdAt: "asc" }, { id: "asc" }] });
}

// ───────────── Storage & images ─────────────

/** Points the storage provider at a fresh temporary directory for the current test file. */
export function installTemporaryProductStorage(): void {
  let directory = "";
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "saree-products-"));
    setStorageForTesting(new LocalStorageProvider(directory));
  });
  afterAll(async () => {
    setStorageForTesting(undefined);
    if (directory) await rm(directory, { recursive: true, force: true });
  });
}

/** A real PNG (solid colour) generated with sharp. */
export async function pngBytes(size = 400, background = { r: 180, g: 30, b: 60 }): Promise<Uint8Array> {
  const buffer = await sharp({ create: { width: size, height: size, channels: 3, background } })
    .png()
    .toBuffer();
  return new Uint8Array(buffer);
}

/**
 * Uploads a generated 400×400 PNG exactly like `POST /uploads` (purpose "product"): validated,
 * re-encoded to WebP and stored with its thumbnail in the current storage provider.
 */
export async function uploadProductImage(size = 400): Promise<ProcessedImage> {
  const bytes = await pngBytes(size);
  return processAndStoreImage(new File([bytes as BlobPart], "saree.png", { type: "image/png" }), "product");
}

/** Whether an image and its thumbnail are stored: [main, thumbnail]. */
export async function storedFilesExist(key: string): Promise<[boolean, boolean]> {
  const storage = getStorage();
  return [await storage.exists(key), await storage.exists(thumbnailKeyFor(key))];
}
