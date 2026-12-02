import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { customerOrderParamsSchema } from "@/modules/checkout/checkout.schemas";
import { startMyPayment } from "@/modules/checkout/customer-orders.service";

/** What Razorpay Checkout needs to pay an order waiting for its payment (start or try again). */
export const POST = apiHandler(
  {
    auth: "customer",
    params: customerOrderParamsSchema,
    rateLimit: { limit: 20, windowSeconds: 60, store: "db", bucket: "customer-pay" },
  },
  async ({ customer, params }) => ok(await startMyPayment(customer!, params.id)),
);
