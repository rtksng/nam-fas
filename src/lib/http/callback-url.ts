/**
 * Post-login redirect targets (client-safe, pure). A callback URL is only ever followed when it is a
 * same-origin path inside the admin area: it must start with "/admin", may not be protocol-relative
 * ("//host"), contain backslashes, control characters or a scheme, and must still resolve to "/admin…"
 * after URL normalisation (so "/admin/../api" is rejected).
 */
import { ROUTES } from "@/config/constants";

const ADMIN_PREFIX = "/admin";
const PROBE_ORIGIN = "http://callback.invalid";
const MAX_LENGTH = 2048;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/** Returns the normalised admin path (path + query + hash) or null when the value is not a safe target. */
export function sanitizeCallbackUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const candidate = value.trim();
  if (!candidate || candidate.length > MAX_LENGTH) return null;
  if (!candidate.startsWith("/") || candidate.startsWith("//") || candidate.includes("\\")) return null;
  if (CONTROL_CHARACTERS.test(candidate)) return null;

  let url: URL;
  try {
    url = new URL(candidate, PROBE_ORIGIN);
  } catch {
    return null;
  }
  if (url.origin !== PROBE_ORIGIN) return null;
  if (url.pathname !== ADMIN_PREFIX && !url.pathname.startsWith(`${ADMIN_PREFIX}/`)) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/** The safe callback target, falling back to the dashboard. */
export function resolveCallbackUrl(value: unknown): string {
  return sanitizeCallbackUrl(value) ?? ROUTES.dashboard;
}

export type LoginReason = "expired";

/**
 * Login page URL that returns to `callbackPath` after signing in (only when it is a safe admin path).
 * `reason: "expired"` makes the login page explain that the session ended.
 */
export function buildLoginUrl(callbackPath?: string | null, options: { reason?: LoginReason } = {}): string {
  const params = new URLSearchParams();
  const safe = sanitizeCallbackUrl(callbackPath);
  if (safe) params.set("callbackUrl", safe);
  if (options.reason) params.set("reason", options.reason);
  const query = params.toString();
  return query ? `${ROUTES.login}?${query}` : ROUTES.login;
}
