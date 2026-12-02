import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import {
  declineReturnRequestSchema,
  returnRequestParamsSchema,
} from "@/modules/return-requests/return-requests.schemas";
import { declineReturnRequest } from "@/modules/return-requests/return-requests.service";

/** Declines a website return request; the customer gets the reason by email. */
export const POST = apiHandler(
  { params: returnRequestParamsSchema, body: declineReturnRequestSchema },
  async ({ params, body, ctx }) => ok(await declineReturnRequest(params.id, body, ctx)),
);
