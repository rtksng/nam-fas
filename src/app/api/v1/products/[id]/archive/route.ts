import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { productParamsSchema } from "@/modules/products/products.schemas";
import { archiveProduct } from "@/modules/products/products.service";

/** Archives the product (never deleted; restore with PATCH status). */
export const POST = apiHandler({ params: productParamsSchema }, async ({ params, ctx }) =>
  ok(await archiveProduct(params.id, ctx)),
);
