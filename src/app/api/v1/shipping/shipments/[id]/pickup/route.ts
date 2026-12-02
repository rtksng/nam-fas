import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { schedulePickupSchema } from "@/modules/shipping/shipping.schemas";
import { schedulePickup } from "@/modules/shipping/shipping.service";

export const POST = apiHandler(
  { params: z.object({ id: idSchema }), body: schedulePickupSchema },
  async ({ params, body, ctx }) => ok(await schedulePickup(params.id, body, ctx)),
);
