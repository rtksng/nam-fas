import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { orderIdParamsSchema } from "@/modules/orders/orders.schemas";
import { listOrderReturnRequests } from "@/modules/return-requests/return-requests.service";

/** The order's website return requests (with their photos' ids), newest first. */
export const GET = apiHandler({ params: orderIdParamsSchema }, async ({ params }) =>
  ok(await listOrderReturnRequests(params.id)),
);
