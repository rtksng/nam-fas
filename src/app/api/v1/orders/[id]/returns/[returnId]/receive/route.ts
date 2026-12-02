import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { orderReturnParamsSchema, receiveReturnSchema } from "@/modules/orders/orders.schemas";
import { receiveReturn } from "@/modules/orders/returns.service";

/** Records the inspection of a returned parcel and restores stock. Requires an Idempotency-Key. */
export const POST = apiHandler(
  { params: orderReturnParamsSchema, body: receiveReturnSchema, idempotency: { scope: "orders.return.receive" } },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await receiveReturn(params.id, params.returnId, body, ctx, { idempotency })),
);
