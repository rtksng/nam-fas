import "server-only";

import type { ServiceContext } from "@/lib/api/handler";
import { formatTotpSecret, generateTotpSecret, totpUri, verifyTotp } from "@/lib/auth/totp";
import { db, type Db, withTransaction } from "@/lib/db";
import { isEmailConfigured } from "@/lib/email/mailer";
import { BusinessRuleError, NotFoundError, RateLimitError, ValidationError } from "@/lib/errors";
import { consumeDbRateLimit, resetDbRateLimit } from "@/lib/rate-limit";
import { recordAudit, recordAuditSafe } from "@/modules/audit/audit.service";
import { queueSecurityAlert, queueSecurityAlertSafely } from "@/modules/security-alerts/security-alerts.service";
import { getSettings } from "@/modules/settings/settings.service";

import { revokeOtherAdminSessions, verifyCurrentPassword } from "./auth.service";
import { RECOVERY_CODE_COUNT } from "./recovery-codes";
import {
  acceptSecondFactor,
  countUnusedRecoveryCodes,
  openTotpSecret,
  parseSecondFactorCode,
  replaceRecoveryCodes,
  sealTotpSecret,
} from "./second-factor";

/**
 * Two-step sign-in on the Settings screen: turning it on (password → QR code → first code → recovery
 * codes), turning it off (password and a code) and new recovery codes (a code). Turning it on or off
 * signs out every other device. The sign-in steps themselves are in auth.service.
 */

/** A set-up must be finished (its first code entered) within 15 minutes. */
const SETUP_SECONDS = 15 * 60;
/** Wrong codes on the Settings screen, per admin per 15 minutes. */
const CODE_LIMIT = { attempts: 5, windowSeconds: 15 * 60 } as const;
/** Password checks here have their own counter (5 per 15 minutes, like a password change). */
const PASSWORD_BUCKET = "two-factor-password";
/** Password checks before a dangerous action while two-step sign-in is off (their own counter). */
const ACTION_PASSWORD_BUCKET = "action-password";

/** Rate limit for the routes that change two-step sign-in (per admin, shared by all instances). */
export const TWO_FACTOR_ROUTE_RATE_LIMIT = {
  limit: 20,
  windowSeconds: 15 * 60,
  store: "db",
  bucket: "two-factor",
} as const;

export interface TwoFactorStatus {
  enabled: boolean;
  enabledAt: Date | null;
  /** Unused recovery codes (0 while two-step sign-in is off). */
  recoveryCodesLeft: number;
  recoveryCodesTotal: number;
  /** Where security alerts are emailed (the admin's address), or null while email is not set up. */
  alertsTo: string | null;
}

export interface TwoFactorSetup {
  /** The key to type into the app instead of scanning, in groups of four. */
  secret: string;
  /** The otpauth:// address the QR code holds. */
  uri: string;
  /** The set-up must be finished before this. */
  expiresAt: Date;
}

const WRONG_CODE_MESSAGE = "That code is not right.";

async function loadAdmin(adminId: string) {
  const admin = await db.admin.findUnique({ where: { id: adminId } });
  if (!admin) throw new NotFoundError("Administrator");
  return admin;
}

function codeLimitKey(adminId: string): string {
  return `two-factor-code:${adminId}`;
}

async function consumeCodeLimit(adminId: string): Promise<void> {
  const state = await consumeDbRateLimit(codeLimitKey(adminId), CODE_LIMIT.attempts, CODE_LIMIT.windowSeconds);
  if (!state.allowed) {
    throw new RateLimitError(state.retryAfterSeconds, "Too many wrong codes. Please wait a few minutes and try again.");
  }
}

function wrongCode(message: string = WRONG_CODE_MESSAGE): ValidationError {
  return new ValidationError(message, [{ path: "code", message }]);
}

/** Where a code is checked outside sign-in: in Settings, or to confirm a refund. */
type CodePlace = "settings" | "refund";

const PLACE_WORDS: Record<CodePlace, string> = { settings: "in Settings", refund: "to confirm a refund" };

/**
 * Checks an app code or a recovery code (each is accepted only once). Inside a transaction (`tx`), the
 * code is used up, and a recovery-code alert queued, only if the transaction commits; wrong codes are
 * counted and audited either way. Throws ValidationError on `code`, or RateLimitError.
 */
async function checkCode(
  tx: Db | null,
  admin: { id: string; totpSecret: string | null; totpLastStep: number | null },
  code: string,
  ctx: ServiceContext,
  place: CodePlace,
): Promise<"TOTP" | "RECOVERY_CODE"> {
  const client = tx ?? db;
  const parsed = parseSecondFactorCode(code);
  if (!parsed) throw wrongCode("Enter the 6-digit code from your authenticator app, or one of your recovery codes.");
  await consumeCodeLimit(admin.id);
  const words = PLACE_WORDS[place];
  if (!(await acceptSecondFactor(client, admin, parsed))) {
    await recordAuditSafe(db, ctx, {
      action: "auth.two_factor_failed",
      entityType: "admin",
      entityId: admin.id,
      summary: parsed.kind === "TOTP" ? `Wrong app code ${words}` : `Wrong recovery code ${words}`,
    });
    throw wrongCode();
  }
  if (parsed.kind === "RECOVERY_CODE") {
    await recordAuditSafe(db, ctx, {
      action: "auth.recovery_code_used",
      entityType: "admin",
      entityId: admin.id,
      summary: `Recovery code used ${words}`,
    });
    const alert = {
      kind: "RECOVERY_CODE_USED",
      where: place,
      recoveryCodesLeft: await countUnusedRecoveryCodes(client, admin.id),
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    } as const;
    if (tx) await queueSecurityAlert(tx, alert);
    else await queueSecurityAlertSafely(alert);
  }
  await resetDbRateLimit(codeLimitKey(admin.id)).catch(() => undefined);
  return parsed.kind;
}

/** Checks a code before a change in Settings (see checkCode). */
async function checkCodeForChange(
  admin: { id: string; totpSecret: string | null; totpLastStep: number | null },
  code: string,
  ctx: ServiceContext,
): Promise<void> {
  await checkCode(null, admin, code, ctx, "settings");
}

/** What the admin typed to confirm a dangerous action. */
export interface ActionProof {
  /** A code from the authenticator app, or a recovery code (while two-step sign-in is on). */
  code?: string | null;
  /** The admin's password (while two-step sign-in is off). */
  password?: string | null;
}

/**
 * Proof before a dangerous action, such as a refund through Razorpay (security plan 3.1): a code from the
 * authenticator app (or a recovery code) while two-step sign-in is on, otherwise the password. A hijacked
 * open session alone then cannot move money. Pass the action's transaction as `tx`: the code is used
 * up only if the action is saved, so a refund refused for another reason can be retried with the same
 * code. Throws ValidationError on `code` or `password`, or RateLimitError.
 */
export async function confirmDangerousAction(
  tx: Db,
  adminId: string | null,
  proof: ActionProof,
  ctx: ServiceContext,
): Promise<"TOTP" | "RECOVERY_CODE" | "PASSWORD"> {
  if (!adminId) throw new BusinessRuleError("Only a signed-in administrator can do this.");
  const admin = await tx.admin.findUnique({ where: { id: adminId } });
  if (!admin) throw new NotFoundError("Administrator");
  if (admin.totpEnabledAt) {
    const code = proof.code?.trim() ?? "";
    if (!code) {
      throw wrongCode("Enter the 6-digit code from your authenticator app, or one of your recovery codes.");
    }
    return checkCode(tx, admin, code, ctx, "refund");
  }
  if (!proof.password) {
    const message = "Enter your password.";
    throw new ValidationError(message, [{ path: "password", message }]);
  }
  await verifyCurrentPassword(admin, proof.password, { bucket: ACTION_PASSWORD_BUCKET, field: "password" });
  return "PASSWORD";
}

export async function getTwoFactorStatus(adminId: string): Promise<TwoFactorStatus> {
  const admin = await loadAdmin(adminId);
  return {
    enabled: admin.totpEnabledAt !== null,
    enabledAt: admin.totpEnabledAt,
    recoveryCodesLeft: admin.totpEnabledAt ? await countUnusedRecoveryCodes(db, adminId) : 0,
    recoveryCodesTotal: RECOVERY_CODE_COUNT,
    alertsTo: isEmailConfigured() ? admin.email : null,
  };
}

/** Set-up, step 1: after the password, a new secret waits (15 minutes) for its first code. */
export async function startTwoFactorSetup(
  adminId: string,
  input: { password: string },
  _ctx: ServiceContext,
): Promise<TwoFactorSetup> {
  const admin = await loadAdmin(adminId);
  if (admin.totpEnabledAt) throw new BusinessRuleError("Two-step sign-in is already on.");
  await verifyCurrentPassword(admin, input.password, { bucket: PASSWORD_BUCKET, field: "password" });

  const secret = generateTotpSecret();
  const expiresAt = new Date(Date.now() + SETUP_SECONDS * 1000);
  await db.admin.update({
    where: { id: adminId },
    data: { totpPendingSecret: sealTotpSecret(secret, adminId), totpPendingExpiresAt: expiresAt },
  });
  const shopName = (await getSettings().catch(() => null))?.shopName?.trim() || "Saree Shop";
  return {
    secret: formatTotpSecret(secret),
    // The app lists the entry as "<shop> admin (<email>)"; a colon would split the label.
    uri: totpUri(secret, { issuer: `${shopName.replace(/:/g, " ")} admin`, accountName: admin.email }),
    expiresAt,
  };
}

/**
 * Set-up, step 2: the first code from the app turns two-step sign-in on. Returns the 10 recovery codes
 * (shown once) and signs out every other device.
 */
export async function enableTwoFactor(
  adminId: string,
  currentSessionId: string | undefined,
  input: { code: string },
  ctx: ServiceContext,
): Promise<{ recoveryCodes: string[] }> {
  const admin = await loadAdmin(adminId);
  if (admin.totpEnabledAt) throw new BusinessRuleError("Two-step sign-in is already on.");
  const pending = admin.totpPendingSecret;
  if (!pending || !admin.totpPendingExpiresAt || admin.totpPendingExpiresAt <= new Date()) {
    throw new BusinessRuleError("This set-up has expired. Please start again.");
  }
  await consumeCodeLimit(adminId);
  const secret = openTotpSecret(pending, adminId);
  const step = secret ? verifyTotp(secret, input.code.replace(/[\s-]/g, "")) : null;
  if (step === null) {
    throw wrongCode(
      "That code is not right. Use the newest code the app shows for this shop, and check that your phone sets its clock automatically.",
    );
  }

  const now = new Date();
  const recoveryCodes = await withTransaction(async (tx) => {
    const updated = await tx.admin.updateMany({
      where: { id: adminId, totpEnabledAt: null, totpPendingSecret: pending },
      data: {
        totpSecret: pending,
        totpEnabledAt: now,
        totpLastStep: step,
        totpPendingSecret: null,
        totpPendingExpiresAt: null,
      },
    });
    if (updated.count !== 1)
      throw new BusinessRuleError("This set-up has changed in the meantime. Please start again.");
    const codes = await replaceRecoveryCodes(tx, adminId);
    const signedOut = await revokeOtherAdminSessions(tx, adminId, currentSessionId, now);
    await recordAudit(tx, ctx, {
      action: "auth.two_factor_enabled",
      entityType: "admin",
      entityId: adminId,
      summary: `Two-step sign-in turned on${signedOut > 0 ? `; signed out ${signedOut} other session(s)` : ""}`,
    });
    await queueSecurityAlert(tx, { kind: "TWO_FACTOR_ENABLED", ipAddress: ctx.ipAddress, userAgent: ctx.userAgent });
    return codes;
  });
  await resetDbRateLimit(codeLimitKey(adminId)).catch(() => undefined);
  return { recoveryCodes };
}

/** Turns two-step sign-in off (password and an app or recovery code) and signs out every other device. */
export async function disableTwoFactor(
  adminId: string,
  currentSessionId: string | undefined,
  input: { password: string; code: string },
  ctx: ServiceContext,
): Promise<void> {
  const admin = await loadAdmin(adminId);
  if (!admin.totpEnabledAt) throw new BusinessRuleError("Two-step sign-in is already off.");
  await verifyCurrentPassword(admin, input.password, { bucket: PASSWORD_BUCKET, field: "password" });
  await checkCodeForChange(admin, input.code, ctx);

  const now = new Date();
  await withTransaction(async (tx) => {
    await tx.admin.update({
      where: { id: adminId },
      data: {
        totpSecret: null,
        totpEnabledAt: null,
        totpLastStep: null,
        totpPendingSecret: null,
        totpPendingExpiresAt: null,
      },
    });
    await tx.adminRecoveryCode.deleteMany({ where: { adminId } });
    const signedOut = await revokeOtherAdminSessions(tx, adminId, currentSessionId, now);
    await recordAudit(tx, ctx, {
      action: "auth.two_factor_disabled",
      entityType: "admin",
      entityId: adminId,
      summary: `Two-step sign-in turned off${signedOut > 0 ? `; signed out ${signedOut} other session(s)` : ""}`,
    });
    await queueSecurityAlert(tx, { kind: "TWO_FACTOR_DISABLED", ipAddress: ctx.ipAddress, userAgent: ctx.userAgent });
  });
}

/** New recovery codes (after an app or recovery code); the old ones stop working. */
export async function regenerateRecoveryCodes(
  adminId: string,
  input: { code: string },
  ctx: ServiceContext,
): Promise<{ recoveryCodes: string[] }> {
  const admin = await loadAdmin(adminId);
  if (!admin.totpEnabledAt) throw new BusinessRuleError("Turn on two-step sign-in first.");
  await checkCodeForChange(admin, input.code, ctx);
  const recoveryCodes = await withTransaction(async (tx) => {
    const codes = await replaceRecoveryCodes(tx, adminId);
    await recordAudit(tx, ctx, {
      action: "auth.recovery_codes_regenerated",
      entityType: "admin",
      entityId: adminId,
      summary: "New recovery codes made; the old ones no longer work",
    });
    await queueSecurityAlert(tx, {
      kind: "RECOVERY_CODES_REGENERATED",
      ipAddress: ctx.ipAddress,
      userAgent: ctx.userAgent,
    });
    return codes;
  });
  return { recoveryCodes };
}
