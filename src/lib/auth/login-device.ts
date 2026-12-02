import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { getEnv, requireAuthSecret } from "@/config/env";

/**
 * "Known device" cookie for sign-in throttling (OWASP device-cookie pattern). After a successful
 * sign-in the browser gets a long-lived, HttpOnly cookie holding a random device id signed with
 * AUTH_SECRET. Sign-in attempts from that browser are counted per device instead of in the shared
 * account-wide counter, so failed attempts by strangers can never lock the owner out of their usual
 * phone or computer. The cookie grants no access by itself: it only chooses the attempt counter.
 */
export const LOGIN_DEVICE_COOKIE = "saree_login_device";
export const LOGIN_DEVICE_MAX_AGE_SECONDS = 180 * 24 * 3600;

/** 16 random bytes, base64url. */
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{22}$/;

function sign(deviceId: string): string {
  return createHmac("sha256", requireAuthSecret()).update(`login-device:v1:${deviceId}`).digest("base64url");
}

/** A signed cookie value for `deviceId` (a new random id when omitted). */
export function createLoginDeviceToken(deviceId: string = randomBytes(16).toString("base64url")): {
  deviceId: string;
  token: string;
} {
  return { deviceId, token: `${deviceId}.${sign(deviceId)}` };
}

/** The device id of a genuine cookie value, or null when it is missing, malformed or forged. */
export function verifyLoginDeviceToken(token: string | null | undefined): string | null {
  if (!token) return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [deviceId, signature] = parts as [string, string];
  if (!DEVICE_ID_PATTERN.test(deviceId)) return null;
  const expected = Buffer.from(sign(deviceId));
  const actual = Buffer.from(signature);
  return actual.length === expected.length && timingSafeEqual(actual, expected) ? deviceId : null;
}

/** The device cookie's value from a `Cookie` request header, or null. */
export function loginDeviceTokenFromHeaders(headers: Headers): string | null {
  const header = headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const separator = part.indexOf("=");
    if (separator === -1 || part.slice(0, separator).trim() !== LOGIN_DEVICE_COOKIE) continue;
    try {
      return decodeURIComponent(part.slice(separator + 1).trim());
    } catch {
      return null;
    }
  }
  return null;
}

/** Cookie attributes: HttpOnly, SameSite=Lax, Secure on https deployments. */
export function loginDeviceCookieOptions(): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
} {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: (getEnv().APP_URL ?? "").startsWith("https://"),
    path: "/",
    maxAge: LOGIN_DEVICE_MAX_AGE_SECONDS,
  };
}
