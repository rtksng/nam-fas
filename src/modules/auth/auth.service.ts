import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { ADMIN_SESSION_MAX_HOURS } from "@/config/constants";
import { getEnv } from "@/config/env";
import type { ServiceContext } from "@/lib/api/handler";
import { db, withTransaction, type Db } from "@/lib/db";
import { BusinessRuleError, NotFoundError, RateLimitError, ValidationError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { consumeDbRateLimit, refundDbRateLimit, resetDbRateLimit } from "@/lib/rate-limit";
import { ipRateLimitKey } from "@/lib/security/request";
import { recordAudit, recordAuditSafe } from "@/modules/audit/audit.service";
import { queueSecurityAlert, queueSecurityAlertSafely } from "@/modules/security-alerts/security-alerts.service";

import { hashPassword, verifyAgainstDummyHash, verifyPassword } from "./password";
import {
  acceptSecondFactor,
  countUnusedRecoveryCodes,
  parseSecondFactorCode,
  type SecondFactorMethod,
} from "./second-factor";

/**
 * Admin sign-in, sessions and the password.
 *
 * Sign-in runs in up to three steps, all on the server:
 * 1. `beginAdminLogin` checks the password. Without two-step sign-in it returns a login ticket; with it, a
 *    second-step token for the sign-in page (kept in an HttpOnly cookie for 5 minutes).
 * 2. `completeAdminTwoFactor` checks the app code or a recovery code and returns a login ticket.
 * 3. `redeemLoginTicket` (Auth.js's Credentials `authorize`) exchanges the ticket, once, for a session.
 * Auth.js accepts nothing but a ticket, so its public endpoint cannot be used to skip a step. Only
 * SHA-256 hashes of step tokens are stored.
 */

/**
 * Login throttling per 15-minute window: attempts per IP address, plus either the attempts of one known
 * device (a browser that signed in before, see `@/lib/auth/login-device`) or, for every other browser,
 * the attempts against the (single) admin account all together.
 */
export const LOGIN_LIMITS = {
  windowSeconds: 15 * 60,
  perIp: 5,
  perAccount: 20,
  perDevice: 10,
} as const;

/**
 * Two-step sign-in, after the right password: the code must come within 5 minutes, and at most 5 codes
 * are tried per sign-in. Wrong codes are also limited per known device, or for all other browsers
 * together (like the password limits): app codes 5 per 15 minutes and 20 per day, recovery codes 10 per
 * 15 minutes (each has 80 random bits, so guessing one is hopeless anyway).
 */
export const TWO_FACTOR_LIMITS = {
  challengeSeconds: 5 * 60,
  attemptsPerChallenge: 5,
  windowSeconds: 15 * 60,
  appCodesPerWindow: 5,
  appCodesPerDay: 20,
  recoveryCodesPerWindow: 10,
} as const;

/** Auth.js exchanges a login ticket within moments of its creation; it never leaves the server. */
const LOGIN_TICKET_SECONDS = 60;
const DAY_SECONDS = 24 * 3600;

/** Password-change attempts (wrong current password) per admin per 15-minute window. */
const PASSWORD_CHANGE_LIMIT = { attempts: 5, windowSeconds: 15 * 60 } as const;

/** Sessions slide on activity but never live longer than this (12 hours: sign in once a working day). */
const ABSOLUTE_SESSION_MAX_MS = ADMIN_SESSION_MAX_HOURS * 3_600_000;
const LAST_SEEN_UPDATE_INTERVAL_MS = 5 * 60_000;

export type LoginMethod = "PASSWORD" | SecondFactorMethod;

const SIGN_IN_SUMMARY: Record<LoginMethod, string> = {
  PASSWORD: "Signed in",
  TOTP: "Signed in with password and app code",
  RECOVERY_CODE: "Signed in with password and a recovery code",
};

export interface AuthenticatedAdmin {
  id: string;
  name: string;
  email: string;
  sessionId: string;
  sessionVersion: number;
}

/** Where a sign-in attempt comes from. */
export interface LoginAttemptContext {
  ipAddress: string;
  userAgent?: string;
  requestId: string;
  /** Verified id from the known-device cookie, or null/undefined for any other browser. */
  deviceId?: string | null;
}

/** The result of the password step. */
export type LoginStart =
  { status: "ticket"; ticket: string } | { status: "two_factor"; challenge: string; expiresAt: Date };

export class LoginRateLimitedError extends RateLimitError {
  constructor(retryAfterSeconds: number) {
    super(retryAfterSeconds, "Too many failed sign-in attempts. Please wait and try again.");
  }
}

export class InvalidCredentialsError extends ValidationError {
  constructor() {
    super("Invalid email or password.");
  }
}

/** The second step is over: expired, finished, too many wrong codes, or two-step sign-in was turned off. */
export class LoginChallengeExpiredError extends BusinessRuleError {
  constructor(message = "This sign-in has expired. Please enter your password again.") {
    super(message);
  }
}

const TOO_MANY_CODES_MESSAGE = "Too many wrong codes for this sign-in. Please enter your password again.";

/** A wrong app or recovery code, or one that was used before. */
export class InvalidTwoFactorCodeError extends ValidationError {
  readonly attemptsLeft: number;

  constructor(attemptsLeft: number) {
    super("That code is not right.", [{ path: "code", message: "That code is not right." }]);
    this.attemptsLeft = attemptsLeft;
  }
}

export class TwoFactorRateLimitedError extends RateLimitError {
  constructor(retryAfterSeconds: number) {
    super(retryAfterSeconds, "Too many wrong codes. Please wait and try again.");
  }
}

/** `authenticateAdmin` only: a password alone cannot sign in to an account with two-step sign-in. */
export class TwoFactorRequiredError extends BusinessRuleError {
  constructor() {
    super("This account needs a code from the authenticator app to sign in.");
  }
}

function sessionMaxAgeMs(): number {
  return getEnv().SESSION_MAX_AGE_HOURS * 3_600_000;
}

// ───────────── Step tokens ─────────────

/** 32 random bytes in base64url. */
const STEP_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function hashStepToken(token: string): string {
  return createHash("sha256").update(`admin-login-step:v1:${token}`).digest("hex");
}

function newStepToken(): { token: string; tokenHash: string } {
  const token = randomBytes(32).toString("base64url");
  return { token, tokenHash: hashStepToken(token) };
}

async function createLoginTicket(
  client: Db,
  adminId: string,
  method: LoginMethod,
  from: { deviceId?: string | null; ipAddress: string },
  now: Date,
): Promise<string> {
  const { token, tokenHash } = newStepToken();
  await client.adminLoginStep.create({
    data: {
      adminId,
      kind: "SESSION_TICKET",
      tokenHash,
      method,
      deviceId: from.deviceId ?? null,
      ipAddress: from.ipAddress.slice(0, 64),
      createdAt: now,
      expiresAt: new Date(now.getTime() + LOGIN_TICKET_SECONDS * 1000),
    },
  });
  return token;
}

// ───────────── Step 1: the password ─────────────

/**
 * Checks the email and password, with rate limiting. Returns a login ticket, or — when two-step sign-in
 * is on — a second-step token for `completeAdminTwoFactor`. Throws LoginRateLimitedError or
 * InvalidCredentialsError.
 */
export async function beginAdminLogin(
  input: LoginAttemptContext & { email: string; password: string },
): Promise<LoginStart> {
  const ipKey = `login:ip:${ipRateLimitKey(input.ipAddress)}`;
  // A known device has its own counter, so strangers' failures never lock the owner out of it.
  const accountKey = input.deviceId ? `login:device:${input.deviceId}` : "login:account";
  const accountLimit = input.deviceId ? LOGIN_LIMITS.perDevice : LOGIN_LIMITS.perAccount;
  // Every attempt is counted atomically BEFORE the (slow) password check: a read-only check would let
  // many parallel requests through before the first failure was recorded.
  const [ipState, accountState] = await Promise.all([
    consumeDbRateLimit(ipKey, LOGIN_LIMITS.perIp, LOGIN_LIMITS.windowSeconds),
    consumeDbRateLimit(accountKey, accountLimit, LOGIN_LIMITS.windowSeconds),
  ]);
  if (!ipState.allowed || !accountState.allowed) {
    // At most one email an hour, however long the attack goes on.
    await queueSecurityAlertSafely({
      kind: "SIGN_IN_LIMIT_REACHED",
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
    throw new LoginRateLimitedError(Math.max(ipState.retryAfterSeconds, accountState.retryAfterSeconds));
  }

  const admin = await db.admin.findUnique({ where: { email: input.email.trim().toLowerCase() } });
  const valid = admin
    ? await verifyPassword(admin.passwordHash, input.password)
    : (await verifyAgainstDummyHash(input.password), false);

  if (!admin || !valid) {
    // The attempt is already counted.
    await recordAuditSafe(
      db,
      { adminId: null, requestId: input.requestId, ipAddress: input.ipAddress, userAgent: input.userAgent },
      { action: "auth.login_failed", entityType: "admin", summary: "Failed sign-in attempt" },
    );
    logger.warn("admin login failed", { requestId: input.requestId, ip: input.ipAddress });
    throw new InvalidCredentialsError();
  }

  // The password is right: clear this IP's and this device's failures; the shared account counter only
  // gives back this attempt (a real sign-in must not wipe out the failures a stranger is piling up).
  await Promise.all([
    resetDbRateLimit(ipKey),
    input.deviceId ? resetDbRateLimit(accountKey) : refundDbRateLimit(accountKey, LOGIN_LIMITS.windowSeconds),
  ]).catch(() => undefined);

  const now = new Date();
  if (!admin.totpEnabledAt) {
    return { status: "ticket", ticket: await createLoginTicket(db, admin.id, "PASSWORD", input, now) };
  }

  // Housekeeping: this admin's expired steps are never needed again.
  await db.adminLoginStep.deleteMany({ where: { adminId: admin.id, expiresAt: { lt: now } } }).catch(() => undefined);
  const { token, tokenHash } = newStepToken();
  const expiresAt = new Date(now.getTime() + TWO_FACTOR_LIMITS.challengeSeconds * 1000);
  await db.adminLoginStep.create({
    data: {
      adminId: admin.id,
      kind: "SECOND_FACTOR",
      tokenHash,
      method: "PASSWORD",
      deviceId: input.deviceId ?? null,
      ipAddress: input.ipAddress.slice(0, 64),
      createdAt: now,
      expiresAt,
    },
  });
  return { status: "two_factor", challenge: token, expiresAt };
}

// ───────────── Step 2: the app code or a recovery code ─────────────

function secondFactorLimits(kind: SecondFactorMethod, deviceId: string | null) {
  const scope = deviceId ? `device:${deviceId}` : "account";
  return kind === "TOTP"
    ? [
        {
          key: `2fa:totp:${scope}`,
          limit: TWO_FACTOR_LIMITS.appCodesPerWindow,
          windowSeconds: TWO_FACTOR_LIMITS.windowSeconds,
        },
        { key: `2fa:totp-day:${scope}`, limit: TWO_FACTOR_LIMITS.appCodesPerDay, windowSeconds: DAY_SECONDS },
      ]
    : [
        {
          key: `2fa:recovery:${scope}`,
          limit: TWO_FACTOR_LIMITS.recoveryCodesPerWindow,
          windowSeconds: TWO_FACTOR_LIMITS.windowSeconds,
        },
      ];
}

/** Counts a code try (before checking it, like the password); the wait when a limit is reached, else 0. */
async function consumeSecondFactorLimits(kind: SecondFactorMethod, deviceId: string | null): Promise<number> {
  const states = await Promise.all(
    secondFactorLimits(kind, deviceId).map((limit) => consumeDbRateLimit(limit.key, limit.limit, limit.windowSeconds)),
  );
  return Math.max(0, ...states.filter((state) => !state.allowed).map((state) => state.retryAfterSeconds));
}

/** After a right code: a known device's failures are cleared; the shared counters only give back this try. */
async function releaseSecondFactorLimits(kind: SecondFactorMethod, deviceId: string | null): Promise<void> {
  await Promise.all(
    secondFactorLimits(kind, deviceId).map((limit) =>
      deviceId ? resetDbRateLimit(limit.key) : refundDbRateLimit(limit.key, limit.windowSeconds),
    ),
  ).catch(() => undefined);
}

/**
 * Checks the code for a second-step token from `beginAdminLogin` and returns a login ticket. Throws
 * ValidationError (not a code at all; not counted), InvalidTwoFactorCodeError (wrong or used code),
 * TwoFactorRateLimitedError, or LoginChallengeExpiredError (start again with the password).
 */
export async function completeAdminTwoFactor(
  input: Omit<LoginAttemptContext, "deviceId"> & { challenge: string; code: string },
): Promise<{ ticket: string; method: SecondFactorMethod }> {
  const code = parseSecondFactorCode(input.code);
  if (!code) {
    const message = "Enter the 6-digit code from your authenticator app, or one of your recovery codes.";
    throw new ValidationError(message, [{ path: "code", message }]);
  }

  const now = new Date();
  const step = STEP_TOKEN_PATTERN.test(input.challenge)
    ? await db.adminLoginStep.findUnique({
        where: { tokenHash: hashStepToken(input.challenge) },
        include: { admin: true },
      })
    : null;
  if (!step || step.kind !== "SECOND_FACTOR" || step.consumedAt || step.expiresAt <= now) {
    throw new LoginChallengeExpiredError();
  }
  // Two-step sign-in turned off, or the password changed (e.g. reset on the server) since the password step.
  if (!step.admin.totpEnabledAt || step.createdAt < step.admin.passwordChangedAt) {
    throw new LoginChallengeExpiredError();
  }
  if (step.attempts >= TWO_FACTOR_LIMITS.attemptsPerChallenge) {
    throw new LoginChallengeExpiredError(TOO_MANY_CODES_MESSAGE);
  }

  // Only a sign-in that got the password right reaches this point, so strangers cannot use these up.
  const waitSeconds = await consumeSecondFactorLimits(code.kind, step.deviceId);
  if (waitSeconds > 0) throw new TwoFactorRateLimitedError(waitSeconds);

  // Count the try against this sign-in (atomic: never more than the limit, even with parallel requests).
  const counted = await db.adminLoginStep.updateMany({
    where: {
      id: step.id,
      consumedAt: null,
      expiresAt: { gt: now },
      attempts: { lt: TWO_FACTOR_LIMITS.attemptsPerChallenge },
    },
    data: { attempts: { increment: 1 } },
  });
  if (counted.count === 0) throw new LoginChallengeExpiredError();

  const ctx: ServiceContext = {
    adminId: null,
    requestId: input.requestId,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
  };
  const ticket = await withTransaction(async (tx) => {
    if (!(await acceptSecondFactor(tx, step.admin, code))) return null;
    const consumed = await tx.adminLoginStep.updateMany({
      where: { id: step.id, consumedAt: null },
      data: { consumedAt: now },
    });
    // Finished by a parallel request: roll back, so this code is not used up.
    if (consumed.count !== 1) throw new LoginChallengeExpiredError();
    if (code.kind === "RECOVERY_CODE") {
      const left = await countUnusedRecoveryCodes(tx, step.adminId);
      await recordAudit(tx, ctx, {
        action: "auth.recovery_code_used",
        entityType: "admin",
        entityId: step.adminId,
        summary: `Recovery code used to sign in (${left} left)`,
      });
      await queueSecurityAlert(tx, {
        kind: "RECOVERY_CODE_USED",
        where: "sign-in",
        recoveryCodesLeft: left,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
      });
    }
    return createLoginTicket(tx, step.adminId, code.kind, { deviceId: step.deviceId, ipAddress: input.ipAddress }, now);
  });

  if (!ticket) {
    await recordAuditSafe(db, ctx, {
      action: "auth.two_factor_failed",
      entityType: "admin",
      entityId: step.adminId,
      summary: code.kind === "TOTP" ? "Wrong app code at sign-in" : "Wrong recovery code at sign-in",
    });
    // The password was right: whoever this is knows it. At most one email an hour.
    await queueSecurityAlertSafely({
      kind: "TWO_FACTOR_FAILED",
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    });
    logger.warn("admin two-step code rejected", { requestId: input.requestId, ip: input.ipAddress, kind: code.kind });
    const attemptsLeft = Math.max(0, TWO_FACTOR_LIMITS.attemptsPerChallenge - (step.attempts + 1));
    if (attemptsLeft === 0) throw new LoginChallengeExpiredError(TOO_MANY_CODES_MESSAGE);
    throw new InvalidTwoFactorCodeError(attemptsLeft);
  }

  await releaseSecondFactorLimits(code.kind, step.deviceId);
  return { ticket, method: code.kind };
}

/** True while a second-step token still waits for its code (the sign-in page shows the code step). */
export async function isLoginChallengePending(challenge: string | null | undefined): Promise<boolean> {
  if (!challenge || !STEP_TOKEN_PATTERN.test(challenge)) return false;
  const step = await db.adminLoginStep.findUnique({
    where: { tokenHash: hashStepToken(challenge) },
    select: { kind: true, consumedAt: true, expiresAt: true, attempts: true },
  });
  return Boolean(
    step &&
    step.kind === "SECOND_FACTOR" &&
    !step.consumedAt &&
    step.expiresAt > new Date() &&
    step.attempts < TWO_FACTOR_LIMITS.attemptsPerChallenge,
  );
}

/** "Start again" on the sign-in page: the second-step token stops working. */
export async function cancelLoginChallenge(challenge: string | null | undefined): Promise<void> {
  if (!challenge || !STEP_TOKEN_PATTERN.test(challenge)) return;
  await db.adminLoginStep.updateMany({
    where: { tokenHash: hashStepToken(challenge), kind: "SECOND_FACTOR", consumedAt: null },
    data: { consumedAt: new Date() },
  });
}

// ───────────── Step 3: the session ─────────────

/**
 * Exchanges a login ticket, once, for a server-side session (Auth.js's Credentials `authorize`). Refuses
 * a used or expired ticket, one made before the latest password change, and a password-only ticket once
 * two-step sign-in is on. Throws InvalidCredentialsError.
 */
export async function redeemLoginTicket(input: {
  ticket: string;
  ipAddress: string;
  userAgent?: string;
  requestId: string;
}): Promise<AuthenticatedAdmin> {
  if (!STEP_TOKEN_PATTERN.test(input.ticket)) throw new InvalidCredentialsError();
  const now = new Date();
  const result = await withTransaction(async (tx) => {
    const step = await tx.adminLoginStep.findUnique({ where: { tokenHash: hashStepToken(input.ticket) } });
    if (!step || step.kind !== "SESSION_TICKET") return null;
    const consumed = await tx.adminLoginStep.updateMany({
      where: { id: step.id, consumedAt: null, expiresAt: { gt: now } },
      data: { consumedAt: now },
    });
    if (consumed.count !== 1) return null;

    const admin = await tx.admin.findUnique({ where: { id: step.adminId } });
    if (!admin || step.createdAt < admin.passwordChangedAt) return null;
    const method = step.method as LoginMethod;
    if (method === "PASSWORD" && admin.totpEnabledAt) return null;

    const ctx: ServiceContext = {
      adminId: admin.id,
      requestId: input.requestId,
      ipAddress: input.ipAddress,
      userAgent: input.userAgent,
    };
    const session = await tx.adminSession.create({
      data: {
        adminId: admin.id,
        expiresAt: new Date(now.getTime() + sessionMaxAgeMs()),
        ipAddress: input.ipAddress.slice(0, 64),
        userAgent: input.userAgent?.slice(0, 512),
      },
    });
    await tx.admin.update({ where: { id: admin.id }, data: { lastLoginAt: now } });
    await recordAudit(tx, ctx, {
      action: "auth.login",
      entityType: "admin",
      entityId: admin.id,
      summary: SIGN_IN_SUMMARY[method],
      changes: { method },
    });
    // No known-device cookie at the password step: a browser that has not signed in before.
    if (!step.deviceId) {
      await queueSecurityAlert(tx, {
        kind: "NEW_DEVICE_SIGN_IN",
        method,
        ipAddress: input.ipAddress,
        userAgent: input.userAgent,
        eventId: session.id,
      });
    }
    return {
      id: admin.id,
      name: admin.name,
      email: admin.email,
      sessionId: session.id,
      sessionVersion: admin.sessionVersion,
    };
  });
  if (!result) throw new InvalidCredentialsError();
  return result;
}

/**
 * Password-only sign-in in one call, for tests and scripts. It refuses (TwoFactorRequiredError) when
 * two-step sign-in is on, so it can never skip the second step. Throws like `beginAdminLogin`.
 */
export async function authenticateAdmin(
  input: LoginAttemptContext & { email: string; password: string },
): Promise<AuthenticatedAdmin> {
  const started = await beginAdminLogin(input);
  if (started.status !== "ticket") throw new TwoFactorRequiredError();
  return redeemLoginTicket({
    ticket: started.ticket,
    ipAddress: input.ipAddress,
    userAgent: input.userAgent,
    requestId: input.requestId,
  });
}

// ───────────── Sessions ─────────────

/**
 * Re-validates a JWT's server-side session on every request: the row must exist, not be revoked or
 * expired, belong to the admin, and the admin's session version must match. Slides the expiry.
 */
export async function validateAdminSession(
  sessionId: string | undefined,
  sessionVersion: number | undefined,
  adminId: string | undefined,
): Promise<boolean> {
  if (!sessionId || !adminId || typeof sessionVersion !== "number") return false;
  const session = await db.adminSession.findUnique({
    where: { id: sessionId },
    include: { admin: { select: { id: true, sessionVersion: true } } },
  });
  if (!session || session.revokedAt || session.adminId !== adminId) return false;
  if (session.admin.sessionVersion !== sessionVersion) return false;
  const now = Date.now();
  if (session.expiresAt.getTime() <= now) return false;
  if (now - session.createdAt.getTime() > ABSOLUTE_SESSION_MAX_MS) return false;

  if (now - session.lastSeenAt.getTime() > LAST_SEEN_UPDATE_INTERVAL_MS) {
    const slidingExpiry = Math.min(now + sessionMaxAgeMs(), session.createdAt.getTime() + ABSOLUTE_SESSION_MAX_MS);
    await db.adminSession
      .update({ where: { id: sessionId }, data: { lastSeenAt: new Date(now), expiresAt: new Date(slidingExpiry) } })
      .catch(() => undefined);
  }
  return true;
}

export async function revokeAdminSession(sessionId: string | undefined, ctx?: ServiceContext): Promise<void> {
  if (!sessionId) return;
  const result = await db.adminSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  if (result.count > 0 && ctx) {
    await recordAuditSafe(db, ctx, {
      action: "auth.logout",
      entityType: "admin",
      entityId: ctx.adminId,
      summary: "Signed out",
    });
  }
}

/**
 * Signs out every device except the current session (every device when it is not known), and stops
 * any sign-in that is half-way. Returns how many sessions ended.
 */
export async function revokeOtherAdminSessions(
  client: Db,
  adminId: string,
  keepSessionId: string | undefined,
  now: Date = new Date(),
): Promise<number> {
  const result = await client.adminSession.updateMany({
    where: { adminId, revokedAt: null, ...(keepSessionId ? { id: { not: keepSessionId } } : {}) },
    data: { revokedAt: now },
  });
  await client.adminLoginStep.deleteMany({ where: { adminId } });
  return result.count;
}

// ───────────── Password ─────────────

/**
 * Checks the admin's current password for a sensitive change, limited per admin like sign-in (every try
 * is counted first). Throws RateLimitError, or ValidationError on `field`.
 */
export async function verifyCurrentPassword(
  admin: { id: string; passwordHash: string },
  password: string,
  options: { bucket: string; field: string },
): Promise<void> {
  const rateKey = `${options.bucket}:${admin.id}`;
  const state = await consumeDbRateLimit(rateKey, PASSWORD_CHANGE_LIMIT.attempts, PASSWORD_CHANGE_LIMIT.windowSeconds);
  if (!state.allowed) {
    throw new RateLimitError(state.retryAfterSeconds, "Too many attempts. Please wait and try again.");
  }
  if (!(await verifyPassword(admin.passwordHash, password))) {
    const message =
      options.field === "currentPassword" ? "The current password is incorrect." : "The password is incorrect.";
    throw new ValidationError(message, [{ path: options.field, message }]);
  }
  await resetDbRateLimit(rateKey).catch(() => undefined);
}

/**
 * Changes the admin password. Increments the session version and revokes every session, so all
 * devices (including the current one) must sign in again.
 */
export async function changePassword(
  adminId: string,
  input: { currentPassword: string; newPassword: string },
  ctx: ServiceContext,
): Promise<void> {
  const admin = await db.admin.findUnique({ where: { id: adminId } });
  if (!admin) throw new NotFoundError("Administrator");

  // Counted before the password check, like sign-in, so parallel guesses cannot pass a read-only check.
  await verifyCurrentPassword(admin, input.currentPassword, { bucket: "password-change", field: "currentPassword" });
  if (input.newPassword.toLowerCase() === admin.email.toLowerCase()) {
    throw new BusinessRuleError("The password must not be your email address.");
  }
  const passwordHash = await hashPassword(input.newPassword);
  const now = new Date();
  await withTransaction(async (tx) => {
    await tx.admin.update({
      where: { id: adminId },
      data: { passwordHash, passwordChangedAt: now, sessionVersion: { increment: 1 } },
    });
    await revokeOtherAdminSessions(tx, adminId, undefined, now);
    await recordAudit(tx, ctx, {
      action: "auth.password_changed",
      entityType: "admin",
      entityId: adminId,
      summary: "Password changed; all sessions revoked",
    });
    await queueSecurityAlert(tx, { kind: "PASSWORD_CHANGED", ipAddress: ctx.ipAddress, userAgent: ctx.userAgent });
  });
}

export async function getAdminProfile(adminId: string) {
  const admin = await db.admin.findUnique({
    where: { id: adminId },
    select: { id: true, name: true, email: true, lastLoginAt: true, passwordChangedAt: true, createdAt: true },
  });
  if (!admin) throw new NotFoundError("Administrator");
  return admin;
}

/** Removes long-expired session rows and sign-in steps (housekeeping; safe to call any time). */
export async function purgeExpiredSessions(): Promise<number> {
  const cutoff = new Date(Date.now() - 30 * 24 * 3_600_000);
  const [sessions] = await Promise.all([
    db.adminSession.deleteMany({ where: { OR: [{ expiresAt: { lt: cutoff } }, { revokedAt: { lt: cutoff } }] } }),
    db.adminLoginStep.deleteMany({ where: { expiresAt: { lt: new Date(Date.now() - DAY_SECONDS * 1000) } } }),
  ]);
  return sessions.count;
}
