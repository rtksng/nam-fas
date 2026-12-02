import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { refreshPaymentLink } from "@/modules/razorpay/payment-links.service";

const params = z.object({ id: idSchema });

/** Reads the link from Razorpay now and records any payment made on it (the same as a webhook). */
export const POST = apiHandler(
  { params, rateLimit: { limit: 30, windowSeconds: 60, bucket: "razorpay" } },
  async ({ params, ctx }) => ok(await refreshPaymentLink(params.id, ctx)),
);
