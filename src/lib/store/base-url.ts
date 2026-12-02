import "server-only";

import { getEnv } from "@/config/env";

/** The shop's own address (STORE_URL; one app for both: APP_URL), for links in search results and shares. */
export function storeBaseUrl(): URL | undefined {
  const env = getEnv();
  const base = env.STORE_URL ?? env.APP_URL;
  return base ? new URL(base) : undefined;
}

/** An absolute address on the shop for a path ("/sarees/x" → "https://www.example.in/sarees/x"). */
export function storeUrl(path: string): string {
  const base = storeBaseUrl();
  return base ? new URL(path, base).toString() : path;
}
