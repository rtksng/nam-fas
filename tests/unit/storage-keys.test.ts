import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LocalStorageProvider } from "@/lib/storage/local";
import { assertValidKey, isValidKey, type StorageProvider } from "@/lib/storage/types";

describe("storage keys", () => {
  it("accepts the documented key layout", () => {
    for (const key of [
      "products/2026/11/abc-123.webp",
      "products/2026/11/abc-123-thumb.webp",
      "branding/logo.webp",
      "private/labels/x.pdf",
    ]) {
      expect(isValidKey(key), key).toBe(true);
    }
  });

  it("rejects traversal, absolute paths, backslashes and odd characters", () => {
    for (const key of [
      "",
      "../etc/passwd",
      "products/../../x.webp",
      "/abs.webp",
      "products\\x.webp",
      "products//x.webp",
      "products/2026/11/not a key.webp",
      "Products/x.webp",
    ]) {
      expect(isValidKey(key), key).toBe(false);
      expect(() => assertValidKey(key), key).toThrow();
    }
  });
});

describe("LocalStorageProvider with malformed keys", () => {
  let root: string;
  let storage: StorageProvider;

  beforeAll(async () => {
    root = await mkdtemp(path.join(tmpdir(), "saree-storage-"));
    storage = new LocalStorageProvider(root);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it("reports 'not found' for reads and existence checks instead of throwing", async () => {
    await expect(storage.read("../outside.webp")).resolves.toBeNull();
    await expect(storage.exists("products\\x.webp")).resolves.toBe(false);
  });

  it("still refuses to write or delete with a malformed key", async () => {
    await expect(storage.put("../outside.webp", new Uint8Array([1]), "image/webp")).rejects.toThrow();
    await expect(storage.delete("/abs.webp")).rejects.toThrow();
  });

  it("round-trips a valid key", async () => {
    await storage.put("products/2026/11/ok.webp", new Uint8Array([1, 2, 3]), "image/webp");
    await expect(storage.exists("products/2026/11/ok.webp")).resolves.toBe(true);
    expect((await storage.read("products/2026/11/ok.webp"))?.size).toBe(3);
  });
});
