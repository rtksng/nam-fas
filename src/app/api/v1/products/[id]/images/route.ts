import { apiHandler } from "@/lib/api/handler";
import { created } from "@/lib/api/responses";
import { addProductImageSchema, productParamsSchema } from "@/modules/products/products.schemas";
import { addProductImage } from "@/modules/products/products.service";

/** Attaches an uploaded image (key from POST /uploads, purpose "product"); appended at the end. */
export const POST = apiHandler(
  { params: productParamsSchema, body: addProductImageSchema },
  async ({ params, body, ctx }) => created(await addProductImage(params.id, body, ctx)),
);
