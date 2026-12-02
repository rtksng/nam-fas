import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { orderIdParamsSchema, updateOrderSchema } from "@/modules/orders/orders.schemas";
import { getOrder, updateOrder } from "@/modules/orders/orders.service";

/** Order detail with items, history, returns and payment/shipment/invoice summaries. */
export const GET = apiHandler({ params: orderIdParamsSchema }, async ({ params }) => ok(await getOrder(params.id)));

/** Edits the fields the order status permits. */
export const PATCH = apiHandler(
  { params: orderIdParamsSchema, body: updateOrderSchema },
  async ({ params, body, ctx }) => ok(await updateOrder(params.id, body, ctx)),
);
