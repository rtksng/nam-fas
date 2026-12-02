import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse, ok } from "@/lib/api/responses";
import { orderPaymentsQuerySchema, recordPaymentSchema } from "@/modules/payments/payments.schemas";
import { getOrderPayments, recordPayment } from "@/modules/payments/payments.service";

/** Payment summary, payment records (with refunds) and COD settlements of one order. */
export const GET = apiHandler({ query: orderPaymentsQuerySchema }, async ({ query }) =>
  ok(await getOrderPayments(query.orderId)),
);

/** Records a manual payment or a failed attempt (Idempotency-Key required). */
export const POST = apiHandler(
  { body: recordPaymentSchema, idempotency: { scope: "payments.record" } },
  async ({ body, ctx, idempotency }) => idempotentResponse(await recordPayment(body, ctx, { idempotency })),
);
