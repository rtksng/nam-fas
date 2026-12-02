import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { voidPaymentSchema } from "@/modules/payments/payments.schemas";
import { voidPayment } from "@/modules/payments/payments.service";

const params = z.object({ paymentId: idSchema });

/** Voids a mistaken successful payment (no refunds, not a COD collection). */
export const POST = apiHandler({ params, body: voidPaymentSchema }, async ({ params, body, ctx }) =>
  ok(await voidPayment(params.paymentId, body, ctx)),
);
