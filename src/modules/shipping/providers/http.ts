import "server-only";

import { logger } from "@/lib/logger";

import { type ProviderCode, ShippingProviderError } from "./types";

export interface ProviderHttpResponse<T> {
  status: number;
  data: T | string;
}

/**
 * fetch wrapper for courier APIs: timeout, JSON-or-text bodies, and failure classification.
 * Network errors, timeouts and 5xx responses are "uncertain"; 4xx responses are "rejected".
 * Never logs request bodies (they contain customer addresses) or credentials.
 */
export async function providerFetch<T>(
  provider: ProviderCode,
  url: string,
  init: RequestInit & { timeoutMs: number; operation: string },
): Promise<ProviderHttpResponse<T>> {
  const { timeoutMs, operation, ...requestInit } = init;
  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(url, { ...requestInit, signal: AbortSignal.timeout(timeoutMs), cache: "no-store" });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    logger.warn("courier request failed", { provider, operation, timedOut, durationMs: Date.now() - started });
    throw new ShippingProviderError(
      "uncertain",
      timedOut ? `${provider} did not respond in time.` : `Could not reach ${provider}.`,
      provider,
    );
  }
  const text = await response.text().catch(() => "");
  let data: T | string = text;
  try {
    data = text ? (JSON.parse(text) as T) : ("" as unknown as T);
  } catch {
    // Some courier endpoints answer with plain-text errors.
  }
  logger.info("courier request", { provider, operation, status: response.status, durationMs: Date.now() - started });
  if (response.status >= 500 || response.status === 429 || response.status === 403) {
    throw new ShippingProviderError(
      "uncertain",
      `${provider} is temporarily unavailable (HTTP ${response.status}).`,
      provider,
      response.status,
    );
  }
  if (response.status === 401) {
    throw new ShippingProviderError("rejected", `${provider} rejected the API credentials.`, provider, 401);
  }
  if (response.status >= 400) {
    throw new ShippingProviderError(
      "rejected",
      `${provider} rejected the request (HTTP ${response.status}).`,
      provider,
      response.status,
    );
  }
  return { status: response.status, data };
}
