import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { idSchema } from "@/lib/validation/common";
import { updateCodSettlementSchema } from "@/modules/payments/payments.schemas";
import { updateCodSettlement } from "@/modules/payments/payments.service";

const params = z.object({ id: idSchema });

/** Records the courier's COD remittance (cumulative settled amount and deductions; status derived). */
export const PATCH = apiHandler({ params, body: updateCodSettlementSchema }, async ({ params, body, ctx }) =>
  ok(await updateCodSettlement(params.id, body, ctx)),
);
