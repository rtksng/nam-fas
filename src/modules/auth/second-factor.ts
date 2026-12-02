import "server-only";

import { openSecret, sealSecret } from "@/lib/auth/secret-box";
import { verifyTotp } from "@/lib/auth/totp";
import type { Db } from "@/lib/db";
import { logger } from "@/lib/logger";

import { generateRecoveryCodes, hashRecoveryCode, normalizeRecoveryCode, RECOVERY_CODE_COUNT } from "./recovery-codes";

/**
 * The building blocks of two-step sign-in, shared by the sign-in steps (auth.service) and the Settings
 * screen (two-factor.service): reading a typed code, the sealed secret, and accepting app and recovery
 * codes so that none can ever be used twice.
 */

export type SecondFactorMethod = "TOTP" | "RECOVERY_CODE";

/** A typed second-step code: a 6-digit app code, a recovery code, or null when it is neither. */
export type ParsedSecondFactorCode = { kind: "TOTP"; code: string } | { kind: "RECOVERY_CODE"; normalized: string };

export function parseSecondFactorCode(input: string): ParsedSecondFactorCode | null {
  if (input.length > 64) return null;
  // Apps show "123 456"; people sometimes type "123-456".
  const compact = input.replace(/[\s-]/g, "");
  if (/^\d{6}$/.test(compact)) return { kind: "TOTP", code: compact };
  const normalized = normalizeRecoveryCode(input);
  return normalized ? { kind: "RECOVERY_CODE", normalized } : null;
}

/** Binds a sealed secret to its admin row (it cannot be copied to another one). */
function totpSecretContext(adminId: string): string {
  return `admin-totp-secret:v1:${adminId}`;
}

export function sealTotpSecret(secret: Uint8Array, adminId: string): string {
  return sealSecret(secret, totpSecretContext(adminId));
}

/** The secret, or null when it cannot be opened (logged: usually ADMIN_TOTP_KEY was changed). */
export function openTotpSecret(sealed: string, adminId: string): Buffer | null {
  try {
    return openSecret(sealed, totpSecretContext(adminId));
  } catch (error) {
    logger.error(
      "the two-step sign-in secret cannot be decrypted: was ADMIN_TOTP_KEY changed? Recovery codes still work.",
      { adminId, error },
    );
    return null;
  }
}

/**
 * Accepts an app code for the admin's active secret and records its time step in the same statement, so
 * a code (or any older one) is never accepted twice, even by two requests at the same moment. Returns
 * false for a wrong, old or already used code.
 */
export async function acceptTotpCode(
  client: Db,
  admin: { id: string; totpSecret: string | null; totpLastStep: number | null },
  code: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!admin.totpSecret) return false;
  const secret = openTotpSecret(admin.totpSecret, admin.id);
  if (!secret) return false;
  const step = verifyTotp(secret, code, { nowMs, lastUsedStep: admin.totpLastStep });
  if (step === null) return false;
  const updated = await client.admin.updateMany({
    where: {
      id: admin.id,
      totpSecret: admin.totpSecret,
      OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }],
    },
    data: { totpLastStep: step },
  });
  return updated.count === 1;
}

/** Uses up an unused recovery code; false when it is wrong or was used before. */
export async function redeemRecoveryCode(
  client: Db,
  adminId: string,
  normalized: string,
  now: Date = new Date(),
): Promise<boolean> {
  const updated = await client.adminRecoveryCode.updateMany({
    where: { adminId, codeHash: hashRecoveryCode(normalized), usedAt: null },
    data: { usedAt: now },
  });
  return updated.count === 1;
}

/** Accepts either kind of code (see acceptTotpCode and redeemRecoveryCode). */
export async function acceptSecondFactor(
  client: Db,
  admin: { id: string; totpSecret: string | null; totpLastStep: number | null },
  code: ParsedSecondFactorCode,
): Promise<boolean> {
  return code.kind === "TOTP"
    ? acceptTotpCode(client, admin, code.code)
    : redeemRecoveryCode(client, admin.id, code.normalized);
}

/** Replaces every recovery code with new ones and returns them, to be shown once (only hashes are kept). */
export async function replaceRecoveryCodes(client: Db, adminId: string): Promise<string[]> {
  const codes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
  await client.adminRecoveryCode.deleteMany({ where: { adminId } });
  await client.adminRecoveryCode.createMany({
    data: codes.map((code) => ({ adminId, codeHash: hashRecoveryCode(normalizeRecoveryCode(code)!) })),
  });
  return codes;
}

export function countUnusedRecoveryCodes(client: Db, adminId: string): Promise<number> {
  return client.adminRecoveryCode.count({ where: { adminId, usedAt: null } });
}
