import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { refundThroughRazorpay } from "@/modules/razorpay/gateway-refunds.service";
import { RAZORPAY_REFUND_SECRET_FIELDS, razorpayRefundSchema } from "@/modules/razorpay/razorpay.schemas";

const params = z.object({ paymentId: idSchema });

/**
 * Refunds part or all of a Razorpay payment through Razorpay, after the two-step code (or the password
 * while two-step sign-in is off). Idempotency-Key required; the code and password are never stored,
 * not even in the request hash. Limited like the two-step routes.
 */
export const POST = apiHandler(
  {
    params,
    body: razorpayRefundSchema,
    idempotency: { scope: "payments.razorpay_refund", excludeFromHash: RAZORPAY_REFUND_SECRET_FIELDS },
    rateLimit: { limit: 20, windowSeconds: 15 * 60, store: "db", bucket: "razorpay-refund" },
  },
  async ({ params, body, ctx, idempotency }) =>
    idempotentResponse(await refundThroughRazorpay(params.paymentId, body, ctx, { idempotency })),
);
