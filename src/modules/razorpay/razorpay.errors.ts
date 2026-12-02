import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { BusinessRuleError, ProviderError } from "@/lib/errors";
import { getRazorpayConfig, RazorpayError, type RazorpayConfig } from "@/lib/payments/razorpay";

/** The Razorpay settings, or a clear error while the keys are not set. */
export function requireRazorpay(): RazorpayConfig {
  const config = getRazorpayConfig();
  if (!config) {
    throw new BusinessRuleError(
      "Online payments are not set up yet: the Razorpay keys are missing on the server (see Settings → Online payments).",
    );
  }
  return config;
}

/**
 * A Razorpay failure as an API error: "Razorpay did not answer" (503, try again) or "Razorpay refused to
 * …: <its reason>" (502). Other errors pass through unchanged.
 */
export function razorpayFailure(error: unknown, action: string): unknown {
  if (!(error instanceof RazorpayError)) return error;
  if (error.kind === "uncertain") {
    return new ProviderError(`${error.message} Please try again in a moment.`, { unavailable: true, cause: error });
  }
  return new ProviderError(`Razorpay refused to ${action}: ${error.message}`, { cause: error });
}

/**
 * The actor of webhook and background work (audit entries without an admin). Kept here rather than
 * imported from lib/api/handler, which would load the sign-in code into every service that uses it.
 */
export const RAZORPAY_SYSTEM_CONTEXT: ServiceContext = { adminId: null, requestId: "razorpay" };
