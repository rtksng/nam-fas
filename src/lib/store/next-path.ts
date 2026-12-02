/**
 * Where to send a customer after signing in (`/sign-in?next=…`; pure, client-safe). Only a path on the
 * shop itself is accepted: never another site (`//evil.example`, `/\evil.example`, `https://…`, nor
 * anything that turns into one once dot segments are resolved, such as `/.//evil.example`), never an
 * admin page, never the sign-in page again. Anything else falls back.
 */
const MAX_LENGTH = 512;
const BASE = "https://shop.invalid";
const ADMIN_PREFIXES = ["/admin", "/login", "/api"];

/**
 * True for a path that a browser would read as another site, or that holds characters the shop's own
 * addresses never use (backslashes, spaces, control characters, encoded slashes or backslashes).
 */
function unsafe(path: string): boolean {
  return (
    !path.startsWith("/") || path.startsWith("//") || /[\\\s\u0000-\u001f\u007f]/.test(path) || /%(2f|5c)/i.test(path)
  );
}

export function safeNextPath(value: string | null | undefined, fallback = "/account"): string {
  if (!value || value.length > MAX_LENGTH || unsafe(value)) return fallback;
  let parsed: URL;
  try {
    parsed = new URL(value, BASE);
  } catch {
    return fallback;
  }
  if (parsed.origin !== BASE) return fallback;
  const result = `${parsed.pathname}${parsed.search}${parsed.hash}`;
  // Checked again on what is returned: resolving "." and ".." can turn "/.//x" into "//x".
  if (unsafe(result) || new URL(result, BASE).origin !== BASE) return fallback;
  const path = parsed.pathname.toLowerCase();
  if (ADMIN_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`))) return fallback;
  if (path === "/sign-in" || path.startsWith("/sign-in/")) return fallback;
  return result;
}
