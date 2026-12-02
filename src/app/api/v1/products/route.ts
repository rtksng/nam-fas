import { apiHandler } from "@/lib/api/handler";
import { created, paginated } from "@/lib/api/responses";
import { createProductSchema, listProductsQuerySchema } from "@/modules/products/products.schemas";
import { createProduct, listProducts } from "@/modules/products/products.service";

/** Paginated product list (search, category, status, stock filters, sort). */
export const GET = apiHandler({ query: listProductsQuerySchema }, async ({ query }) => {
  const { data, meta } = await listProducts(query);
  return paginated(data, meta);
});

/** Creates a product with its default variant and inventory (+ opening stock). */
export const POST = apiHandler({ body: createProductSchema }, async ({ body, ctx }) =>
  created(await createProduct(body, ctx)),
);
