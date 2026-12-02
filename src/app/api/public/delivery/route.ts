import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { deliveryQuerySchema } from "@/modules/catalog/catalog.schemas";
import { checkDelivery } from "@/modules/catalog/catalog.service";

/** Whether the shop delivers to `pincode`, the delivery charge and whether COD is possible. No sign-in. */
export const GET = apiHandler(
  {
    auth: "public",
    query: deliveryQuerySchema,
    // Shared by every copy of the shop app (checkout will ask the courier from here).
    rateLimit: { limit: 30, windowSeconds: 60, store: "db", bucket: "delivery" },
  },
  async ({ query }) => ok(await checkDelivery(query.pincode)),
);
