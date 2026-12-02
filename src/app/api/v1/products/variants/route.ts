import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { searchSellableVariantsQuerySchema } from "@/modules/products/products.schemas";
import { searchSellableVariants } from "@/modules/products/products.service";

/** Sellable variants for the order form (resolved prices, available stock, thumbnail). */
export const GET = apiHandler({ query: searchSellableVariantsQuerySchema }, async ({ query }) =>
  ok(await searchSellableVariants(query)),
);
