import { apiHandler } from "@/lib/api/handler";
import { created, paginated } from "@/lib/api/responses";
import { createCustomerSchema, listCustomersQuerySchema } from "@/modules/customers/customers.schemas";
import { createCustomer, listCustomers } from "@/modules/customers/customers.service";

/** Lists customers with search, sorting, pagination and per-row order stats. */
export const GET = apiHandler({ query: listCustomersQuerySchema }, async ({ query }) => {
  const result = await listCustomers(query);
  return paginated(result.data, result.meta);
});

/** Creates a customer (409 DUPLICATE_CUSTOMER with `details.matches` unless `allowDuplicate`). */
export const POST = apiHandler({ body: createCustomerSchema }, async ({ body, ctx }) =>
  created(await createCustomer(body, ctx)),
);
