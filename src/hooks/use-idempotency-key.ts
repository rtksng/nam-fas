import * as React from "react";

/**
 * A random Idempotency-Key (8–100 chars of [A-Za-z0-9_-]). Uses crypto.randomUUID when available and
 * falls back to crypto.getRandomValues (randomUUID is missing on plain-http origins other than localhost).
 */
export function createIdempotencyKey(): string {
  const cryptoApi = globalThis.crypto;
  if (cryptoApi && typeof cryptoApi.randomUUID === "function") return cryptoApi.randomUUID();
  if (cryptoApi && typeof cryptoApi.getRandomValues === "function") {
    const bytes = cryptoApi.getRandomValues(new Uint8Array(16));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  // Last resort for exotic environments; still unique enough for a 24 h idempotency window.
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}-${Math.random().toString(36).slice(2, 12)}`;
}

export interface IdempotencyKeyState {
  /** Stable for this form instance until `reset()` is called. */
  key: string;
  /** Generates a new key — call it after a successful submission. */
  reset: () => void;
}

/**
 * One idempotency key per form submission attempt: retries of the same submission (e.g. after a
 * network error) reuse the key so the server never applies the operation twice; call `reset()` after
 * success so the next, different submission gets a new key.
 */
export function useIdempotencyKey(): IdempotencyKeyState {
  const [key, setKey] = React.useState(createIdempotencyKey);
  const reset = React.useCallback(() => setKey(createIdempotencyKey()), []);
  return { key, reset };
}
