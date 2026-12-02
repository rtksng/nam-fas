import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { inventoryVariantParamsSchema, lowStockThresholdSchema } from "@/modules/inventory/inventory.schemas";
import { getInventoryItem, setLowStockThreshold } from "@/modules/inventory/inventory.service";

/** One variant's stock row with its last 20 movements. */
export const GET = apiHandler({ params: inventoryVariantParamsSchema }, async ({ params }) =>
  ok(await getInventoryItem(params.variantId)),
);

/** Sets the variant's low-stock threshold (`null` = business default). */
export const PATCH = apiHandler(
  { params: inventoryVariantParamsSchema, body: lowStockThresholdSchema },
  async ({ params, body, ctx }) => ok(await setLowStockThreshold(params.variantId, body.lowStockThreshold, ctx)),
);
