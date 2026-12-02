import { apiHandler } from "@/lib/api/handler";
import { paginated } from "@/lib/api/responses";
import { customerIdParamsSchema, customerOrdersQuerySchema } from "@/modules/customers/customers.schemas";
import { listCustomerOrders } from "@/modules/customers/customers.service";

/** The customer's order history, newest first. */
export const GET = apiHandler(
  { params: customerIdParamsSchema, query: customerOrdersQuerySchema },
  async ({ params, query }) => {
    const result = await listCustomerOrders(params.id, query);
    return paginated(result.data, result.meta);
  },
);
