import "server-only";

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Time-based one-time passwords (TOTP, RFC 6238), the codes shown by Google Authenticator, Microsoft
 * Authenticator and similar apps: HMAC-SHA1 over 30-second time steps, 6 digits. Implemented on
 * Node's crypto (no dependency) and checked against the RFC test vectors in tests/unit.
 */

export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
/** Codes from one step before and after "now" are accepted too, for clock drift between phone and server. */
export const TOTP_DRIFT_STEPS = 1;
/** 160-bit secrets, the size RFC 4226 recommends and authenticator apps expect. */
const SECRET_BYTES = 20;
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function generateTotpSecret(): Buffer {
  return randomBytes(SECRET_BYTES);
}

/** RFC 4648 base32 without padding (the format authenticator apps use for secrets). */
export function base32Encode(bytes: Uint8Array): string {
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  if (bits > 0) output += BASE32_ALPHABET[(buffer << (5 - bits)) & 31];
  return output;
}

/** Decodes base32 (case-insensitive; spaces, dashes and padding ignored). Throws on other characters. */
export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=-]/g, "");
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of clean) {
    const value = BASE32_ALPHABET.indexOf(char);
    if (value === -1) throw new Error("Invalid base32 text");
    buffer = (buffer << 5) | value;
    bits += 5;
    if (bits >= 8) {
      bytes.push((buffer >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
    buffer &= (1 << bits) - 1;
  }
  return Buffer.from(bytes);
}

/** The secret as people type it: base32 in groups of four. */
export function formatTotpSecret(secret: Uint8Array): string {
  return base32Encode(secret).replace(/(.{4})(?=.)/g, "$1 ");
}

/** The 30-second time step for a moment (now by default). */
export function totpStep(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 1000 / TOTP_PERIOD_SECONDS);
}

/** HOTP (RFC 4226): the code for one counter value. */
export function hotp(secret: Uint8Array, counter: number, digits: number = TOTP_DIGITS): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", secret).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const binary =
    ((digest[offset]! & 0x7f) << 24) |
    ((digest[offset + 1]! & 0xff) << 16) |
    ((digest[offset + 2]! & 0xff) << 8) |
    (digest[offset + 3]! & 0xff);
  return String(binary % 10 ** digits).padStart(digits, "0");
}

/** The TOTP code for a time step. */
export function totpCode(secret: Uint8Array, step: number = totpStep()): string {
  return hotp(secret, step);
}

/**
 * The time step a code belongs to, or null when it is wrong. Only steps after `lastUsedStep` count, so
 * an accepted code, or any older one, can never be used again. Every candidate is compared in constant
 * time.
 */
export function verifyTotp(
  secret: Uint8Array,
  code: string,
  options: { nowMs?: number; lastUsedStep?: number | null } = {},
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const given = Buffer.from(code);
  const current = totpStep(options.nowMs);
  let matched: number | null = null;
  for (let step = current - TOTP_DRIFT_STEPS; step <= current + TOTP_DRIFT_STEPS; step += 1) {
    const equal = timingSafeEqual(Buffer.from(totpCode(secret, step)), given);
    const fresh = options.lastUsedStep === null || options.lastUsedStep === undefined || step > options.lastUsedStep;
    if (equal && fresh && matched === null) matched = step;
  }
  return matched;
}

/**
 * The otpauth:// address an authenticator app reads from the QR code (Google's key URI format). Every
 * part is percent-encoded, because some apps show a "+" for a space.
 */
export function totpUri(secret: Uint8Array, account: { issuer: string; accountName: string }): string {
  const issuer = encodeURIComponent(account.issuer);
  const label = `${issuer}:${encodeURIComponent(account.accountName)}`;
  return (
    `otpauth://totp/${label}?secret=${base32Encode(secret)}&issuer=${issuer}` +
    `&algorithm=SHA1&digits=${TOTP_DIGITS}&period=${TOTP_PERIOD_SECONDS}`
  );
}
