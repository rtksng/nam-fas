import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { reconcileBooking } from "@/modules/shipping/shipping.service";

export const POST = apiHandler({ params: z.object({ id: idSchema }) }, async ({ params, ctx }) =>
  ok(await reconcileBooking(params.id, ctx)),
);
