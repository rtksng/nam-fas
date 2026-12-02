import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { variantParamsSchema } from "@/modules/products/products.schemas";
import { archiveVariant } from "@/modules/products/products.service";

/** Archives a variant (not the last active one of an active product, nor while units are reserved). */
export const POST = apiHandler({ params: variantParamsSchema }, async ({ params, ctx }) =>
  ok(await archiveVariant(params.id, params.variantId, ctx)),
);
