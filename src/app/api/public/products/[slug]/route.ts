import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { publicProductParamsSchema } from "@/modules/catalog/catalog.schemas";
import { getPublicProduct } from "@/modules/catalog/catalog.service";

/** A product page by its web address name: details, photos and the variants to choose from. No sign-in. */
export const GET = apiHandler({ auth: "public", params: publicProductParamsSchema }, async ({ params }) =>
  ok(await getPublicProduct(params.slug)),
);
