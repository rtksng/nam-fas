import { apiHandler } from "@/lib/api/handler";
import { paginated } from "@/lib/api/responses";
import { inventoryListQuerySchema } from "@/modules/inventory/inventory.schemas";
import { listInventory } from "@/modules/inventory/inventory.service";

/** Variant-level stock rows (search, category, stock filter, sort, pagination). */
export const GET = apiHandler({ query: inventoryListQuerySchema }, async ({ query }) => {
  const { data, meta } = await listInventory(query);
  return paginated(data, meta);
});
