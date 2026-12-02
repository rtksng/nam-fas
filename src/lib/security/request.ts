import "server-only";

import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

import { getEnv } from "@/config/env";
import { ForbiddenError } from "@/lib/errors";

/**
 * Client IP for rate limiting and audit context (never for authorization).
 *
 * X-Forwarded-For is a list that every proxy appends to, and its left part is whatever the client sent,
 * so the client is the entry TRUSTED_PROXY_HOPS places from the right (1 = one reverse proxy such as
 * nginx; without a proxy, Next.js itself adds the socket address when the header is missing).
 * CF-Connecting-IP is used only when the app sits behind Cloudflare (TRUST_CF_CONNECTING_IP=true).
 */
export function getClientIp(headers: Headers): string {
  const env = getEnv();
  if (env.TRUST_CF_CONNECTING_IP) {
    const cloudflare = headers.get("cf-connecting-ip")?.trim();
    if (cloudflare) return cloudflare.slice(0, 64);
  }
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const entries = forwarded
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const client = entries[Math.max(0, entries.length - env.TRUSTED_PROXY_HOPS)];
    if (client) return client.slice(0, 64);
  }
  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 64);
  return "unknown";
}

/**
 * The part of an IP address that identifies one client for rate limiting: IPv4 addresses as they are,
 * IPv6 addresses by their /64 network (one home or phone connection gets a whole /64, so counting single
 * addresses would let it rotate through billions of them). Anything else is returned unchanged.
 */
export function ipRateLimitKey(ip: string): string {
  const address = ip
    .trim()
    .replace(/^\[|\]$/g, "")
    .replace(/%.*$/, "");
  if (isIPv4(address)) return address;
  if (!isIPv6(address)) return ip;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(address);
  if (mapped && isIPv4(mapped[1]!)) return mapped[1]!;
  const [head = "", tail] = address.toLowerCase().split("::");
  const headGroups = head ? head.split(":") : [];
  const tailGroups = tail === undefined ? [] : tail ? tail.split(":") : [];
  // An embedded IPv4 tail (a.b.c.d) only ever sits in the last 32 bits: outside the /64 prefix.
  const missing = 8 - headGroups.length - tailGroups.length - (tailGroups.at(-1)?.includes(".") ? 1 : 0);
  const groups = [...headGroups, ...Array<string>(Math.max(0, missing)).fill("0"), ...tailGroups];
  return `${groups
    .slice(0, 4)
    .map((group) => group.replace(/^0+(?=.)/, ""))
    .join(":")}::/64`;
}

export function getUserAgent(headers: Headers): string | undefined {
  const value = headers.get("user-agent");
  return value ? value.slice(0, 512) : undefined;
}

export function newRequestId(headers?: Headers): string {
  const incoming = headers?.get("x-request-id");
  if (incoming && /^[A-Za-z0-9_-]{8,100}$/.test(incoming)) return incoming;
  return randomUUID();
}

/**
 * Allowed origins for state-changing requests: this app's own public address (APP_URL for the admin,
 * STORE_URL for the shop, both when one app serves both), and in development the request's own host.
 */
function allowedOrigins(request: Request): Set<string> {
  const origins = new Set<string>();
  const env = getEnv();
  const own =
    env.APP_SURFACE === "store"
      ? [env.STORE_URL]
      : env.APP_SURFACE === "admin"
        ? [env.APP_URL]
        : [env.APP_URL, env.STORE_URL];
  for (const url of own) if (url) origins.add(new URL(url).origin);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (host && env.NODE_ENV !== "production") {
    const proto = request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "");
    origins.add(`${proto}://${host}`);
  }
  if (!own.some(Boolean)) origins.add(new URL(request.url).origin);
  return origins;
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF defence for cookie-authenticated APIs: state-changing requests must come from our own origin.
 * Browsers always send Origin on cross-origin POST/PUT/PATCH/DELETE; Sec-Fetch-Site is a fallback.
 */
export function assertSameOrigin(request: Request): void {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return;
  const origin = request.headers.get("origin");
  if (origin) {
    if (!allowedOrigins(request).has(origin)) {
      throw new ForbiddenError("Cross-origin requests are not allowed.");
    }
    return;
  }
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new ForbiddenError("Cross-site requests are not allowed.");
  }
  if (!fetchSite && getEnv().NODE_ENV === "production") {
    throw new ForbiddenError("Missing Origin header.");
  }
}

/** Constant-time string comparison (for webhook secrets). */
export function safeEqual(a: string, b: string): boolean {
  const left = createHash("sha256").update(a).digest();
  const right = createHash("sha256").update(b).digest();
  return timingSafeEqual(left, right) && a.length === b.length;
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
