import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse, ok } from "@/lib/api/responses";
import { createShipmentSchema, shipmentsForOrderQuerySchema } from "@/modules/shipping/shipping.schemas";
import { createShipment, listShipmentsForOrder } from "@/modules/shipping/shipping.service";

export const GET = apiHandler({ query: shipmentsForOrderQuerySchema }, async ({ query }) =>
  ok(await listShipmentsForOrder(query.orderId)),
);

/** 201 = booked/created; 202 = courier outcome uncertain (reconcile before retrying). */
export const POST = apiHandler(
  { body: createShipmentSchema, idempotency: { scope: "shipping.create" } },
  async ({ body, ctx, idempotency }) => idempotentResponse(await createShipment(body, ctx, { idempotency })),
);
