import { createHash, randomBytes } from "node:crypto";

/**
 * One-time recovery codes for two-step sign-in: 10 codes of 16 characters (80 random bits each) in
 * Crockford base32 (no I, L, O or U, so they are easy to read and type), shown as XXXX-XXXX-XXXX-XXXX.
 * Only a SHA-256 of each normalised code is stored: with 80 random bits a hash cannot be guessed back.
 */

export const RECOVERY_CODE_COUNT = 10;
const CROCKFORD_ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 16;

export function generateRecoveryCode(): string {
  const bytes = randomBytes((CODE_LENGTH * 5) / 8);
  let output = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += CROCKFORD_ALPHABET[(buffer >>> (bits - 5)) & 31];
      bits -= 5;
    }
    buffer &= (1 << bits) - 1;
  }
  return output.replace(/(.{4})(?=.)/g, "$1-");
}

export function generateRecoveryCodes(count: number = RECOVERY_CODE_COUNT): string[] {
  const codes = new Set<string>();
  while (codes.size < count) codes.add(generateRecoveryCode());
  return [...codes];
}

/**
 * The canonical form of a typed recovery code (upper case, no spaces or dashes; O read as 0 and I/L as
 * 1, as Crockford base32 allows), or null when it cannot be one.
 */
export function normalizeRecoveryCode(input: string): string | null {
  const clean = input.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  if (clean.length !== CODE_LENGTH) return null;
  for (const char of clean) if (!CROCKFORD_ALPHABET.includes(char)) return null;
  return clean;
}

/** True when the input has the shape of a recovery code (rather than a 6-digit app code). */
export function looksLikeRecoveryCode(input: string): boolean {
  return normalizeRecoveryCode(input) !== null;
}

export function hashRecoveryCode(normalized: string): string {
  return createHash("sha256").update(`admin-recovery-code:v1:${normalized}`).digest("hex");
}
