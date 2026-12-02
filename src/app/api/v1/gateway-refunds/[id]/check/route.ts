import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { refreshGatewayRefund } from "@/modules/razorpay/gateway-refunds.service";

const params = z.object({ id: idSchema });

/** Reads a refund through Razorpay now (or sends an unanswered request again, with the same key). */
export const POST = apiHandler(
  { params, rateLimit: { limit: 30, windowSeconds: 60, bucket: "razorpay" } },
  async ({ params, ctx }) => ok(await refreshGatewayRefund(params.id, ctx)),
);
