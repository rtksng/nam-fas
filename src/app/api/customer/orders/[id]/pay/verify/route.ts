import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { customerOrderParamsSchema, verifyPaymentSchema } from "@/modules/checkout/checkout.schemas";
import { verifyMyPayment } from "@/modules/checkout/customer-orders.service";

/**
 * Razorpay Checkout's success data. The signature is checked here; the payment itself is read from
 * Razorpay before the order is confirmed (also by the webhook, whichever comes first).
 */
export const POST = apiHandler(
  {
    auth: "customer",
    params: customerOrderParamsSchema,
    body: verifyPaymentSchema,
    rateLimit: { limit: 20, windowSeconds: 60, store: "db", bucket: "customer-pay" },
  },
  async ({ customer, params, body }) => ok(await verifyMyPayment(customer!, params.id, body)),
);
