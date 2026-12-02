import "server-only";

import { getEnv } from "@/config/env";
import { db } from "@/lib/db";
import { logger } from "@/lib/logger";
import { getStorage } from "@/lib/storage";

/**
 * Photos uploaded but never attached (a dialog closed after uploading, an attach that failed) would stay
 * in storage forever. Every upload is recorded in `pending_uploads` (lib/storage/images.ts); every hour
 * the admin app looks at those older than UNUSED_UPLOAD_HOURS: files nothing uses (a product photo, a
 * category image, a home banner, the logo) are deleted, and the record is dropped either way.
 */

/** How long an upload may wait to be attached (a product form left open overnight still works). */
export const UNUSED_UPLOAD_HOURS = 24;
/** Uploads looked at per run (the next run takes the rest). */
const BATCH = 200;
const INTERVAL_MS = 60 * 60_000;

/** True when a product photo, a category, a home banner or the shop's logo uses the stored image `key`. */
async function isInUse(key: string): Promise<boolean> {
  const [photos, categories, banners, logos] = await Promise.all([
    db.productImage.count({ where: { storageKey: key } }),
    db.category.count({ where: { imageKey: key } }),
    db.homeBanner.count({ where: { imageKey: key } }),
    db.businessSettings.count({ where: { logoKey: key } }),
  ]);
  return photos + categories + banners + logos > 0;
}

export async function removeUnusedUploads(now: Date = new Date()): Promise<{ deleted: number; inUse: number }> {
  const cutoff = new Date(now.getTime() - UNUSED_UPLOAD_HOURS * 60 * 60_000);
  const due = await db.pendingUpload.findMany({
    where: { createdAt: { lt: cutoff } },
    orderBy: { createdAt: "asc" },
    take: BATCH,
  });
  const storage = getStorage();
  const result = { deleted: 0, inUse: 0 };
  for (const upload of due) {
    if (await isInUse(upload.key)) {
      result.inUse += 1;
    } else {
      // Files first: a record dropped before a failed delete would leave them unknown again.
      await storage.delete(upload.key);
      if (upload.thumbnailKey) await storage.delete(upload.thumbnailKey);
      result.deleted += 1;
    }
    await db.pendingUpload.deleteMany({ where: { key: upload.key } });
  }
  if (result.deleted > 0) logger.info("unused uploads deleted", result);
  return result;
}

const state = globalThis as unknown as { __uploadsCleanup?: ReturnType<typeof setInterval> };

/** Starts the hourly clean-up once per process (the admin app; not in tests). */
export function startUploadsCleanup(): void {
  if (state.__uploadsCleanup || getEnv().NODE_ENV === "test") return;
  state.__uploadsCleanup = setInterval(
    () =>
      void removeUnusedUploads().catch((error: unknown) =>
        logger.warn("unused uploads could not be removed", { error }),
      ),
    INTERVAL_MS,
  );
  state.__uploadsCleanup.unref?.();
}
