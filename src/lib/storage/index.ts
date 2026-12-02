import "server-only";

import { getEnv } from "@/config/env";

import { LocalStorageProvider } from "./local";
import { S3StorageProvider } from "./s3";
import type { StorageProvider } from "./types";

export * from "./types";

let instance: StorageProvider | undefined;

/** Storage provider selected by STORAGE_DRIVER (local by default). */
export function getStorage(): StorageProvider {
  if (instance) return instance;
  const env = getEnv();
  if (env.STORAGE_DRIVER === "s3") {
    instance = new S3StorageProvider({
      bucket: env.S3_BUCKET!,
      region: env.S3_REGION!,
      endpoint: env.S3_ENDPOINT,
      accessKeyId: env.S3_ACCESS_KEY_ID!,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY!,
      publicBaseUrl: env.S3_PUBLIC_BASE_URL!,
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
    });
  } else {
    instance = new LocalStorageProvider(env.STORAGE_LOCAL_DIR);
  }
  return instance;
}

/** For tests: inject a provider (e.g. a temp directory). */
export function setStorageForTesting(provider: StorageProvider | undefined): void {
  instance = provider;
}
