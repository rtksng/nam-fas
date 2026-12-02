import { beforeEach, describe, expect, it } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { db } from "@/lib/db";
import { ConflictError, NotFoundError, ValidationError } from "@/lib/errors";
import { clearCatalogCache } from "@/modules/catalog/catalog.cache";
import { listPublicHomeBanners } from "@/modules/catalog/catalog.service";
import { HOME_BANNER_LIMITS } from "@/modules/home-banners/home-banners.rules";
import {
  createHomeBannerSchema,
  type CreateHomeBannerInput,
  updateHomeBannerSchema,
  type UpdateHomeBannerInput,
} from "@/modules/home-banners/home-banners.schemas";
import {
  createHomeBanner,
  deleteHomeBanner,
  listHomeBanners,
  reorderHomeBanners,
  updateHomeBanner,
} from "@/modules/home-banners/home-banners.service";

import { installTemporaryCategoryStorage, storedImageExists, storeUploadedImage } from "../helpers/categories-storage";
import { adminContext } from "../helpers/context";
import { queryAsOwner } from "../helpers/db";

installTemporaryCategoryStorage();

let ctx: ServiceContext;

beforeEach(async () => {
  ctx = await adminContext();
  clearCatalogCache();
});

const picture = () => storeUploadedImage("banners/2026/12");
const create = async (input: Partial<CreateHomeBannerInput> = {}) =>
  createHomeBanner(
    createHomeBannerSchema.parse({
      title: "The Wedding Edit",
      linkUrl: "/sarees?occasion=Wedding",
      imageKey: await picture(),
      ...input,
    }),
    ctx,
  );
const update = (id: string, input: UpdateHomeBannerInput) =>
  updateHomeBanner(id, updateHomeBannerSchema.parse(input), ctx);

function audit(action: string) {
  return db.auditLog.findMany({ where: { action }, orderBy: { createdAt: "asc" } });
}

describe("home banners", () => {
  it("are added at the end of the slideshow, with the default button text, and audited", async () => {
    const first = await create();
    const second = await create({ title: "Festive Silks", subtitle: "  Jewel tones  ", isActive: false });
    expect(first).toMatchObject({ title: "The Wedding Edit", buttonLabel: "Shop now", isActive: true, subtitle: null });
    expect(second).toMatchObject({ subtitle: "Jewel tones", isActive: false });
    expect(second.sortOrder).toBeGreaterThan(first.sortOrder);
    expect(first.imageUrl).toContain(first.imageKey);
    expect((await listHomeBanners()).map((banner) => banner.title)).toEqual(["The Wedding Edit", "Festive Silks"]);
    const entries = await audit("home_banner.created");
    expect(entries).toHaveLength(2);
    expect(entries[1]?.summary).toBe('Added home banner "Festive Silks" (hidden)');
  });

  it("need a banner upload that is still stored", async () => {
    await expect(create({ imageKey: await storeUploadedImage("categories/2026/12") })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(create({ imageKey: "banners/2026/12/missing.webp" })).rejects.toThrow(/could not be found/);
    expect(await db.homeBanner.count()).toBe(0);
  });

  it(`stop at ${HOME_BANNER_LIMITS.maxBanners}`, async () => {
    for (let index = 0; index < HOME_BANNER_LIMITS.maxBanners; index += 1) await create({ title: `Banner ${index}` });
    await expect(create({ title: "One too many" })).rejects.toBeInstanceOf(ConflictError);
    expect(await db.homeBanner.count()).toBe(HOME_BANNER_LIMITS.maxBanners);
  });

  it("change only what is sent; a replaced picture is deleted", async () => {
    const banner = await create();
    const unchanged = await update(banner.id, { title: "The Wedding Edit", linkUrl: banner.linkUrl });
    expect(unchanged.updatedAt).toBe(banner.updatedAt);
    expect(await audit("home_banner.updated")).toHaveLength(0);

    const newPicture = await picture();
    const saved = await update(banner.id, { title: "Bridal Silks", imageKey: newPicture, isActive: false });
    expect(saved).toMatchObject({ title: "Bridal Silks", imageKey: newPicture, isActive: false });
    expect(await storedImageExists(banner.imageKey)).toEqual([false, false]);
    expect(await storedImageExists(newPicture)).toEqual([true, true]);
    const [entry] = await audit("home_banner.updated");
    expect(entry?.changes).toMatchObject({
      title: { from: "The Wedding Edit", to: "Bridal Silks" },
      isActive: { from: true, to: false },
    });
    await expect(update("0199a6b2-0000-7000-8000-000000000000", { title: "x" })).rejects.toBeInstanceOf(NotFoundError);
  });

  it("are reordered only with every banner once", async () => {
    const [a, b, c] = [await create({ title: "A" }), await create({ title: "B" }), await create({ title: "C" })];
    const reordered = await reorderHomeBanners({ ids: [c.id, a.id, b.id] }, ctx);
    expect(reordered.map((banner) => banner.title)).toEqual(["C", "A", "B"]);
    expect(await audit("home_banner.reordered")).toHaveLength(1);
    await expect(reorderHomeBanners({ ids: [a.id, b.id] }, ctx)).rejects.toBeInstanceOf(ConflictError);
    await expect(reorderHomeBanners({ ids: [a.id, a.id, b.id] }, ctx)).rejects.toBeInstanceOf(ConflictError);
    // The same order again writes nothing.
    await reorderHomeBanners({ ids: [c.id, a.id, b.id] }, ctx);
    expect(await audit("home_banner.reordered")).toHaveLength(1);
  });

  it("are deleted with their picture", async () => {
    const banner = await create();
    await deleteHomeBanner(banner.id, ctx);
    expect(await db.homeBanner.count()).toBe(0);
    expect(await storedImageExists(banner.imageKey)).toEqual([false, false]);
    expect(await audit("home_banner.deleted")).toHaveLength(1);
    await expect(deleteHomeBanner(banner.id, ctx)).rejects.toBeInstanceOf(NotFoundError);
  });

  it("show on the website when shown, in order, as soon as they change", async () => {
    const hidden = await create({ title: "Hidden", isActive: false });
    const shown = await create({ title: "Shown", subtitle: "A line", buttonLabel: "Explore" });
    expect(await listPublicHomeBanners()).toEqual([
      {
        title: "Shown",
        subtitle: "A line",
        imageUrl: shown.imageUrl,
        linkUrl: "/sarees?occasion=Wedding",
        buttonLabel: "Explore",
      },
    ]);
    await update(hidden.id, { isActive: true });
    await reorderHomeBanners({ ids: [shown.id, hidden.id] }, ctx);
    expect((await listPublicHomeBanners()).map((banner) => banner.title)).toEqual(["Shown", "Hidden"]);
  });

  it("only ever link to the shop itself (the database checks it too)", async () => {
    for (const link of ["https://example.com", "//example.com/x", "javascript:alert(1)", "/\\example.com", "sarees"]) {
      expect(createHomeBannerSchema.safeParse({ title: "x", imageKey: "k", linkUrl: link }).success, link).toBe(false);
    }
    const banner = await create();
    await expect(
      queryAsOwner(`UPDATE home_banners SET link_url = '//example.com' WHERE id = $1`, [banner.id]),
    ).rejects.toThrow(/home_banners_link_url_chk/);
  });
});
