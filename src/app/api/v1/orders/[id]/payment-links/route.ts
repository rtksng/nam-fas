import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { orderIdParamsSchema } from "@/modules/orders/orders.schemas";
import { createOrderPaymentLink } from "@/modules/razorpay/payment-links.service";

/**
 * Makes a Razorpay payment link for the order's balance due, valid for 7 days (prepaid orders only, one
 * open link at a time). Requires an Idempotency-Key: a repeated request returns the same link.
 */
export const POST = apiHandler(
  {
    params: orderIdParamsSchema,
    idempotency: { scope: "payment-links.create" },
    rateLimit: { limit: 30, windowSeconds: 60, bucket: "razorpay" },
  },
  async ({ params, ctx, idempotency }) =>
    idempotentResponse(await createOrderPaymentLink(params.id, ctx, { idempotency })),
);
