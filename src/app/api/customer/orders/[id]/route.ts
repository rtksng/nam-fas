import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { customerOrderParamsSchema } from "@/modules/checkout/checkout.schemas";
import { getMyOrder } from "@/modules/checkout/customer-orders.service";

/** One of the signed-in customer's own orders (another customer's order is a 404). */
export const GET = apiHandler({ auth: "customer", params: customerOrderParamsSchema }, async ({ customer, params }) =>
  ok(await getMyOrder(customer!, params.id)),
);
