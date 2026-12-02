import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { createReturnSchema, orderIdParamsSchema } from "@/modules/orders/orders.schemas";
import { createReturn } from "@/modules/orders/returns.service";

/** Records a customer return or RTO (optionally inspected immediately). Requires an Idempotency-Key. */
export const POST = apiHandler(
  { params: orderIdParamsSchema, body: createReturnSchema, idempotency: { scope: "orders.return.create" } },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await createReturn(params.id, body, ctx, { idempotency })),
);
