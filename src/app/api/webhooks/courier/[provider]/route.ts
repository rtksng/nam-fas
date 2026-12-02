import { z } from "zod";

import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { receiveCourierWebhook } from "@/modules/shipping/courier-webhooks.service";
import { assertProviderWebhookAuthorized } from "@/modules/shipping/shipping.service";

const params = z.object({
  provider: z
    .string()
    .transform((value) => value.toUpperCase())
    .pipe(z.enum(["DELHIVERY"])),
});

/**
 * The courier's webhook, on the shop app (the admin app sits behind Cloudflare Access). No session or
 * Origin check: the provider's shared secret is checked (constant time) before anything else, so
 * unauthenticated traffic never reaches the rate limiter or has its body read. The tracking updates are
 * stored once and answered at once; the admin app's worker applies them.
 */
export const POST = apiHandler(
  {
    auth: "public",
    skipOriginCheck: true,
    params,
    preflight: (request, { provider }) => assertProviderWebhookAuthorized(provider, request.headers),
    rawBody: { maxBytes: 256 * 1024 },
    rateLimit: { limit: 1200, windowSeconds: 60, store: "db", bucket: "webhook" },
  },
  async ({ params, request, rawBody }) =>
    ok(await receiveCourierWebhook(params.provider, request.headers, rawBody ?? "")),
);
