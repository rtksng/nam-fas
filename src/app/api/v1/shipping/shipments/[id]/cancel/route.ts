import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { cancelShipmentSchema } from "@/modules/shipping/shipping.schemas";
import { cancelShipment } from "@/modules/shipping/shipping.service";

export const POST = apiHandler(
  { params: z.object({ id: idSchema }), body: cancelShipmentSchema },
  async ({ params, body, ctx }) => ok(await cancelShipment(params.id, body, ctx)),
);
