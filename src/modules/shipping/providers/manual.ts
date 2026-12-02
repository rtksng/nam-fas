import "server-only";

import type { ShippingProviderAdapter } from "./types";

/**
 * Manual shipping provider (always available): the admin books with any courier (DTDC, India Post,
 * a local courier or hand delivery) outside the system and records the courier name, AWB, tracking URL
 * and status updates here. Labels are generated locally by the shipping service.
 */
export class ManualShippingProvider implements ShippingProviderAdapter {
  readonly code = "MANUAL" as const;
  readonly displayName = "Manual / other courier";
  readonly capabilities = {
    serviceability: false,
    apiBooking: false,
    cancellation: false,
    tracking: false,
    providerLabel: false,
    pickup: false,
    webhooks: false,
  };

  isConfigured(): boolean {
    return true;
  }

  trackingUrl(): string | null {
    return null;
  }
}
