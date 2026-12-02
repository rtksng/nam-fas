import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { orderIdParamsSchema, orderStatusChangeSchema } from "@/modules/orders/orders.schemas";
import { transitionOrder } from "@/modules/orders/orders.service";

/** Confirm / pack / ship / deliver / cancel an order. Requires an Idempotency-Key. */
export const POST = apiHandler(
  { params: orderIdParamsSchema, body: orderStatusChangeSchema, idempotency: { scope: "orders.status" } },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await transitionOrder(params.id, body, ctx, { idempotency })),
);
