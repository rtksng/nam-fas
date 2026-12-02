import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { quoteOrderSchema } from "@/modules/orders/orders.schemas";
import { quoteOrder } from "@/modules/orders/orders.service";

/** Server-calculated totals preview for the order form (no writes). */
export const POST = apiHandler({ body: quoteOrderSchema }, async ({ body }) => ok(await quoteOrder(body)));
