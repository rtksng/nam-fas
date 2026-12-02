// The demo catalogue's photos: which ones the loader (load-demo.ts) looks for, and where the copy kept in
// the repository lives. Plain JavaScript, read by the loader, the export script and the tests.
import path from "node:path";
import { fileURLToPath } from "node:url";

import { SAREES } from "./catalogue.mjs";

/** The compressed copies kept in the repository (export-photos.mjs), so a fresh clone has the full demo. */
export const KEPT_PHOTOS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "photos");

/** The home page banners' photos: the same names as BANNERS in load-demo.ts. */
export const BANNER_PHOTOS = ["hero-1", "hero-2", "hero-3", "premium-1"];

/**
 * Every photo name the loader looks for, without the extension: each saree's model photo (`<sku>-1`) and
 * close-up (`<sku>-2`), each extra colour's model photo (`<sku>-<colour>-1`) and the banners' photos.
 */
export function demoPhotoNames() {
  const names = new Set();
  for (const saree of SAREES) {
    names.add(`${saree.sku}-1`);
    names.add(`${saree.sku}-2`);
    for (const variant of saree.variants ?? []) names.add(`${saree.sku}-${variant.skuSuffix}-1`);
  }
  for (const banner of BANNER_PHOTOS) names.add(`${banner}-1`);
  return [...names].sort();
}
