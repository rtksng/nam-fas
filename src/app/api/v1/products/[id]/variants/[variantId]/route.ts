import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { updateVariantSchema, variantParamsSchema } from "@/modules/products/products.schemas";
import { updateVariant } from "@/modules/products/products.service";

/** Updates a named variant (not its stock). */
export const PATCH = apiHandler(
  { params: variantParamsSchema, body: updateVariantSchema },
  async ({ params, body, ctx }) => ok(await updateVariant(params.id, params.variantId, body, ctx)),
);
