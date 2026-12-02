import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { productParamsSchema, reorderProductImagesSchema } from "@/modules/products/products.schemas";
import { reorderProductImages } from "@/modules/products/products.service";

/** Re-orders all images of the product (first = primary). */
export const PUT = apiHandler(
  { params: productParamsSchema, body: reorderProductImagesSchema },
  async ({ params, body, ctx }) => ok(await reorderProductImages(params.id, body.imageIds, ctx)),
);
