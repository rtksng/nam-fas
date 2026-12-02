import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { productParamsSchema, updateProductSchema } from "@/modules/products/products.schemas";
import { getProduct, updateProduct } from "@/modules/products/products.service";

/** Full product with category, variants (inventory + resolved pricing) and images. */
export const GET = apiHandler({ params: productParamsSchema }, async ({ params }) => ok(await getProduct(params.id)));

/** Partial update; prices are recomputed on the server and price changes audited. */
export const PATCH = apiHandler(
  { params: productParamsSchema, body: updateProductSchema },
  async ({ params, body, ctx }) => ok(await updateProduct(params.id, body, ctx)),
);
