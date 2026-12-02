import "server-only";

import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from "node:crypto";

import { decodeKey32, getEnv, requireAuthSecret } from "@/config/env";

/**
 * Encryption at rest for small secrets (the admin's two-step sign-in secret): AES-256-GCM with a random
 * 96-bit IV and a full 128-bit tag. `context` is bound in as additional data, so a sealed value only
 * opens for the record it was made for (it cannot be copied to another row).
 *
 * Format: `v1.<iv>.<ciphertext>.<tag>`, each part base64url.
 */

const VERSION = "v1";
const IV_BYTES = 12;
const TAG_BYTES = 16;

function secretBoxKey(): Buffer {
  const env = getEnv();
  if (env.ADMIN_TOTP_KEY) {
    const key = decodeKey32(env.ADMIN_TOTP_KEY);
    if (key) return key;
  }
  // Development and tests only: production refuses to start without ADMIN_TOTP_KEY (see env.ts).
  return Buffer.from(hkdfSync("sha256", requireAuthSecret(env), "saree-shop", "admin-totp-key:v1", 32));
}

export function sealSecret(plain: Uint8Array, context: string): string {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv("aes-256-gcm", secretBoxKey(), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
  return [VERSION, iv, ciphertext, cipher.getAuthTag()]
    .map((part) => (typeof part === "string" ? part : part.toString("base64url")))
    .join(".");
}

/** Opens a sealed value; throws when it was changed, made for another context or with another key. */
export function openSecret(sealed: string, context: string): Buffer {
  const parts = sealed.split(".");
  if (parts.length !== 4 || parts[0] !== VERSION) throw new Error("Unsupported sealed secret");
  const [, iv, ciphertext, tag] = parts.map((part) => Buffer.from(part, "base64url")) as [
    Buffer,
    Buffer,
    Buffer,
    Buffer,
  ];
  if (iv.length !== IV_BYTES || tag.length !== TAG_BYTES || ciphertext.length === 0) {
    throw new Error("Malformed sealed secret");
  }
  const decipher = createDecipheriv("aes-256-gcm", secretBoxKey(), iv, { authTagLength: TAG_BYTES });
  decipher.setAAD(Buffer.from(context, "utf8"));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
