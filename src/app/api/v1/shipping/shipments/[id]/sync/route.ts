import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { syncTracking } from "@/modules/shipping/shipping.service";

export const POST = apiHandler(
  { params: z.object({ id: idSchema }), rateLimit: { limit: 30, windowSeconds: 60, bucket: "shipping-sync" } },
  async ({ params, ctx }) => ok(await syncTracking(params.id, ctx)),
);
