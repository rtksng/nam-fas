import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { cancelMyOrderSchema, customerOrderParamsSchema } from "@/modules/checkout/checkout.schemas";
import { cancelMyOrder } from "@/modules/checkout/customer-orders.service";

/**
 * Cancels a website order that is not packed yet (or still unpaid): the stock goes back on sale and an
 * online payment is refunded in full through Razorpay. Asking again answers the same way.
 */
export const POST = apiHandler(
  {
    auth: "customer",
    params: customerOrderParamsSchema,
    body: cancelMyOrderSchema,
    rateLimit: { limit: 10, windowSeconds: 60, store: "db", bucket: "customer-cancel" },
  },
  async ({ customer, params, body }) => ok(await cancelMyOrder(customer!, params.id, body)),
);
