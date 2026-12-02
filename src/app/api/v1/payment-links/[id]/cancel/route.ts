import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { cancelOrderPaymentLink } from "@/modules/razorpay/payment-links.service";

const params = z.object({ id: idSchema });

/** Cancels an open payment link at Razorpay (refused when the customer has just paid it). */
export const POST = apiHandler(
  { params, rateLimit: { limit: 30, windowSeconds: 60, bucket: "razorpay" } },
  async ({ params, ctx }) => ok(await cancelOrderPaymentLink(params.id, ctx)),
);
