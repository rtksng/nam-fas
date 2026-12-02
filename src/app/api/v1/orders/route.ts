import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse, paginated } from "@/lib/api/responses";
import { createOrderSchema, listOrdersQuerySchema } from "@/modules/orders/orders.schemas";
import { createOrder, listOrders } from "@/modules/orders/orders.service";

/** Orders list with search, filters, sorting and pagination. */
export const GET = apiHandler({ query: listOrdersQuerySchema }, async ({ query }) => {
  const result = await listOrders(query);
  return paginated(result.data, result.meta);
});

/** Creates a manual order (optionally confirmed atomically). Requires an Idempotency-Key. */
export const POST = apiHandler(
  { body: createOrderSchema, idempotency: { scope: "orders.create" } },
  async ({ body, ctx, idempotency }) => idempotentResponse(await createOrder(body, ctx, { idempotency })),
);
