import "server-only";

import { NotFoundError } from "@/lib/errors";

import { DelhiveryProvider } from "./delhivery";
import { ManualShippingProvider } from "./manual";
import type { ProviderCode, ShippingProviderAdapter } from "./types";

export * from "./types";

const providers: Record<ProviderCode, ShippingProviderAdapter> = {
  MANUAL: new ManualShippingProvider(),
  DELHIVERY: new DelhiveryProvider(),
};

let overrides: Partial<Record<ProviderCode, ShippingProviderAdapter>> = {};

/** Returns the adapter for a provider code. */
export function getShippingProvider(code: ProviderCode): ShippingProviderAdapter {
  const provider = overrides[code] ?? providers[code];
  if (!provider) throw new NotFoundError("Shipping provider");
  return provider;
}

export function listShippingProviders(): ShippingProviderAdapter[] {
  return (Object.keys(providers) as ProviderCode[]).map(getShippingProvider);
}

/** For tests: replace an adapter (e.g. with a fake courier). Pass {} to restore defaults. */
export function setShippingProvidersForTesting(next: Partial<Record<ProviderCode, ShippingProviderAdapter>>): void {
  overrides = next;
}
