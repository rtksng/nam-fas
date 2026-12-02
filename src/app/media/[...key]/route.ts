import type { NextRequest } from "next/server";

import { getEnv } from "@/config/env";
import { getStorage, isPrivateKey } from "@/lib/storage";
import { assertValidKey } from "@/lib/storage/types";

export const dynamic = "force-dynamic";

/**
 * Serves public images (products, categories, branding) from local storage. With S3 storage the
 * database stores keys that resolve to the bucket/CDN URL instead, and this route is not used.
 * Keys under `private/` are never served here.
 */
export async function GET(_request: NextRequest, context: RouteContext<"/media/[...key]">): Promise<Response> {
  const { key: segments } = await context.params;
  const key = segments.join("/");
  try {
    assertValidKey(key);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (isPrivateKey(key) || !/\.(webp|jpe?g|png|avif)$/i.test(key)) {
    return new Response("Not found", { status: 404 });
  }
  // Checked before the storage client is made: the shop app has no S3 write keys to make one with.
  if (getEnv().STORAGE_DRIVER !== "local") return new Response("Not found", { status: 404 });
  const storage = getStorage();

  const object = await storage.read(key);
  if (!object) return new Response("Not found", { status: 404 });
  return new Response(object.body as BodyInit, {
    status: 200,
    headers: {
      "content-type": object.contentType,
      "content-length": String(object.size),
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'",
    },
  });
}
