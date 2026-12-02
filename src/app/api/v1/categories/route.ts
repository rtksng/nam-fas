import { apiHandler } from "@/lib/api/handler";
import { created, paginated } from "@/lib/api/responses";
import { createCategorySchema, listCategoriesQuerySchema } from "@/modules/categories/categories.schemas";
import { createCategory, listCategories } from "@/modules/categories/categories.service";

/** Lists categories (non-archived unless `status` is given) with product counts. */
export const GET = apiHandler({ query: listCategoriesQuerySchema }, async ({ query }) => {
  const result = await listCategories(query);
  return paginated(result.data, result.meta);
});

/** Creates a category; the slug is generated from the name when omitted. */
export const POST = apiHandler({ body: createCategorySchema }, async ({ body, ctx }) =>
  created(await createCategory(body, ctx)),
);
