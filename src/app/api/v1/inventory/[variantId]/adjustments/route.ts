import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { inventoryVariantParamsSchema, stockAdjustmentSchema } from "@/modules/inventory/inventory.schemas";
import { adjustStock, INVENTORY_ADJUST_IDEMPOTENCY_SCOPE } from "@/modules/inventory/inventory.service";

/** Admin stock adjustment (Idempotency-Key required): replenish, adjust, damage, write off damaged, reconcile. */
export const POST = apiHandler(
  {
    params: inventoryVariantParamsSchema,
    body: stockAdjustmentSchema,
    idempotency: { scope: INVENTORY_ADJUST_IDEMPOTENCY_SCOPE },
  },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await adjustStock(params.variantId, body, ctx, { idempotency })),
);
