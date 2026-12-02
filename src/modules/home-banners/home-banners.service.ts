import "server-only";

import type { Prisma } from "@/generated/prisma/client";
import type { ServiceContext } from "@/lib/api/handler";
import { db, type Tx, withTransaction } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { assertValidKey, getStorage } from "@/lib/storage";
import { deleteStoredImage, isKeyForPurpose, thumbnailKeyFor } from "@/lib/storage/images";
import { idSchema } from "@/lib/validation/common";
import { diffFields, recordAudit } from "@/modules/audit/audit.service";

import { HOME_BANNER_LIMITS, isSameIdSet, sortOrdersFor } from "./home-banners.rules";
import type { CreateHomeBanner, ReorderHomeBanners, UpdateHomeBanner } from "./home-banners.schemas";
import type { HomeBannerDto } from "./home-banners.types";

/**
 * The home page slideshow (docs/api.md "Home banners"): the owner adds, edits, hides, deletes and orders
 * the banners in the admin; the website shows the active ones in order (catalog.service). Writes take one
 * lock for all banners, so the count limit and the order stay right when two edits meet.
 */

const BANNER_SELECT = {
  id: true,
  title: true,
  subtitle: true,
  imageKey: true,
  linkUrl: true,
  buttonLabel: true,
  sortOrder: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.HomeBannerSelect;

type BannerRow = Prisma.HomeBannerGetPayload<{ select: typeof BANNER_SELECT }>;

const ORDER: Prisma.HomeBannerOrderByWithRelationInput[] = [{ sortOrder: "asc" }, { createdAt: "asc" }, { id: "asc" }];

const AUDITED_FIELDS = ["title", "subtitle", "imageKey", "linkUrl", "buttonLabel", "isActive"] as const;

function publicUrl(key: string): string | null {
  try {
    return getStorage().publicUrl(key);
  } catch {
    return null;
  }
}

function toDto(row: BannerRow): HomeBannerDto {
  return {
    id: row.id,
    title: row.title,
    subtitle: row.subtitle,
    imageKey: row.imageKey,
    imageUrl: publicUrl(row.imageKey),
    thumbnailUrl: publicUrl(thumbnailKeyFor(row.imageKey)),
    linkUrl: row.linkUrl,
    buttonLabel: row.buttonLabel,
    sortOrder: row.sortOrder,
    isActive: row.isActive,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** One lock for every banner write (the count limit and the order are about all of them). */
async function lockBanners(tx: Tx): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('home_banners', 0))`;
}

function invalidImage(message: string): ValidationError {
  return new ValidationError(message, [{ path: "imageKey", message }]);
}

/** The key must come from a banner upload (`POST /uploads`, purpose "banner") and the file must exist. */
async function assertBannerImageAvailable(key: string): Promise<void> {
  let valid = isKeyForPurpose(key, "banner");
  if (valid) {
    try {
      assertValidKey(key);
    } catch {
      valid = false;
    }
  }
  if (!valid) throw invalidImage("This picture was not uploaded as a banner. Please upload it again.");
  if (!(await getStorage().exists(key)))
    throw invalidImage("The uploaded picture could not be found. Please upload it again.");
}

/** Deletes a picture no banner uses any more. Best effort, after the commit. */
async function deleteImageIfUnused(key: string): Promise<void> {
  try {
    if ((await db.homeBanner.count({ where: { imageKey: key } })) === 0) await deleteStoredImage(key);
  } catch (error) {
    logger.warn("banner picture cleanup failed", { key, error });
  }
}

// ───────────── Queries ─────────────

/** Every banner (shown and hidden), in slideshow order. */
export async function listHomeBanners(): Promise<HomeBannerDto[]> {
  const rows = await db.homeBanner.findMany({ orderBy: ORDER, select: BANNER_SELECT });
  return rows.map(toDto);
}

// ───────────── Commands ─────────────

/** Adds a banner at the end of the slideshow. At most HOME_BANNER_LIMITS.maxBanners banners. */
export async function createHomeBanner(input: CreateHomeBanner, ctx: ServiceContext): Promise<HomeBannerDto> {
  await assertBannerImageAvailable(input.imageKey);
  return withTransaction(async (tx) => {
    await lockBanners(tx);
    const existing = await tx.homeBanner.findMany({ select: { sortOrder: true } });
    if (existing.length >= HOME_BANNER_LIMITS.maxBanners) {
      throw new ConflictError(
        `There can be at most ${HOME_BANNER_LIMITS.maxBanners} banners. Delete one you no longer need first.`,
      );
    }
    const sortOrder = Math.max(0, ...existing.map((row) => row.sortOrder)) + 10;
    const row = await tx.homeBanner.create({
      data: {
        title: input.title,
        subtitle: input.subtitle ?? null,
        imageKey: input.imageKey,
        linkUrl: input.linkUrl,
        buttonLabel: input.buttonLabel,
        isActive: input.isActive,
        sortOrder,
      },
      select: BANNER_SELECT,
    });
    await recordAudit(tx, ctx, {
      action: "home_banner.created",
      entityType: "home_banner",
      entityId: row.id,
      summary: `Added home banner "${row.title}"${row.isActive ? "" : " (hidden)"}`,
      changes: { title: row.title, linkUrl: row.linkUrl, isActive: row.isActive, imageKey: row.imageKey },
    });
    return toDto(row);
  });
}

/** Edits a banner (PATCH: unchanged fields are left alone). A replaced picture is deleted after the commit. */
export async function updateHomeBanner(
  id: string,
  input: UpdateHomeBanner,
  ctx: ServiceContext,
): Promise<HomeBannerDto> {
  if (!idSchema.safeParse(id).success) throw new NotFoundError("Banner");
  if (input.imageKey) {
    const existing = await db.homeBanner.findUnique({ where: { id }, select: { imageKey: true } });
    if (existing && input.imageKey !== existing.imageKey) await assertBannerImageAvailable(input.imageKey);
  }
  const result = await withTransaction(async (tx) => {
    await lockBanners(tx);
    const current = await tx.homeBanner.findUnique({ where: { id }, select: BANNER_SELECT });
    if (!current) throw new NotFoundError("Banner");
    const data: Prisma.HomeBannerUpdateInput = {};
    if (input.title !== undefined && input.title !== current.title) data.title = input.title;
    if (input.subtitle !== undefined && input.subtitle !== current.subtitle) data.subtitle = input.subtitle;
    if (input.imageKey !== undefined && input.imageKey !== current.imageKey) data.imageKey = input.imageKey;
    if (input.linkUrl !== undefined && input.linkUrl !== current.linkUrl) data.linkUrl = input.linkUrl;
    if (input.buttonLabel !== undefined && input.buttonLabel !== current.buttonLabel)
      data.buttonLabel = input.buttonLabel;
    if (input.isActive !== undefined && input.isActive !== current.isActive) data.isActive = input.isActive;
    if (Object.keys(data).length === 0) return { banner: toDto(current), replacedImageKey: null };

    const row = await tx.homeBanner.update({ where: { id }, data, select: BANNER_SELECT });
    const changes = diffFields(current, row, AUDITED_FIELDS);
    await recordAudit(tx, ctx, {
      action: "home_banner.updated",
      entityType: "home_banner",
      entityId: id,
      summary: `Updated home banner "${row.title}": ${Object.keys(changes).join(", ")}`,
      changes,
    });
    return { banner: toDto(row), replacedImageKey: data.imageKey ? current.imageKey : null };
  });
  if (result.replacedImageKey) await deleteImageIfUnused(result.replacedImageKey);
  return result.banner;
}

/** Deletes a banner (nothing else refers to one); its picture goes too when nothing else uses it. */
export async function deleteHomeBanner(id: string, ctx: ServiceContext): Promise<void> {
  if (!idSchema.safeParse(id).success) throw new NotFoundError("Banner");
  const imageKey = await withTransaction(async (tx) => {
    await lockBanners(tx);
    const current = await tx.homeBanner.findUnique({ where: { id }, select: BANNER_SELECT });
    if (!current) throw new NotFoundError("Banner");
    await tx.homeBanner.delete({ where: { id } });
    await recordAudit(tx, ctx, {
      action: "home_banner.deleted",
      entityType: "home_banner",
      entityId: id,
      summary: `Deleted home banner "${current.title}"`,
      changes: { title: current.title, linkUrl: current.linkUrl, imageKey: current.imageKey },
    });
    return current.imageKey;
  });
  await deleteImageIfUnused(imageKey);
}

/** Puts the banners in a new order: `ids` must hold every banner exactly once. */
export async function reorderHomeBanners(input: ReorderHomeBanners, ctx: ServiceContext): Promise<HomeBannerDto[]> {
  return withTransaction(async (tx) => {
    await lockBanners(tx);
    const current = await tx.homeBanner.findMany({ orderBy: ORDER, select: { id: true } });
    const currentIds = current.map((row) => row.id);
    if (!isSameIdSet(currentIds, input.ids)) {
      throw new ConflictError("The banners changed while you were ordering them. Reload the page and try again.");
    }
    const orders = sortOrdersFor(input.ids.length);
    if (input.ids.some((id, index) => id !== currentIds[index])) {
      for (const [index, id] of input.ids.entries()) {
        await tx.homeBanner.update({ where: { id }, data: { sortOrder: orders[index] } });
      }
      await recordAudit(tx, ctx, {
        action: "home_banner.reordered",
        entityType: "home_banner",
        summary: "Changed the order of the home banners",
        changes: { order: { from: currentIds, to: input.ids } },
      });
    }
    const rows = await tx.homeBanner.findMany({ orderBy: ORDER, select: BANNER_SELECT });
    return rows.map(toDto);
  });
}
