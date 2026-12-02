import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { homeBannerParamsSchema, updateHomeBannerSchema } from "@/modules/home-banners/home-banners.schemas";
import { deleteHomeBanner, updateHomeBanner } from "@/modules/home-banners/home-banners.service";

/** Edits a banner (any of its fields); a replaced picture is deleted. */
export const PATCH = apiHandler(
  { params: homeBannerParamsSchema, body: updateHomeBannerSchema },
  async ({ params, body, ctx }) => ok(await updateHomeBanner(params.id, body, ctx)),
);

/** Deletes a banner and its picture. */
export const DELETE = apiHandler({ params: homeBannerParamsSchema }, async ({ params, ctx }) => {
  await deleteHomeBanner(params.id, ctx);
  return ok({ id: params.id, deleted: true });
});
