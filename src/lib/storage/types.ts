/**
 * Storage abstraction. Only object keys are stored in PostgreSQL; files live in local storage
 * (development) or an S3-compatible bucket (production).
 *
 * Key layout:
 *   products/YYYY/MM/<uuid>.webp (+ -thumb.webp)    public
 *   categories/YYYY/MM/<uuid>.webp                   public
 *   branding/<uuid>.webp                             public
 *   private/labels/<shipmentId>.pdf                  never served publicly
 */

export interface StoredObject {
  body: Uint8Array;
  contentType: string;
  size: number;
}

export interface StorageProvider {
  readonly driver: "local" | "s3";
  put(key: string, body: Uint8Array, contentType: string): Promise<void>;
  read(key: string): Promise<StoredObject | null>;
  exists(key: string): Promise<boolean>;
  delete(key: string): Promise<void>;
  /** Public URL for public keys (never call for `private/` keys). */
  publicUrl(key: string): string;
}

/**
 * Folders of lower-case letters, digits, "_" and "-" (starting and ending with a letter or digit), then
 * the file name. Each folder can be matched only one way: anyone can send a key to /media, and a pattern
 * with two ways per folder (`[a-z0-9]+(?:[a-z0-9_-]*[a-z0-9])?`) took time doubling with every folder on
 * a key that fails at its end ("aa/" 40 times, then "!": hours of a blocked server).
 */
const KEY_PATTERN = /^(?:[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?\/)*[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** True for a well-formed storage key: relative, no traversal, no backslashes, limited charset. */
export function isValidKey(key: string): boolean {
  return Boolean(key) && key.length <= 512 && !key.includes("..") && !key.startsWith("/") && !key.includes("\\") && KEY_PATTERN.test(key);
}

/** Throws for a malformed storage key (writes, deletes and URLs: a bad key there is a programming error). */
export function assertValidKey(key: string): void {
  if (!isValidKey(key)) throw new Error(`Invalid storage key: ${key}`);
}

export function isPrivateKey(key: string): boolean {
  return key.startsWith("private/");
}

/** The thumbnail stored next to an uploaded image (`…/<uuid>.webp` → `…/<uuid>-thumb.webp`). */
export function thumbnailKeyFor(key: string): string {
  return key.replace(/\.webp$/, "-thumb.webp");
}
