import { apiHandler } from "@/lib/api/handler";
import { paginated } from "@/lib/api/responses";
import { listCodSettlementsQuerySchema } from "@/modules/payments/payments.schemas";
import { listCodSettlements } from "@/modules/payments/payments.service";

/** COD settlements (filter by status; UNSETTLED = pending + partially settled) with totals in `meta.totals`. */
export const GET = apiHandler({ query: listCodSettlementsQuerySchema }, async ({ query }) => {
  const result = await listCodSettlements(query);
  return paginated(result.data, result.meta);
});
