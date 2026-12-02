import { apiHandler } from "@/lib/api/handler";
import { created, ok } from "@/lib/api/responses";
import { createHomeBannerSchema } from "@/modules/home-banners/home-banners.schemas";
import { createHomeBanner, listHomeBanners } from "@/modules/home-banners/home-banners.service";

/** Every home page banner (shown and hidden), in slideshow order. */
export const GET = apiHandler({}, async () => ok(await listHomeBanners()));

/** Adds a banner at the end of the slideshow (its picture: a "banner" upload). */
export const POST = apiHandler({ body: createHomeBannerSchema }, async ({ body, ctx }) =>
  created(await createHomeBanner(body, ctx)),
);
