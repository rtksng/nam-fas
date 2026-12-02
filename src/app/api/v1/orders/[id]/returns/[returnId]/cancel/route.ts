import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { cancelReturnSchema, orderReturnParamsSchema } from "@/modules/orders/orders.schemas";
import { cancelReturn } from "@/modules/orders/returns.service";

/** Cancels a return that has not been received yet. */
export const POST = apiHandler(
  { params: orderReturnParamsSchema, body: cancelReturnSchema },
  async ({ params, body, ctx }) => ok(await cancelReturn(params.id, params.returnId, body, ctx)),
);
