// Copies the demo photos the loader uses into the repository, compressed, so a fresh clone of the project
// loads the full demo (photos, collections, banners) with `pnpm demo:load` on any computer.
//
// Reads the photos made on this computer (.local/demo-photos: the studio version of a model photo when
// there is one, else the original), writes scripts/demo/photos/<name>.webp at the same size (the loader
// crops close-ups at fixed positions), and deletes copies the catalogue no longer uses. Run it again after
// making new photos. The shop re-encodes every upload itself, so these only need to look right.
//
// Usage: node scripts/demo/export-photos.mjs
import { existsSync, mkdirSync, readdirSync, statSync, unlinkSync } from "node:fs";
import path from "node:path";

import sharp from "sharp";

import { demoPhotoNames, KEPT_PHOTOS_DIR } from "./photos.mjs";

const ROOT = process.cwd();
const STUDIO = path.join(ROOT, ".local/demo-photos/studio");
const ORIGINALS = path.join(ROOT, ".local/demo-photos/out");
/** WebP quality: visually the same as the originals at a tenth of their size. */
const QUALITY = 86;

function source(name) {
  const studio = path.join(STUDIO, `${name}.png`);
  if (name.endsWith("-1") && existsSync(studio)) return studio;
  const original = path.join(ORIGINALS, `${name}.png`);
  return existsSync(original) ? original : null;
}

mkdirSync(KEPT_PHOTOS_DIR, { recursive: true });
const wanted = new Set(demoPhotoNames());
let written = 0;
let bytes = 0;
const missing = [];
for (const name of wanted) {
  const file = source(name);
  if (!file) {
    missing.push(name);
    continue;
  }
  const target = path.join(KEPT_PHOTOS_DIR, `${name}.webp`);
  await sharp(file).webp({ quality: QUALITY, effort: 6, smartSubsample: true }).toFile(target);
  bytes += statSync(target).size;
  written += 1;
}
let removed = 0;
for (const entry of readdirSync(KEPT_PHOTOS_DIR)) {
  if (!wanted.has(entry.replace(/\.webp$/, ""))) {
    unlinkSync(path.join(KEPT_PHOTOS_DIR, entry));
    removed += 1;
  }
}
console.log(
  `${written} photos in ${path.relative(ROOT, KEPT_PHOTOS_DIR)} (${(bytes / 1024 / 1024).toFixed(1)} MB)` +
    `${removed ? `, ${removed} no longer used removed` : ""}` +
    `${missing.length ? `; not made yet (the loader shows plain cards for them): ${missing.join(", ")}` : ""}.`,
);
