import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { imageParamsSchema, updateProductImageSchema } from "@/modules/products/products.schemas";
import { deleteProductImage, updateProductImage } from "@/modules/products/products.service";

/** Updates alt text / variant link, or replaces the file with a new `key` (old files deleted). */
export const PATCH = apiHandler(
  { params: imageParamsSchema, body: updateProductImageSchema },
  async ({ params, body, ctx }) => ok(await updateProductImage(params.id, params.imageId, body, ctx)),
);

/** Deletes the image record and its stored files. */
export const DELETE = apiHandler({ params: imageParamsSchema }, async ({ params, ctx }) =>
  ok(await deleteProductImage(params.id, params.imageId, ctx)),
);
