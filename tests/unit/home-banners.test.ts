import { describe, expect, it } from "vitest";

import {
  bannerToFormValues,
  movedOrder,
  toCreateBannerPayload,
  toUpdateBannerPayload,
} from "@/app/(admin)/admin/home-banners/_components/banner-form-values";
import { isSameIdSet, isShopPath, sortOrdersFor } from "@/modules/home-banners/home-banners.rules";
import { createHomeBannerSchema, reorderHomeBannersSchema } from "@/modules/home-banners/home-banners.schemas";
import type { HomeBannerDto } from "@/modules/home-banners/home-banners.types";

describe("home banner rules", () => {
  it("link only to pages of the shop", () => {
    for (const path of [
      "/",
      "/sarees",
      "/sarees?occasion=Wedding&occasion=Puja",
      "/category/bridal-sarees",
      "/sarees?max=1999",
    ]) {
      expect(isShopPath(path), path).toBe(true);
    }
    for (const path of [
      "",
      "sarees",
      "https://example.com",
      "//example.com",
      "/\\example.com",
      "/sarees\\x",
      "/a b",
      "/x#y",
      `/${"a".repeat(300)}`,
    ]) {
      expect(isShopPath(path), path).toBe(false);
    }
  });

  it("order and compare banner lists", () => {
    expect(sortOrdersFor(3)).toEqual([10, 20, 30]);
    expect(isSameIdSet(["a", "b"], ["b", "a"])).toBe(true);
    expect(isSameIdSet(["a", "b"], ["a", "a"])).toBe(false);
    expect(isSameIdSet(["a", "b"], ["a", "b", "c"])).toBe(false);
    expect(movedOrder(["a", "b", "c"], "b", -1)).toEqual(["b", "a", "c"]);
    expect(movedOrder(["a", "b", "c"], "c", 1)).toBeNull();
    expect(movedOrder(["a", "b", "c"], "x", 1)).toBeNull();
  });

  it("check what a banner needs", () => {
    const parsed = createHomeBannerSchema.parse({
      title: " Wedding ",
      imageKey: "banners/k.webp",
      linkUrl: " /sarees ",
      subtitle: "",
    });
    expect(parsed).toEqual({
      title: "Wedding",
      subtitle: null,
      imageKey: "banners/k.webp",
      linkUrl: "/sarees",
      buttonLabel: "Shop now",
      isActive: true,
    });
    expect(createHomeBannerSchema.safeParse({ title: "", imageKey: "k", linkUrl: "/" }).success).toBe(false);
    expect(createHomeBannerSchema.safeParse({ title: "x", imageKey: "", linkUrl: "/" }).success).toBe(false);
    expect(createHomeBannerSchema.safeParse({ title: "x".repeat(81), imageKey: "k", linkUrl: "/" }).success).toBe(
      false,
    );
    expect(reorderHomeBannersSchema.safeParse({ ids: ["nope"] }).success).toBe(false);
  });

  it("map the admin form to the API (an unchanged picture is left out)", () => {
    const banner: HomeBannerDto = {
      id: "0199a6b2-0000-7000-8000-000000000001",
      title: "Wedding",
      subtitle: null,
      imageKey: "banners/2026/12/a.webp",
      imageUrl: "/media/banners/2026/12/a.webp",
      thumbnailUrl: "/media/banners/2026/12/a-thumb.webp",
      linkUrl: "/sarees",
      buttonLabel: "Shop now",
      sortOrder: 10,
      isActive: true,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const values = createHomeBannerSchema.parse(bannerToFormValues(banner));
    expect(toUpdateBannerPayload(values, banner)).not.toHaveProperty("imageKey");
    expect(toUpdateBannerPayload({ ...values, imageKey: "banners/2026/12/b.webp" }, banner)).toMatchObject({
      imageKey: "banners/2026/12/b.webp",
    });
    expect(toCreateBannerPayload(values)).toEqual({
      title: "Wedding",
      subtitle: null,
      imageKey: "banners/2026/12/a.webp",
      linkUrl: "/sarees",
      buttonLabel: "Shop now",
      isActive: true,
    });
  });
});
