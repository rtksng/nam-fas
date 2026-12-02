import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { orderIdParamsSchema } from "@/modules/orders/orders.schemas";
import { markPhoneChecked } from "@/modules/orders/orders.service";

/**
 * The owner called the customer of a website cash on delivery order (the website does not verify phone
 * numbers yet): it may now be packed and handed to a courier. Safe to repeat.
 */
export const POST = apiHandler({ params: orderIdParamsSchema }, async ({ params, ctx }) =>
  ok(await markPhoneChecked(params.id, ctx)),
);
