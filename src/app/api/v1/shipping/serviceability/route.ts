import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { serviceabilityQuerySchema } from "@/modules/shipping/shipping.schemas";
import { checkServiceability } from "@/modules/shipping/shipping.service";

export const GET = apiHandler(
  { query: serviceabilityQuerySchema, rateLimit: { limit: 60, windowSeconds: 60, bucket: "serviceability" } },
  async ({ query }) => ok(await checkServiceability(query)),
);
