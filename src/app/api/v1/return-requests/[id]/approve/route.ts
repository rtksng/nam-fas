import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { returnRequestParamsSchema } from "@/modules/return-requests/return-requests.schemas";
import { approveReturnRequest } from "@/modules/return-requests/return-requests.service";

/** Accepts a website return request: the customer return is recorded (and the customer emailed). */
export const POST = apiHandler({ params: returnRequestParamsSchema }, async ({ params, ctx }) =>
  ok(await approveReturnRequest(params.id, ctx)),
);
