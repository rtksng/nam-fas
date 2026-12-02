import { createHmac } from "node:crypto";

/**
 * A tiny authenticator app for the e2e tests (RFC 6238: SHA-1, 6 digits, 30 seconds). The app's own
 * implementation is `server-only`, so it cannot be imported here; the unit tests check both against
 * the RFC test values.
 */

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32ToBytes(text: string): Buffer {
  const bytes: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const char of text.toUpperCase().replace(/[\s=-]/g, "")) {
    const value = ALPHABET.indexOf(char);
    if (value === -1) throw new Error(`Not base32: ${char}`);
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

export function currentStep(): number {
  return Math.floor(Date.now() / 30_000);
}

export function codeAt(secret: Buffer, step: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(step));
  const digest = createHmac("sha1", secret).update(message).digest();
  const offset = digest[digest.length - 1]! & 0x0f;
  const value = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(value % 1_000_000).padStart(6, "0");
}

/**
 * A code the server has not accepted yet: the server takes the current step and one either side, but
 * never one at or before the last step it accepted. Waits for the clock when needed (at most 30 s).
 */
export async function freshCode(secret: Buffer, lastUsedStep: number | null): Promise<{ code: string; step: number }> {
  const step = Math.max(currentStep(), (lastUsedStep ?? -1) + 1);
  while (step > currentStep() + 1) await new Promise((resolve) => setTimeout(resolve, 500));
  return { code: codeAt(secret, step), step };
}

/** A 6-digit code that the server would refuse right now. */
export function refusedCode(secret: Buffer): string {
  const now = currentStep();
  const accepted = new Set([now - 1, now, now + 1, now + 2].map((step) => codeAt(secret, step)));
  for (let value = 0; ; value += 1) {
    const candidate = String(value).padStart(6, "0");
    if (!accepted.has(candidate)) return candidate;
  }
}
