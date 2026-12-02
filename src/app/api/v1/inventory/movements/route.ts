import { apiHandler } from "@/lib/api/handler";
import { paginated } from "@/lib/api/responses";
import { inventoryMovementsQuerySchema } from "@/modules/inventory/inventory.schemas";
import { listMovements } from "@/modules/inventory/inventory.service";

/** Stock movement ledger, newest first (variant, product, order, type and date-range filters). */
export const GET = apiHandler({ query: inventoryMovementsQuerySchema }, async ({ query }) => {
  const { data, meta } = await listMovements(query);
  return paginated(data, meta);
});
