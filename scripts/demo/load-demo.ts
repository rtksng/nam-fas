/**
 * The demo catalogue: about 60 sarees in the shop's 11 categories, with photos, colours, stock levels
 * and home page banners, so the website can be seen as it will look with a real catalogue.
 *
 *   pnpm demo:load                    # adds what is missing (safe to run again)
 *   pnpm demo:load --refresh-photos   # swaps stand-in cards for real photos that have arrived since
 *   pnpm demo:load --replace-photos   # every demo photo again (e.g. after the studio versions were made)
 *   pnpm demo:remove                  # takes the demo off the website (archives the sarees, deletes the banners)
 *
 * Everything goes through the shop's own services (the same checks as the admin screens), recorded in
 * the audit log as the system ("demo-catalogue"). Demo sarees have SKUs starting with DEMO-. Products
 * cannot be deleted (orders may refer to them), so removing the demo archives them: they leave the
 * website and the admin's lists, and stay under "Archived".
 *
 * Photos: <sku>-1 (a model wearing it), <sku>-2 (a close-up), <sku>-<colour>-1 (another colour),
 * hero-1..3-1 and premium-1-1 (banners). The originals made on this computer win when they are there
 * (.local/demo-photos/studio and out, made by .local/demo/generate-photos.mjs); otherwise the compressed
 * copies kept in the repository (scripts/demo/photos, made by export-photos.mjs), so a fresh clone loads
 * the same demo. A saree without photos gets plain coloured cards.
 *
 * Run with: tsx --conditions=react-server --env-file-if-exists=.env scripts/demo/load-demo.ts
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import sharp from "sharp";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { swatchColor } from "@/lib/store/colors";
import { processAndStoreImage, type UploadPurpose } from "@/lib/storage/images";
import { createCategorySchema, updateCategorySchema } from "@/modules/categories/categories.schemas";
import { createCategory, updateCategory } from "@/modules/categories/categories.service";
import { createHomeBannerSchema } from "@/modules/home-banners/home-banners.schemas";
import { createHomeBanner, deleteHomeBanner } from "@/modules/home-banners/home-banners.service";
import { addProductImageSchema, createProductSchema, createVariantSchema } from "@/modules/products/products.schemas";
import {
  addProductImage,
  archiveProduct,
  createProduct,
  createVariant,
  deleteProductImage,
  updateVariant,
} from "@/modules/products/products.service";

import {
  CATEGORIES,
  type DemoCategory,
  type DemoSaree,
  type DemoVariant,
  DEMO_SKU_PREFIX,
  SAREES,
} from "./catalogue.mjs";
import { KEPT_PHOTOS_DIR } from "./photos.mjs";

const ctx: ServiceContext = { adminId: null, requestId: "demo-catalogue" };
const ROOT = process.cwd();
const PHOTOS = path.join(ROOT, ".local/demo-photos/out");
const DAY_MS = 24 * 60 * 60 * 1000;
const args = new Set(process.argv.slice(2));

const BANNERS = [
  {
    photo: "hero-1",
    title: "The Wedding Edit",
    subtitle: "Handwoven Kanjivarams and Banarasis for the big day.",
    linkUrl: "/sarees?occasion=Wedding",
    buttonLabel: "Shop the edit",
  },
  {
    photo: "hero-2",
    title: "Festive Silks",
    subtitle: "Jewel tones for pujas, sangeets and every celebration.",
    linkUrl: "/sarees?occasion=Festive&occasion=Puja",
    buttonLabel: "Shop now",
  },
  {
    photo: "hero-3",
    title: "Everyday Handlooms",
    subtitle: "Breathable cottons and linens for work and weekends.",
    linkUrl: "/sarees?occasion=Office&occasion=Casual",
    buttonLabel: "Shop now",
  },
  {
    photo: "premium-1",
    title: "Woven by Hand",
    subtitle: "Real zari, master weavers and weeks on the loom: the heirloom edit.",
    linkUrl: "/sarees?featured=1",
    buttonLabel: "Explore",
  },
];

// ───────────── Photos ─────────────

/** The model photos again on the shop's one studio backdrop (generate-photos.mjs --restyle), when made. */
const STUDIO = path.join(ROOT, ".local/demo-photos/studio");

/**
 * A photo by name: on this computer, the studio version of a model photo when there is one, else the
 * original; on any other, the compressed copy kept in the repository.
 */
function photoPath(name: string): string | null {
  const studio = path.join(STUDIO, `${name}.png`);
  if (name.endsWith("-1") && existsSync(studio)) return studio;
  const file = path.join(PHOTOS, `${name}.png`);
  if (existsSync(file)) return file;
  const kept = path.join(KEPT_PHOTOS_DIR, `${name}.webp`);
  return existsSync(kept) ? kept : null;
}

/** A stand-in photo when a saree has none yet: its colour with a woven-looking stripe and a gold border. */
async function placeholder(color: string, accent = "#c9a24a"): Promise<Buffer> {
  const base = swatchColor(color) ?? "#b9a58c";
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1536">
    <defs><pattern id="w" width="18" height="18" patternUnits="userSpaceOnUse" patternTransform="rotate(35)">
      <rect width="18" height="18" fill="${base}"/><rect width="2" height="18" fill="#ffffff" fill-opacity="0.08"/></pattern></defs>
    <rect width="1024" height="1536" fill="url(#w)"/>
    <rect y="1260" width="1024" height="150" fill="${accent}" fill-opacity="0.85"/>
    <rect y="1290" width="1024" height="6" fill="#ffffff" fill-opacity="0.5"/>
    <rect y="1374" width="1024" height="6" fill="#ffffff" fill-opacity="0.5"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function upload(buffer: Buffer, name: string, purpose: UploadPurpose): Promise<string> {
  const file = new File([new Uint8Array(buffer)], `${name}.png`, { type: "image/png" });
  return (await processAndStoreImage(file, purpose)).key;
}

/** A closer look at part of a photo (no enlarging: the website shows it at its size or smaller). */
function crop(file: string, region: { left: number; top: number; width: number; height: number }): Promise<Buffer> {
  return sharp(file).extract(region).png().toBuffer();
}

/** The saree's photos, in order: model, close-up, a closer look at the drape, the weave up close. */
async function sareePhotos(saree: DemoSaree): Promise<{ buffer: Buffer; alt: string }[]> {
  const model = photoPath(`${saree.sku}-1`);
  const detail = photoPath(`${saree.sku}-2`);
  if (!model) return [{ buffer: await placeholder(saree.color), alt: saree.name }];
  const photos: { buffer: Buffer; alt: string }[] = [{ buffer: readFileSync(model), alt: `${saree.name}, worn` }];
  if (detail) photos.push({ buffer: readFileSync(detail), alt: `${saree.name}: the pallu and border up close` });
  photos.push({
    buffer: await crop(model, { left: 128, top: 150, width: 768, height: 1152 }),
    alt: `${saree.name}: the drape`,
  });
  if (detail) {
    photos.push({
      buffer: await crop(detail, { left: 170, top: 420, width: 684, height: 1026 }),
      alt: `${saree.name}: the weave`,
    });
  }
  return photos;
}

async function variantPhotos(saree: DemoSaree, variant: DemoVariant): Promise<{ buffer: Buffer; alt: string }[]> {
  const model = photoPath(`${saree.sku}-${variant.skuSuffix}-1`);
  const label = `${saree.name} in ${variant.name}`;
  if (!model) return [{ buffer: await placeholder(variant.color), alt: label }];
  return [
    { buffer: readFileSync(model), alt: `${label}, worn` },
    { buffer: await crop(model, { left: 128, top: 150, width: 768, height: 1152 }), alt: `${label}: the drape` },
  ];
}

async function attachPhotos(
  productId: string,
  photos: { buffer: Buffer; alt: string }[],
  variantId: string | null,
  name: string,
) {
  for (const [index, photo] of photos.entries()) {
    const key = await upload(photo.buffer, `${name}-${index + 1}`, "product");
    await addProductImage(
      productId,
      addProductImageSchema.parse({ key, altText: photo.alt.slice(0, 250), variantId }),
      ctx,
    );
  }
}

// ───────────── Loading ─────────────

/** Category photos this loader set, per database (so a later photo refresh may replace them, and only them). */
const NOTES_DIR = path.join(ROOT, ".local/demo");
const CATEGORY_PHOTOS_FILE = path.join(NOTES_DIR, "category-photos.json");

/** The loader's own notes (git-ignored). The folder may not exist yet on a fresh clone. */
function writeNote(file: string, data: unknown): void {
  mkdirSync(NOTES_DIR, { recursive: true });
  writeFileSync(file, JSON.stringify(data, null, 2));
}

function categoryPhotoLog(): Record<string, string[]> {
  return existsSync(CATEGORY_PHOTOS_FILE)
    ? (JSON.parse(readFileSync(CATEGORY_PHOTOS_FILE, "utf8")) as Record<string, string[]>)
    : {};
}

function rememberCategoryPhoto(key: string): void {
  const log = categoryPhotoLog();
  const database = databaseLabel();
  log[database] = [...(log[database] ?? []), key];
  writeNote(CATEGORY_PHOTOS_FILE, log);
}

function databaseLabel(): string {
  return (process.env.DATABASE_URL ?? "").replace(/\/\/[^@]*@/, "//***@");
}

async function coverPhoto(entry: DemoCategory, sarees: DemoSaree[]): Promise<string> {
  const cover = sarees.find((saree) => saree.sku === entry.coverSku);
  const file = photoPath(`${entry.coverSku}-1`);
  const key = await upload(
    file ? readFileSync(file) : await placeholder(cover?.color ?? "beige"),
    `category-${entry.slug}`,
    "category",
  );
  // Only a stand-in is remembered: a later photo refresh replaces it, and leaves real photos alone.
  if (!file) rememberCategoryPhoto(key);
  return key;
}

async function loadCategories(categories: DemoCategory[], sarees: DemoSaree[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>();
  for (const [index, entry] of categories.entries()) {
    const displayOrder = (index + 1) * 10;
    const existing = await db.category.findUnique({ where: { slug: entry.slug } });
    if (!existing) {
      const created = await createCategory(
        createCategorySchema.parse({
          name: entry.name,
          slug: entry.slug,
          description: entry.description,
          imageKey: await coverPhoto(entry, sarees),
          displayOrder,
        }),
        ctx,
      );
      ids.set(entry.slug, created.id);
      continue;
    }
    ids.set(entry.slug, existing.id);
    const patch: Record<string, unknown> = { displayOrder };
    if (!existing.description) patch.description = entry.description;
    if (!existing.imageKey) patch.imageKey = await coverPhoto(entry, sarees);
    if (existing.status !== "ACTIVE") patch.status = "ACTIVE";
    await updateCategory(existing.id, updateCategorySchema.parse(patch), ctx);
  }
  return ids;
}

/** Category photos this loader set (placeholders before the sarees had photos) become the cover sarees' photos. */
async function refreshCategoryPhotos(categories: DemoCategory[], sarees: DemoSaree[]): Promise<number> {
  const ours = new Set(categoryPhotoLog()[databaseLabel()] ?? []);
  let refreshed = 0;
  for (const entry of categories) {
    const row = await db.category.findUnique({ where: { slug: entry.slug }, select: { id: true, imageKey: true } });
    if (!row?.imageKey || !ours.has(row.imageKey) || !photoPath(`${entry.coverSku}-1`)) continue;
    await updateCategory(row.id, updateCategorySchema.parse({ imageKey: await coverPhoto(entry, sarees) }), ctx);
    refreshed += 1;
  }
  return refreshed;
}

/**
 * Demo prices in whole rupees: a percentage off a price ending in 99 leaves paise (₹13,499.10), so a
 * percentage discount becomes the same saving rounded to ₹100, as a fixed discount.
 */
function wholeRupeePricing(pricing: DemoSaree["pricing"]): DemoSaree["pricing"] {
  if (pricing.discountType !== "PERCENTAGE") return pricing;
  const saving = Math.round((pricing.sellingPrice * pricing.discountValue) / 10_000 / 10_000) * 10_000;
  if (saving <= 0 || saving >= pricing.sellingPrice) return { ...pricing, discountType: "NONE", discountValue: 0 };
  return { ...pricing, discountType: "FIXED", discountValue: saving };
}

async function loadSaree(saree: DemoSaree, categoryId: string, now: Date): Promise<"added" | "kept"> {
  if (await db.product.findUnique({ where: { sku: saree.sku }, select: { id: true } })) return "kept";
  const product = await createProduct(
    createProductSchema.parse({
      name: saree.name,
      sku: saree.sku,
      categoryId,
      tags: [...saree.tags, "demo"],
      occasions: saree.occasions,
      hasBlousePiece: saree.hasBlousePiece,
      countryOfOrigin: "India",
      additionalSpecs: saree.additionalSpecs,
      shortDescription: saree.shortDescription,
      description: saree.description,
      fabric: saree.fabric,
      sareeType: saree.sareeType,
      color: saree.color,
      pattern: saree.pattern,
      design: saree.design,
      weavingType: saree.weavingType,
      borderType: saree.borderType,
      palluDesign: saree.palluDesign,
      workType: saree.workType,
      sareeLengthCm: saree.sareeLengthCm,
      sareeWidthCm: saree.sareeWidthCm,
      blousePieceDetails: saree.blousePieceDetails,
      washCare: saree.washCare,
      weightGrams: saree.weightGrams,
      packageLengthCm: saree.packageLengthCm,
      packageWidthCm: saree.packageWidthCm,
      packageHeightCm: saree.packageHeightCm,
      pricing: wholeRupeePricing(saree.pricing),
      status: "ACTIVE",
      isFeatured: saree.isFeatured,
      openingStock: saree.openingStock,
    }),
    ctx,
  );

  // The saree's own photos first (they show for every colour), then each extra colour's.
  await attachPhotos(product.id, await sareePhotos(saree), null, saree.sku);
  for (const [index, variant] of (saree.variants ?? []).entries()) {
    const created = await createVariant(
      product.id,
      createVariantSchema.parse({
        name: variant.name,
        sku: `${saree.sku}-${variant.skuSuffix}`,
        color: variant.color,
        openingStock: variant.openingStock,
        // The first extra colour turns the saree's own stock into a named colour.
        defaultVariantName: index === 0 ? (saree.baseVariantName ?? saree.color) : null,
      }),
      ctx,
    );
    if (index === 0) {
      const base = await db.productVariant.findFirst({
        where: { productId: product.id, id: { not: created.id }, status: "ACTIVE" },
        orderBy: { sortOrder: "asc" },
        select: { id: true },
      });
      if (base) await updateVariant(product.id, base.id, { color: saree.color }, ctx);
    }
    await attachPhotos(
      product.id,
      await variantPhotos(saree, variant),
      created.id,
      `${saree.sku}-${variant.skuSuffix}`,
    );
  }

  // When it was "added" (for New arrivals and the NEW tag): demo data only.
  await db.product.update({
    where: { id: product.id },
    data: { createdAt: new Date(now.getTime() - saree.ageDays * DAY_MS - saree.sku.length * 60_000) },
  });
  return "added";
}

async function loadBanners(): Promise<number> {
  let added = 0;
  const existing = new Set((await db.homeBanner.findMany({ select: { title: true } })).map((row) => row.title));
  for (const banner of BANNERS) {
    if (existing.has(banner.title)) continue;
    const file = photoPath(`${banner.photo}-1`);
    if (!file) continue;
    const imageKey = await upload(readFileSync(file), `banner-${banner.photo}`, "banner");
    await createHomeBanner(
      createHomeBannerSchema.parse({
        title: banner.title,
        subtitle: banner.subtitle,
        imageKey,
        linkUrl: banner.linkUrl,
        buttonLabel: banner.buttonLabel,
      }),
      ctx,
    );
    added += 1;
  }
  return added;
}

/** Replaces the photos of demo sarees that now have real photos (placeholders before). */
/** Real photos carry ", worn" in their first description; a stand-in card only the saree's name. */
const isRealPhoto = (altText: string) => altText.endsWith(", worn");

/**
 * Swaps stand-in cards for real photos where the photo folder now has them: the saree's own photos and
 * each colour's, separately. Photos that are already real stay, so it can be run again at any time.
 */
async function refreshPhotos(sarees: DemoSaree[]): Promise<number> {
  let refreshed = 0;
  for (const saree of sarees) {
    const product = await db.product.findUnique({
      where: { sku: saree.sku },
      select: {
        id: true,
        images: { select: { id: true, variantId: true, altText: true } },
        variants: { select: { id: true, sku: true } },
      },
    });
    if (!product) continue;
    let changed = false;
    const general = product.images.filter((image) => image.variantId === null);
    if (photoPath(`${saree.sku}-1`) && !general.some((image) => isRealPhoto(image.altText))) {
      for (const image of general) await deleteProductImage(product.id, image.id, ctx);
      await attachPhotos(product.id, await sareePhotos(saree), null, saree.sku);
      changed = true;
    }
    for (const variant of saree.variants ?? []) {
      const row = product.variants.find((entry) => entry.sku === `${saree.sku}-${variant.skuSuffix}`);
      if (!row || !photoPath(`${saree.sku}-${variant.skuSuffix}-1`)) continue;
      const own = product.images.filter((image) => image.variantId === row.id);
      if (own.some((image) => isRealPhoto(image.altText))) continue;
      for (const image of own) await deleteProductImage(product.id, image.id, ctx);
      await attachPhotos(product.id, await variantPhotos(saree, variant), row.id, `${saree.sku}-${variant.skuSuffix}`);
      changed = true;
    }
    if (changed) refreshed += 1;
  }
  return refreshed;
}

/** The image key a category audit entry set, if it set one (a creation names it, an update has from/to). */
function imageKeyOf(changes: unknown): string | null | undefined {
  if (typeof changes !== "object" || changes === null || !("imageKey" in changes)) return undefined;
  const value = (changes as { imageKey: unknown }).imageKey;
  if (typeof value === "string" || value === null) return value;
  if (typeof value === "object" && value !== null && "to" in value) return (value as { to: string | null }).to;
  return undefined;
}

/** True when the category's photo is the one this loader set (the system did it, not the owner since). */
async function photoSetByDemo(categoryId: string, key: string): Promise<boolean> {
  const entries = await db.auditLog.findMany({
    where: { entityType: "category", entityId: categoryId },
    orderBy: { createdAt: "desc" },
    take: 30,
    select: { adminId: true, changes: true },
  });
  const last = entries.find((entry) => imageKeyOf(entry.changes) !== undefined);
  return Boolean(last && last.adminId === null && imageKeyOf(last.changes) === key);
}

/**
 * Every demo saree's photos again from the photo folders (the studio versions where they exist), and the
 * demo's own category photos too. For when the photos themselves were made again.
 */
async function replacePhotos(
  sarees: DemoSaree[],
  categories: DemoCategory[],
): Promise<{ sarees: number; categories: number }> {
  let replaced = 0;
  for (const saree of sarees) {
    const product = await db.product.findUnique({
      where: { sku: saree.sku },
      select: { id: true, images: { select: { id: true } }, variants: { select: { id: true, sku: true } } },
    });
    if (!product) continue;
    for (const image of product.images) await deleteProductImage(product.id, image.id, ctx);
    await attachPhotos(product.id, await sareePhotos(saree), null, saree.sku);
    for (const variant of saree.variants ?? []) {
      const row = product.variants.find((entry) => entry.sku === `${saree.sku}-${variant.skuSuffix}`);
      if (row) {
        await attachPhotos(
          product.id,
          await variantPhotos(saree, variant),
          row.id,
          `${saree.sku}-${variant.skuSuffix}`,
        );
      }
    }
    replaced += 1;
    process.stdout.write(`\r${replaced}/${sarees.length} sarees   `);
  }
  console.log();
  let covers = 0;
  for (const entry of categories) {
    const row = await db.category.findUnique({ where: { slug: entry.slug }, select: { id: true, imageKey: true } });
    if (!row?.imageKey || !photoPath(`${entry.coverSku}-1`) || !(await photoSetByDemo(row.id, row.imageKey))) continue;
    await updateCategory(row.id, updateCategorySchema.parse({ imageKey: await coverPhoto(entry, sarees) }), ctx);
    covers += 1;
  }
  return { sarees: replaced, categories: covers };
}

async function removeDemo(): Promise<void> {
  const products = await db.product.findMany({
    where: { sku: { startsWith: DEMO_SKU_PREFIX }, status: { not: "ARCHIVED" } },
    select: { id: true },
  });
  for (const product of products) await archiveProduct(product.id, ctx);
  const banners = await db.homeBanner.findMany({ where: { title: { in: BANNERS.map((banner) => banner.title) } } });
  for (const banner of banners) await deleteHomeBanner(banner.id, ctx);
  console.log(`Demo removed: ${products.length} sarees archived, ${banners.length} banners deleted.`);
  console.log("The categories keep their new descriptions and photos (change them in Products → Categories).");
}

async function main(): Promise<void> {
  const sarees: DemoSaree[] = SAREES;
  const categories: DemoCategory[] = CATEGORIES;
  const where = databaseLabel();
  console.log(`Database: ${where}`);

  if (args.has("--remove")) return removeDemo();
  if (args.has("--replace-photos")) {
    const result = await replacePhotos(sarees, categories);
    console.log(`Photos replaced for ${result.sarees} sarees and ${result.categories} category covers.`);
    return;
  }
  if (args.has("--refresh-photos")) {
    console.log(`Photos replaced for ${await refreshPhotos(sarees)} sarees.`);
    console.log(`Category photos replaced: ${await refreshCategoryPhotos(categories, sarees)}.`);
    console.log(`Banners added: ${await loadBanners()}.`);
    return;
  }

  const categoryIds = await loadCategories(categories, sarees);
  const now = new Date();
  let added = 0;
  for (const [index, saree] of sarees.entries()) {
    const categoryId = categoryIds.get(saree.category);
    if (!categoryId) throw new Error(`${saree.sku}: unknown category ${saree.category}`);
    const result = await loadSaree(saree, categoryId, now);
    if (result === "added") added += 1;
    process.stdout.write(`\r${index + 1}/${sarees.length} sarees (${added} added)   `);
  }
  console.log();
  const banners = await loadBanners();
  const withPhotos = sarees.filter((saree) => photoPath(`${saree.sku}-1`)).length;
  console.log(`Done: ${added} sarees added, ${sarees.length - added} were there already; ${banners} banners added.`);
  console.log(
    `${withPhotos} of ${sarees.length} sarees have real photos${withPhotos < sarees.length ? " (the rest show coloured cards until pnpm demo:load --refresh-photos)" : ""}.`,
  );
  writeNote(path.join(NOTES_DIR, "last-load.json"), { at: now.toISOString(), database: where, added, banners });
}

main()
  .then(() => process.exit(0))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
