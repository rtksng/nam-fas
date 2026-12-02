import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { updateShipmentSchema } from "@/modules/shipping/shipping.schemas";
import { getShipment, updateShipment } from "@/modules/shipping/shipping.service";

const params = z.object({ id: idSchema });

export const GET = apiHandler({ params }, async ({ params }) => ok(await getShipment(params.id)));

export const PATCH = apiHandler({ params, body: updateShipmentSchema }, async ({ params, body, ctx }) =>
  ok(await updateShipment(params.id, body, ctx)),
);
