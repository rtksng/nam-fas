import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { publicFiltersQuerySchema } from "@/modules/catalog/catalog.schemas";
import { getPublicFilters } from "@/modules/catalog/catalog.service";

/** The values the product filters can take, with counts, and the price range (optionally for one `category`). */
export const GET = apiHandler({ auth: "public", query: publicFiltersQuerySchema }, async ({ query }) =>
  ok(await getPublicFilters(query)),
);
