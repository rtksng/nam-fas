import { apiHandler } from "@/lib/api/handler";
import { created } from "@/lib/api/responses";
import { createVariantSchema, productParamsSchema } from "@/modules/products/products.schemas";
import { createVariant } from "@/modules/products/products.service";

/** Adds a named variant (the first one converts the internal default variant). */
export const POST = apiHandler(
  { params: productParamsSchema, body: createVariantSchema },
  async ({ params, body, ctx }) => created(await createVariant(params.id, body, ctx)),
);
