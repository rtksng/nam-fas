import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { reorderHomeBannersSchema } from "@/modules/home-banners/home-banners.schemas";
import { reorderHomeBanners } from "@/modules/home-banners/home-banners.service";

/** Puts the banners in a new order: `ids` lists every banner once, first slide first. */
export const PUT = apiHandler({ body: reorderHomeBannersSchema }, async ({ body, ctx }) =>
  ok(await reorderHomeBanners(body, ctx)),
);
