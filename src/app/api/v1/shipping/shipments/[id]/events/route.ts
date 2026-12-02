import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { manualShipmentEventSchema } from "@/modules/shipping/shipping.schemas";
import { recordManualEvent } from "@/modules/shipping/shipping.service";

/** Manual tracking update; drives order SHIPPED/DELIVERED, COD collection and RTO returns. */
export const POST = apiHandler(
  { params: z.object({ id: idSchema }), body: manualShipmentEventSchema, idempotency: { scope: "shipping.event" } },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await recordManualEvent(params.id, body, ctx, { idempotency })),
);
