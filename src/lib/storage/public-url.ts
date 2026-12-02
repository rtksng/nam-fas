import "server-only";

import { getEnv } from "@/config/env";

import { assertValidKey } from "./types";

/**
 * The public address of a stored image, without the storage client: the shop app only shows images, so
 * it needs neither the bucket's write keys nor the image library. The same addresses as
 * `getStorage().publicUrl` (local storage: `/media/…`; S3: under `S3_PUBLIC_BASE_URL`).
 */
export function publicImageUrl(key: string): string {
  assertValidKey(key);
  const env = getEnv();
  if (env.STORAGE_DRIVER === "s3" && env.S3_PUBLIC_BASE_URL) {
    return `${env.S3_PUBLIC_BASE_URL.replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
  }
  return `/media/${key}`;
}
