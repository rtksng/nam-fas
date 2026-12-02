import { apiHandler } from "@/lib/api/handler";
import { ok } from "@/lib/api/responses";
import { assertRazorpayWebhookReady, receiveRazorpayWebhook } from "@/modules/razorpay/razorpay-webhooks.service";

/**
 * Razorpay's webhook (Dashboard → Webhooks). No session or Origin check: Razorpay signs each body with
 * the webhook secret, and the signature is checked on the exact bytes before anything is parsed or
 * stored. Missing set-up or a missing signature is refused before the body is read. The event is stored
 * and answered at once (Razorpay waits only 5 seconds); the background worker handles it.
 */
export const POST = apiHandler(
  {
    auth: "public",
    skipOriginCheck: true,
    preflight: (request) => assertRazorpayWebhookReady(request.headers),
    rateLimit: { limit: 600, windowSeconds: 60, bucket: "razorpay-webhook" },
    rawBody: { maxBytes: 256 * 1024 },
  },
  async ({ request, rawBytes }) => ok(await receiveRazorpayWebhook(request.headers, rawBytes ?? new Uint8Array(0))),
);
