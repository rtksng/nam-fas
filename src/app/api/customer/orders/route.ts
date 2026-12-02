import { apiHandler } from "@/lib/api/handler";
import { idempotentResponse, paginated } from "@/lib/api/responses";
import { getClientIp } from "@/lib/security/request";
import { TURNSTILE_HEADER } from "@/lib/security/turnstile";
import { myOrdersQuerySchema, placeOrderSchema } from "@/modules/checkout/checkout.schemas";
import { listMyOrders, placeMyOrder } from "@/modules/checkout/customer-orders.service";

/**
 * Places an order: cash on delivery (confirmed at once; with the Turnstile token in x-captcha-response
 * when the bot check is on) or online payment (the answer carries what Razorpay Checkout needs). Requires
 * an Idempotency-Key: the same key again answers with the same order.
 */
export const POST = apiHandler(
  {
    auth: "customer",
    body: placeOrderSchema,
    idempotency: { scope: "customer.orders" },
    rateLimit: { limit: 10, windowSeconds: 60, store: "db", bucket: "customer-order" },
  },
  async ({ request, customer, body, idempotency }) => {
    const placed = await placeMyOrder(customer!, body, idempotency!, {
      token: request.headers.get(TURNSTILE_HEADER),
      ip: getClientIp(request.headers),
    });
    return idempotentResponse({ data: placed.data, replayed: placed.replayed, status: 201 });
  },
);

/** The signed-in customer's orders, newest first, 10 a page (orders never paid in time are left out). */
export const GET = apiHandler({ auth: "customer", query: myOrdersQuerySchema }, async ({ customer, query }) => {
  const page = await listMyOrders(customer!, query.page);
  return paginated(page.data, page.meta);
});
