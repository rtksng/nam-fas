import { apiHandler } from "@/lib/api/handler";
import { paginated } from "@/lib/api/responses";
import { publicProductsQuerySchema } from "@/modules/catalog/catalog.schemas";
import { listPublicProducts } from "@/modules/catalog/catalog.service";

/**
 * Product cards, 24 a page: filters `category`, `fabric`, `color`, `sareeType`, `occasion`, `minPrice`,
 * `maxPrice` (paise), `featured`, `inStock`; `sort` newest, price_asc or price_desc. No sign-in.
 */
export const GET = apiHandler({ auth: "public", query: publicProductsQuerySchema }, async ({ query }) => {
  const result = await listPublicProducts(query);
  return paginated(result.data, result.meta);
});
