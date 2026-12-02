import "server-only";

import { randomUUID } from "node:crypto";

import sharp from "sharp";

import { UPLOAD_LIMITS } from "@/config/constants";
import { db } from "@/lib/db";
import { PayloadTooLargeError, UnsupportedMediaTypeError } from "@/lib/errors";

import { getStorage } from "./index";
import { isValidKey, thumbnailKeyFor } from "./types";

export type UploadPurpose = "product" | "category" | "logo" | "banner";

export interface ProcessedImage {
  key: string;
  url: string;
  thumbnailKey: string;
  thumbnailUrl: string;
  width: number;
  height: number;
  sizeBytes: number;
  mimeType: "image/webp";
}

type DetectedType = "image/jpeg" | "image/png" | "image/webp" | "image/avif";

/** Detects the real image type from magic bytes (never trust the client's Content-Type or extension). */
export function detectImageType(bytes: Uint8Array): DetectedType | null {
  if (bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.slice(start, end));
  if (ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (ascii(4, 8) === "ftyp" && ["avif", "avis"].includes(ascii(8, 12))) return "image/avif";
  return null;
}

function keyPrefix(purpose: UploadPurpose, now = new Date()): string {
  const yyyy = now.getUTCFullYear();
  const mm = String(now.getUTCMonth() + 1).padStart(2, "0");
  switch (purpose) {
    case "product":
      return `products/${yyyy}/${mm}`;
    case "category":
      return `categories/${yyyy}/${mm}`;
    case "logo":
      return "branding";
    case "banner":
      return `banners/${yyyy}/${mm}`;
  }
}

/** True when `key` is a well-formed main-image key produced by an upload with this purpose. */
export function isKeyForPurpose(key: string, purpose: UploadPurpose): boolean {
  const prefix = { product: "products/", category: "categories/", logo: "branding/", banner: "banners/" }[purpose];
  return isValidKey(key) && key.startsWith(prefix) && key.endsWith(".webp") && !key.endsWith("-thumb.webp");
}

/** Thumbnail key derived from a main image key (defined in ./types, which the shop app can load without sharp). */
export { thumbnailKeyFor };

/** The most pixels any upload may have: what the server agrees to decode (about 4 bytes each in memory). */
const MAX_PIXELS = UPLOAD_LIMITS.maxImageDimension ** 2;

/** Checks an uploaded image (size, magic bytes, full decode, dimensions, not animated); its bytes. */
async function checkedImageBytes(
  file: File,
  maxBytes: number = UPLOAD_LIMITS.maxImageBytes,
  maxPixels: number = MAX_PIXELS,
): Promise<Uint8Array> {
  if (file.size === 0) throw new UnsupportedMediaTypeError("The uploaded file is empty.");
  if (file.size > maxBytes) {
    throw new PayloadTooLargeError(`Images must be at most ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  }
  const input = new Uint8Array(await file.arrayBuffer());
  const detected = detectImageType(input);
  if (!detected) throw new UnsupportedMediaTypeError("Only JPEG, PNG, WebP or AVIF images are allowed.");

  // Reads only the header: the size is checked (below, with a clear message) before any pixel is decoded.
  const metadata = await sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" })
    .metadata()
    .catch(() => {
      throw new UnsupportedMediaTypeError("The image could not be read. It may be corrupt.");
    });
  const width = metadata.width ?? 0;
  const height = metadata.height ?? 0;
  if (width < UPLOAD_LIMITS.minImageDimension || height < UPLOAD_LIMITS.minImageDimension) {
    throw new UnsupportedMediaTypeError(`Images must be at least ${UPLOAD_LIMITS.minImageDimension}×${UPLOAD_LIMITS.minImageDimension} pixels.`);
  }
  if (width > UPLOAD_LIMITS.maxImageDimension || height > UPLOAD_LIMITS.maxImageDimension) {
    throw new UnsupportedMediaTypeError(`Images must be at most ${UPLOAD_LIMITS.maxImageDimension} pixels on each side.`);
  }
  if (width * height > maxPixels) {
    throw new UnsupportedMediaTypeError("This image is too big. Please choose a smaller one, such as a screenshot of it.");
  }
  if ((metadata.pages ?? 1) > 1) throw new UnsupportedMediaTypeError("Animated images are not supported.");
  return input;
}

/**
 * Re-encodes an uploaded image to WebP (at most `maxDimension` px a side, metadata such as the location
 * stripped) without storing it: return-request photos, kept in the database. `maxPixels` keeps what
 * anyone on the internet may make the server decode small.
 */
export async function reencodeImage(
  file: File,
  options: { maxDimension: number; quality: number; maxBytes?: number; maxPixels?: number },
): Promise<{ bytes: Uint8Array<ArrayBuffer>; width: number; height: number }> {
  const maxPixels = options.maxPixels ?? MAX_PIXELS;
  const input = await checkedImageBytes(file, options.maxBytes, maxPixels);
  const output = await sharp(input, { limitInputPixels: maxPixels, failOn: "error" })
    .rotate()
    .resize({ width: options.maxDimension, height: options.maxDimension, fit: "inside", withoutEnlargement: true })
    .webp({ quality: options.quality })
    .toBuffer({ resolveWithObject: true })
    .catch(() => {
      throw new UnsupportedMediaTypeError("The image could not be processed. It may be corrupt.");
    });
  return { bytes: new Uint8Array(output.data), width: output.info.width, height: output.info.height };
}

/**
 * Validates (size, magic bytes, full decode, dimensions) and re-encodes an uploaded image to WebP with
 * metadata stripped, then stores the image and a thumbnail. Re-encoding neutralizes polyglot files. The
 * upload is recorded as pending: unattached after 24 hours, its files are deleted.
 */
export async function processAndStoreImage(file: File, purpose: UploadPurpose): Promise<ProcessedImage> {
  const input = await checkedImageBytes(file);

  const pipeline = () =>
    sharp(input, { limitInputPixels: MAX_PIXELS, failOn: "error" }).rotate();

  const processingFailed = () => {
    throw new UnsupportedMediaTypeError("The image could not be processed. It may be corrupt.");
  };
  const main = await pipeline()
    .resize({ width: UPLOAD_LIMITS.outputMaxDimension, height: UPLOAD_LIMITS.outputMaxDimension, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 82 })
    .toBuffer({ resolveWithObject: true })
    .catch(processingFailed);
  const thumb = await pipeline()
    .resize({ width: UPLOAD_LIMITS.thumbnailDimension, height: UPLOAD_LIMITS.thumbnailDimension, fit: "inside", withoutEnlargement: true })
    .webp({ quality: 75 })
    .toBuffer()
    .catch(processingFailed);

  const storage = getStorage();
  const id = randomUUID();
  const key = `${keyPrefix(purpose)}/${id}.webp`;
  const thumbnailKey = thumbnailKeyFor(key);
  // Recorded before the files are written, so no stored upload is ever unknown to the hourly clean-up
  // (modules/uploads): its files go if nothing uses them within 24 hours.
  await db.pendingUpload.create({ data: { key, thumbnailKey, purpose } });
  await storage.put(key, new Uint8Array(main.data), "image/webp");
  try {
    await storage.put(thumbnailKey, new Uint8Array(thumb), "image/webp");
  } catch (error) {
    await storage.delete(key).catch(() => undefined);
    throw error;
  }

  return {
    key,
    url: storage.publicUrl(key),
    thumbnailKey,
    thumbnailUrl: storage.publicUrl(thumbnailKey),
    width: main.info.width,
    height: main.info.height,
    sizeBytes: main.data.byteLength,
    mimeType: "image/webp",
  };
}

/** Deletes an image and its thumbnail (best effort). */
export async function deleteStoredImage(key: string | null | undefined): Promise<void> {
  if (!key) return;
  const storage = getStorage();
  await Promise.allSettled([storage.delete(key), storage.delete(thumbnailKeyFor(key))]);
}
