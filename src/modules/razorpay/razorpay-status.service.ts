import "server-only";

import { getEnv } from "@/config/env";
import { getRazorpayConfig } from "@/lib/payments/razorpay";

import { RAZORPAY_WEBHOOK_EVENTS } from "./razorpay.rules";
import type { RazorpayStatusDto } from "./razorpay.types";

/** The webhook's path (Razorpay needs the full public address). */
export const RAZORPAY_WEBHOOK_PATH = "/api/webhooks/razorpay";

/** Whether online payments are set up (Settings → Online payments). Never returns a key or secret. */
export function getRazorpayStatus(): RazorpayStatusDto {
  const config = getRazorpayConfig();
  const env = getEnv();
  // Webhooks go to the shop app, which anyone can reach (the admin app sits behind Cloudflare Access);
  // with one app for both, to its address.
  const publicUrl = env.STORE_URL ?? env.APP_URL;
  return {
    configured: config !== null,
    mode: config?.mode ?? null,
    webhookConfigured: Boolean(config?.webhookSecret),
    webhookUrl: publicUrl ? new URL(RAZORPAY_WEBHOOK_PATH, publicUrl).toString() : null,
    webhookEvents: [...RAZORPAY_WEBHOOK_EVENTS],
  };
}
