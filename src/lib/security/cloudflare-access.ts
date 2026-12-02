import "server-only";

import { createPublicKey, type KeyObject, verify as verifySignature } from "node:crypto";

import { logger } from "@/lib/logger";
import { pathOwner } from "@/lib/surface";

/**
 * Cloudflare Access in front of the admin app (docs/launch.md): Cloudflare lets a request through only
 * after the owner signs in, and signs it (the `Cf-Access-Jwt-Assertion` header, a JWT for the Access
 * application). When CF_ACCESS_TEAM_DOMAIN and CF_ACCESS_AUD are set, the admin's pages, its API and
 * its sign-in check that signature too, so the admin stays shut even if the Access policy is removed by
 * mistake or the app is reached some other way. The team's public keys are fetched from Cloudflare and
 * kept for an hour (again sooner for a key not seen yet). Only the admin's paths: the shop, the health
 * check, public images and Next.js's files are untouched.
 */

export const ACCESS_JWT_HEADER = "cf-access-jwt-assertion";

export interface AccessSettings {
  /** https://<team>.cloudflareaccess.com: the tokens' issuer and where the keys are. */
  teamDomain: string;
  /** The Access application's audience tag. */
  audience: string;
}

/** The settings (checked by src/config/env.ts), or null when the admin app does not check Access. */
export function accessSettings(): AccessSettings | null {
  const teamDomain = process.env.CF_ACCESS_TEAM_DOMAIN?.trim().replace(/\/+$/, "");
  const audience = process.env.CF_ACCESS_AUD?.trim();
  return teamDomain && audience ? { teamDomain, audience } : null;
}

const KEYS_FRESH_MS = 60 * 60_000;
/** An unknown key id fetches the keys again (Cloudflare rotates them), at most this often. */
const REFETCH_GAP_MS = 60_000;
const FETCH_TIMEOUT_MS = 5_000;
/** Clock difference allowed between Cloudflare and this server. */
const LEEWAY_SECONDS = 60;

interface KeySet {
  teamDomain: string;
  keys: Map<string, KeyObject>;
  fetchedAt: number;
}

const state = globalThis as unknown as {
  __cfAccessKeys?: KeySet;
  __cfAccessFetch?: Promise<KeySet> | null;
};

async function fetchKeys(teamDomain: string): Promise<KeySet> {
  const response = await fetch(`${teamDomain}/cdn-cgi/access/certs`, {
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Cloudflare Access keys could not be fetched (HTTP ${response.status})`);
  const body = (await response.json()) as { keys?: unknown };
  const keys = new Map<string, KeyObject>();
  for (const jwk of Array.isArray(body.keys) ? body.keys : []) {
    const entry = jwk as { kid?: unknown; kty?: unknown };
    if (typeof entry?.kid !== "string" || entry.kty !== "RSA") continue;
    try {
      keys.set(entry.kid, createPublicKey({ key: jwk as never, format: "jwk" }));
    } catch {
      // A key this server cannot read is skipped.
    }
  }
  return { teamDomain, keys, fetchedAt: Date.now() };
}

async function keyFor(teamDomain: string, kid: string): Promise<KeyObject | null> {
  let set = state.__cfAccessKeys?.teamDomain === teamDomain ? state.__cfAccessKeys : undefined;
  const age = set ? Date.now() - set.fetchedAt : Infinity;
  if (!set || age > KEYS_FRESH_MS || (!set.keys.has(kid) && age > REFETCH_GAP_MS)) {
    state.__cfAccessFetch ??= fetchKeys(teamDomain).finally(() => {
      state.__cfAccessFetch = null;
    });
    try {
      set = state.__cfAccessKeys = await state.__cfAccessFetch;
    } catch (error) {
      // Keys fetched before keep working while Cloudflare cannot be reached.
      if (!set) throw error;
      logger.warn("Cloudflare Access keys could not be refreshed: the ones fetched before are used", { error });
    }
  }
  return set.keys.get(kid) ?? null;
}

function jsonPart(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** True when `token` is a valid, current Access token for this application, signed by the team. */
export async function verifyAccessToken(
  token: string | null | undefined,
  settings: AccessSettings,
  now: number = Date.now(),
): Promise<boolean> {
  if (!token || token.length > 16_384) return false;
  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [headerPart, payloadPart, signaturePart] = parts as [string, string, string];
  const header = jsonPart(headerPart);
  const payload = jsonPart(payloadPart);
  if (!header || !payload || header.alg !== "RS256" || typeof header.kid !== "string") return false;
  const key = await keyFor(settings.teamDomain, header.kid);
  if (!key) return false;
  const signed = verifySignature(
    "RSA-SHA256",
    Buffer.from(`${headerPart}.${payloadPart}`),
    key,
    Buffer.from(signaturePart, "base64url"),
  );
  if (!signed) return false;
  const audiences = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
  if (!audiences.includes(settings.audience) || payload.iss !== settings.teamDomain) return false;
  const seconds = Math.floor(now / 1000);
  if (typeof payload.exp !== "number" || payload.exp + LEEWAY_SECONDS < seconds) return false;
  if (typeof payload.nbf === "number" && payload.nbf - LEEWAY_SECONDS > seconds) return false;
  if (typeof payload.iat === "number" && payload.iat - LEEWAY_SECONDS > seconds) return false;
  return true;
}

/** True when Access is set up and `pathname` is the admin's: the request must carry a valid token. */
export function needsAccessCheck(pathname: string): boolean {
  return accessSettings() !== null && pathOwner(pathname) === "admin";
}

/**
 * For the admin's paths, when Access is set up: a 403 answer for a request without a valid token (or
 * when Cloudflare's keys cannot be fetched at all), null when it may go on.
 */
export async function accessRefusal(headers: Headers, pathname: string): Promise<Response | null> {
  const settings = accessSettings();
  if (!settings || pathOwner(pathname) !== "admin") return null;
  let valid = false;
  try {
    valid = await verifyAccessToken(headers.get(ACCESS_JWT_HEADER), settings);
  } catch (error) {
    logger.error("Cloudflare Access keys are unavailable: the admin refuses requests until they are", { error });
  }
  if (valid) return null;
  logger.warn("admin request refused: no valid Cloudflare Access token", { path: pathname.slice(0, 200) });
  return new Response("Forbidden: sign in through Cloudflare Access.", {
    status: 403,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Tests only: forget the fetched keys. */
export function resetAccessKeysForTesting(): void {
  state.__cfAccessKeys = undefined;
  state.__cfAccessFetch = null;
}
