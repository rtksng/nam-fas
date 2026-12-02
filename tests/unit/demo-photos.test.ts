import { readdirSync, statSync } from "node:fs";
import path from "node:path";

import sharp from "sharp";
import { describe, expect, it } from "vitest";

import { BANNER_PHOTOS, demoPhotoNames, KEPT_PHOTOS_DIR } from "../../scripts/demo/photos.mjs";

/**
 * The demo photos kept in the repository (scripts/demo/photos, made by export-photos.mjs): a fresh clone
 * must be able to load the whole demo with photos, so every photo the loader looks for has to be there.
 */
const files = readdirSync(KEPT_PHOTOS_DIR);
const banners = new Set(BANNER_PHOTOS.map((name) => `${name}-1`));

describe("the demo photos kept in the repository", () => {
  it("hold every photo the demo loader looks for, and nothing else", () => {
    const kept = new Set(files.map((file) => file.replace(/\.webp$/, "")));
    const wanted = demoPhotoNames();
    expect(wanted.filter((name) => !kept.has(name))).toEqual([]);
    expect([...kept].filter((name) => !wanted.includes(name))).toEqual([]);
    expect(files.every((file) => file.endsWith(".webp"))).toBe(true);
  });

  it("stay small enough to keep in the repository (under 60 MB together)", () => {
    const bytes = files.reduce((sum, file) => sum + statSync(path.join(KEPT_PHOTOS_DIR, file)).size, 0);
    expect(bytes).toBeLessThan(60 * 1024 * 1024);
  });

  it("keep their full size: the loader crops close-ups at fixed positions", async () => {
    for (const file of files) {
      const name = file.replace(/\.webp$/, "");
      const { format, width = 0, height = 0 } = await sharp(path.join(KEPT_PHOTOS_DIR, file)).metadata();
      expect(format, file).toBe("webp");
      if (banners.has(name)) continue;
      // The drape crop reaches 896 × 1302 px, the weave crop 854 × 1446 px (load-demo.ts).
      expect(width, file).toBeGreaterThanOrEqual(896);
      expect(height, file).toBeGreaterThanOrEqual(1446);
    }
  });
});
