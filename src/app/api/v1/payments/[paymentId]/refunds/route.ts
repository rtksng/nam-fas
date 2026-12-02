import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { recordRefundSchema } from "@/modules/payments/payments.schemas";
import { recordRefund } from "@/modules/payments/payments.service";

const params = z.object({ paymentId: idSchema });

/** Records a refund against a successful payment (Idempotency-Key required). */
export const POST = apiHandler(
  { params, body: recordRefundSchema, idempotency: { scope: "payments.refund" } },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await recordRefund(params.paymentId, body, ctx, { idempotency })),
);
