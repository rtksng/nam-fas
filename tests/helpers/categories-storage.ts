import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterAll, beforeAll } from "vitest";

import { getStorage, setStorageForTesting } from "@/lib/storage";
import { thumbnailKeyFor } from "@/lib/storage/images";
import { LocalStorageProvider } from "@/lib/storage/local";

/** Points the storage provider at a fresh temporary directory for the current test file. */
export function installTemporaryCategoryStorage(): void {
  let directory = "";
  beforeAll(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), "saree-categories-"));
    setStorageForTesting(new LocalStorageProvider(directory));
  });
  afterAll(async () => {
    setStorageForTesting(undefined);
    if (directory) await rm(directory, { recursive: true, force: true });
  });
}

/** Placeholder WebP bytes: the categories service only checks that the stored object exists. */
const PLACEHOLDER_WEBP = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);

/** Stores an image and its thumbnail the way `POST /uploads` does and returns the main key. */
export async function storeUploadedImage(prefix = "categories/2026/11"): Promise<string> {
  const key = `${prefix}/${randomUUID()}.webp`;
  const storage = getStorage();
  await storage.put(key, PLACEHOLDER_WEBP, "image/webp");
  await storage.put(thumbnailKeyFor(key), PLACEHOLDER_WEBP, "image/webp");
  return key;
}

/** Whether the image and its thumbnail are still stored: [main, thumbnail]. */
export async function storedImageExists(key: string): Promise<[boolean, boolean]> {
  const storage = getStorage();
  return [await storage.exists(key), await storage.exists(thumbnailKeyFor(key))];
}
