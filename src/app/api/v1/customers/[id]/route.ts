import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { customerIdParamsSchema, updateCustomerSchema } from "@/modules/customers/customers.schemas";
import { getCustomer, updateCustomer } from "@/modules/customers/customers.service";

/** Customer with addresses, order stats and the most recent orders. */
export const GET = apiHandler({ params: customerIdParamsSchema }, async ({ params }) =>
  ok(await getCustomer(params.id)),
);

/** Updates name, phone, email and notes (duplicate phone/email → 409 unless `allowDuplicate`). */
export const PATCH = apiHandler(
  { params: customerIdParamsSchema, body: updateCustomerSchema },
  async ({ params, body, ctx }) => ok(await updateCustomer(params.id, body, ctx)),
);
