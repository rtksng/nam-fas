import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { cartQuoteSchema } from "@/modules/catalog/catalog.schemas";
import { quoteCart } from "@/modules/catalog/catalog.service";

/**
 * Today's prices, stock status and totals for a cart (`{ items: [{ variantId, quantity }], paymentMode }`).
 * Writes nothing and is never cached. No sign-in; only from the shop's own pages (Origin check).
 */
export const POST = apiHandler(
  {
    auth: "public",
    body: cartQuoteSchema,
    // Shared by every copy of the shop app: each quote reads live stock.
    rateLimit: { limit: 60, windowSeconds: 60, store: "db", bucket: "cart" },
  },
  async ({ body }) => ok(await quoteCart(body)),
);
