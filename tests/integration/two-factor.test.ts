import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resetEnvCache } from "@/config/env";
import type { ServiceContext } from "@/lib/api/handler";
import { base32Decode, totpCode, totpStep } from "@/lib/auth/totp";
import { db } from "@/lib/db";
import { BusinessRuleError, RateLimitError, ValidationError } from "@/lib/errors";
import {
  authenticateAdmin,
  beginAdminLogin,
  cancelLoginChallenge,
  changePassword,
  completeAdminTwoFactor,
  InvalidCredentialsError,
  InvalidTwoFactorCodeError,
  isLoginChallengePending,
  LoginChallengeExpiredError,
  redeemLoginTicket,
  TWO_FACTOR_LIMITS,
  TwoFactorRateLimitedError,
  TwoFactorRequiredError,
  validateAdminSession,
} from "@/modules/auth/auth.service";
import { hashPassword } from "@/modules/auth/password";
import {
  disableTwoFactor,
  enableTwoFactor,
  getTwoFactorStatus,
  regenerateRecoveryCodes,
  startTwoFactorSetup,
} from "@/modules/auth/two-factor.service";

vi.mock("@/lib/auth/current-admin", () => ({ getCurrentAdmin: vi.fn(), requireAdminPage: vi.fn() }));

const { getCurrentAdmin } = await import("@/lib/auth/current-admin");
const statusRoute = await import("@/app/api/v1/auth/two-factor/route");
const setupRoute = await import("@/app/api/v1/auth/two-factor/setup/route");
const enableRoute = await import("@/app/api/v1/auth/two-factor/enable/route");

const EMAIL = "owner@example.com";
const PASSWORD = "Correct-horse-42!";
const FROM = { ipAddress: "203.0.113.10", requestId: "test" };
/** A verified known-device id (22 base64url characters, as in the device cookie). */
const DEVICE = "AAAAAAAAAAAAAAAAAAAAAA";

/**
 * Only Date is faked (Prisma's and pg's timers stay real): app codes depend on the clock. The clock
 * starts a little ahead of real time, so rows timestamped by the database are never "in the future".
 */
let clock = 0;
function setClock(ms: number) {
  clock = ms;
  vi.setSystemTime(ms);
}
function nextTimeStep() {
  setClock(clock + 30_000);
}

let adminId = "";
let ctx: ServiceContext;

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const realNow = Date.now();
  setClock((Math.floor(realNow / 30_000) + 3) * 30_000 + 5_000);
  const admin = await db.admin.create({
    data: { email: EMAIL, name: "Owner", passwordHash: await hashPassword(PASSWORD) },
  });
  adminId = admin.id;
  ctx = { adminId, ...FROM };
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.ADMIN_TOTP_KEY;
  resetEnvCache();
});

function currentCode(secret: Buffer): string {
  return totpCode(secret, totpStep());
}

/** A 6-digit code that is none of the codes accepted right now (current step and one either side). */
function wrongCode(secret: Buffer): string {
  const accepted = new Set([-1, 0, 1].map((offset) => totpCode(secret, totpStep() + offset)));
  for (let value = 0; ; value += 1) {
    const candidate = String(value).padStart(6, "0");
    if (!accepted.has(candidate)) return candidate;
  }
}

async function signInWithPassword() {
  return authenticateAdmin({ email: EMAIL, password: PASSWORD, ...FROM });
}

/** Turns two-step sign-in on through the service, as the Settings dialog does. */
async function turnOn(currentSessionId?: string): Promise<{ secret: Buffer; recoveryCodes: string[] }> {
  const setup = await startTwoFactorSetup(adminId, { password: PASSWORD }, ctx);
  const secret = base32Decode(setup.secret);
  const { recoveryCodes } = await enableTwoFactor(adminId, currentSessionId, { code: currentCode(secret) }, ctx);
  // The code just used can never be used again: sign-ins below use the next time step.
  nextTimeStep();
  return { secret, recoveryCodes };
}

async function passwordStep(deviceId?: string): Promise<string> {
  const started = await beginAdminLogin({ email: EMAIL, password: PASSWORD, ...FROM, deviceId });
  if (started.status !== "two_factor") throw new Error("expected the code step");
  return started.challenge;
}

function codeStep(challenge: string, code: string) {
  return completeAdminTwoFactor({ challenge, code, ...FROM });
}

async function countRows(action: string): Promise<number> {
  return db.auditLog.count({ where: { action } });
}

describe("turning two-step sign-in on", () => {
  it("needs the password and a first code, keeps only sealed and hashed secrets, and signs out other devices", async () => {
    const current = await signInWithPassword();
    const other = await signInWithPassword();

    await expect(startTwoFactorSetup(adminId, { password: "wrong-password-1" }, ctx)).rejects.toMatchObject({
      details: { issues: [{ path: "password" }] },
    });
    const setup = await startTwoFactorSetup(adminId, { password: PASSWORD }, ctx);
    expect(setup.secret).toMatch(/^([A-Z2-7]{4} ){7}[A-Z2-7]{4}$/);
    expect(setup.uri).toContain(`secret=${setup.secret.replace(/ /g, "")}`);
    const secret = base32Decode(setup.secret);

    const pending = await db.admin.findUniqueOrThrow({ where: { id: adminId } });
    expect(pending.totpEnabledAt).toBeNull();
    expect(pending.totpPendingSecret).toMatch(/^v1\./);
    expect(pending.totpPendingSecret).not.toContain(setup.secret.replace(/ /g, ""));

    await expect(enableTwoFactor(adminId, current.sessionId, { code: wrongCode(secret) }, ctx)).rejects.toBeInstanceOf(
      ValidationError,
    );
    const { recoveryCodes } = await enableTwoFactor(adminId, current.sessionId, { code: currentCode(secret) }, ctx);
    expect(recoveryCodes).toHaveLength(10);

    const admin = await db.admin.findUniqueOrThrow({ where: { id: adminId }, include: { recoveryCodes: true } });
    expect(admin.totpEnabledAt).not.toBeNull();
    expect(admin.totpSecret).toBe(pending.totpPendingSecret);
    expect(admin.totpPendingSecret).toBeNull();
    expect(admin.totpLastStep).toBe(totpStep());
    expect(admin.recoveryCodes).toHaveLength(10);
    const storedHashes = admin.recoveryCodes.map((row) => row.codeHash);
    for (const code of recoveryCodes) expect(storedHashes.join()).not.toContain(code.replace(/-/g, "").toLowerCase());

    expect(await validateAdminSession(current.sessionId, current.sessionVersion, adminId)).toBe(true);
    expect(await validateAdminSession(other.sessionId, other.sessionVersion, adminId)).toBe(false);
    expect(await countRows("auth.two_factor_enabled")).toBe(1);
    expect(await getTwoFactorStatus(adminId)).toMatchObject({ enabled: true, recoveryCodesLeft: 10 });
  });

  it("lets a set-up expire after 15 minutes and refuses a second set-up while it is on", async () => {
    const setup = await startTwoFactorSetup(adminId, { password: PASSWORD }, ctx);
    setClock(clock + 15 * 60_000 + 1_000);
    const secret = base32Decode(setup.secret);
    await expect(enableTwoFactor(adminId, undefined, { code: currentCode(secret) }, ctx)).rejects.toBeInstanceOf(
      BusinessRuleError,
    );

    await turnOn();
    await expect(startTwoFactorSetup(adminId, { password: PASSWORD }, ctx)).rejects.toBeInstanceOf(BusinessRuleError);
  });
});

describe("signing in with two-step sign-in", () => {
  it("asks for the app code after the password and turns a single-use ticket into a session", async () => {
    const { secret } = await turnOn();
    await expect(signInWithPassword()).rejects.toBeInstanceOf(TwoFactorRequiredError);

    const challenge = await passwordStep();
    expect(await isLoginChallengePending(challenge)).toBe(true);
    const { ticket, method } = await codeStep(challenge, currentCode(secret));
    expect(method).toBe("TOTP");
    expect(await isLoginChallengePending(challenge)).toBe(false);
    await expect(codeStep(challenge, currentCode(secret))).rejects.toBeInstanceOf(LoginChallengeExpiredError);

    const session = await redeemLoginTicket({ ticket, ...FROM });
    expect(await validateAdminSession(session.sessionId, session.sessionVersion, adminId)).toBe(true);
    await expect(redeemLoginTicket({ ticket, ...FROM })).rejects.toBeInstanceOf(InvalidCredentialsError);
    const login = await db.auditLog.findFirstOrThrow({ where: { action: "auth.login" } });
    expect(login.changes).toEqual({ method: "TOTP" });
    // Only hashes of the step tokens are stored.
    const steps = await db.adminLoginStep.findMany();
    for (const step of steps) expect([challenge, ticket]).not.toContain(step.tokenHash);
  });

  it("never accepts an app code twice or an older one, even from two requests at once", async () => {
    const { secret } = await turnOn();
    const code = currentCode(secret);
    const first = await passwordStep();
    await codeStep(first, code);
    await expect(codeStep(await passwordStep(), code)).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
    await expect(codeStep(await passwordStep(), totpCode(secret, totpStep() - 1))).rejects.toBeInstanceOf(
      InvalidTwoFactorCodeError,
    );

    nextTimeStep();
    const fresh = currentCode(secret);
    const [a, b] = [await passwordStep(), await passwordStep()];
    const results = await Promise.allSettled([codeStep(a, fresh), codeStep(b, fresh)]);
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(await countRows("auth.two_factor_failed")).toBe(3);
  });

  it("accepts each recovery code once", async () => {
    const { recoveryCodes } = await turnOn();
    const code = recoveryCodes[3]!;
    const { method } = await codeStep(await passwordStep(), code.toLowerCase().replace(/-/g, " "));
    expect(method).toBe("RECOVERY_CODE");
    await expect(codeStep(await passwordStep(), code)).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
    expect(await getTwoFactorStatus(adminId)).toMatchObject({ recoveryCodesLeft: 9 });
    const used = await db.auditLog.findFirstOrThrow({ where: { action: "auth.recovery_code_used" } });
    expect(used.summary).toContain("9 left");
  });

  it("ends a sign-in after 5 wrong codes, and after 5 minutes", async () => {
    const { secret } = await turnOn();
    const right = currentCode(secret);
    const wrong = wrongCode(secret);
    const challenge = await passwordStep(DEVICE);
    const left: number[] = [];
    for (let attempt = 1; attempt < TWO_FACTOR_LIMITS.attemptsPerChallenge; attempt += 1) {
      const error = await codeStep(challenge, wrong).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(InvalidTwoFactorCodeError);
      left.push((error as InvalidTwoFactorCodeError).attemptsLeft);
    }
    expect(left).toEqual([4, 3, 2, 1]);
    await expect(codeStep(challenge, wrong)).rejects.toThrow(/Too many wrong codes/);
    await expect(codeStep(challenge, right)).rejects.toBeInstanceOf(LoginChallengeExpiredError);

    const late = await passwordStep(DEVICE);
    setClock(clock + TWO_FACTOR_LIMITS.challengeSeconds * 1000 + 1_000);
    await expect(codeStep(late, currentCode(secret))).rejects.toBeInstanceOf(LoginChallengeExpiredError);
  });

  it("limits wrong app codes across sign-ins, with a separate counter for a known device", async () => {
    const { secret } = await turnOn();
    const right = currentCode(secret);
    const wrong = wrongCode(secret);
    for (let attempt = 0; attempt < TWO_FACTOR_LIMITS.appCodesPerWindow; attempt += 1) {
      await expect(codeStep(await passwordStep(), wrong)).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
    }
    await expect(codeStep(await passwordStep(), right)).rejects.toBeInstanceOf(TwoFactorRateLimitedError);
    // The owner's usual browser keeps working while a stranger with the password is locked out.
    await expect(codeStep(await passwordStep(DEVICE), right)).resolves.toMatchObject({ method: "TOTP" });
    // Recovery codes have their own limit.
    nextTimeStep();
    const { recoveryCodes } = await turnOffAndOn(secret);
    await expect(codeStep(await passwordStep(), recoveryCodes[0]!)).resolves.toMatchObject({
      method: "RECOVERY_CODE",
    });
  });

  it("never counts tries from someone without the password", async () => {
    await turnOn();
    const bogus = "B".repeat(43);
    await expect(codeStep(bogus, "123456")).rejects.toBeInstanceOf(LoginChallengeExpiredError);
    await expect(codeStep("not-a-token", "123456")).rejects.toBeInstanceOf(LoginChallengeExpiredError);
    expect(await db.rateLimitBucket.count({ where: { key: { startsWith: "2fa:" } } })).toBe(0);
    // Input that is no code at all is refused before anything is counted.
    const challenge = await passwordStep();
    await expect(codeStep(challenge, "hello")).rejects.toBeInstanceOf(ValidationError);
    expect((await db.adminLoginStep.findFirstOrThrow({ where: { kind: "SECOND_FACTOR" } })).attempts).toBe(0);
  });

  it("refuses a password-only ticket once two-step sign-in is on, and steps from before a password change", async () => {
    const started = await beginAdminLogin({ email: EMAIL, password: PASSWORD, ...FROM });
    if (started.status !== "ticket") throw new Error("expected a ticket");
    // Turned on in the moment between the checks and the session (simulated directly).
    await db.admin.update({ where: { id: adminId }, data: { totpSecret: "v1.x.y.z", totpEnabledAt: new Date() } });
    await expect(redeemLoginTicket({ ticket: started.ticket, ...FROM })).rejects.toBeInstanceOf(
      InvalidCredentialsError,
    );
    await db.admin.update({ where: { id: adminId }, data: { totpSecret: null, totpEnabledAt: null } });

    const { secret } = await turnOn();
    const challenge = await passwordStep();
    // The password was reset on the server (admin:init --reset-password) while the code step waited.
    await db.admin.update({ where: { id: adminId }, data: { passwordChangedAt: new Date(clock + 1) } });
    setClock(clock + 2);
    await expect(codeStep(challenge, currentCode(secret))).rejects.toBeInstanceOf(LoginChallengeExpiredError);
  });

  it("forgets a half-done sign-in on 'Start again' and on a password change", async () => {
    const { secret } = await turnOn();
    const challenge = await passwordStep();
    await cancelLoginChallenge(challenge);
    expect(await isLoginChallengePending(challenge)).toBe(false);
    await expect(codeStep(challenge, currentCode(secret))).rejects.toBeInstanceOf(LoginChallengeExpiredError);

    const waiting = await passwordStep();
    await changePassword(adminId, { currentPassword: PASSWORD, newPassword: "Another-horse-43!" }, ctx);
    expect(await isLoginChallengePending(waiting)).toBe(false);
  });

  it("keeps recovery codes working when ADMIN_TOTP_KEY was changed (app codes then fail)", async () => {
    process.env.ADMIN_TOTP_KEY = Buffer.alloc(32, 1).toString("base64url");
    resetEnvCache();
    const { secret, recoveryCodes } = await turnOn();
    process.env.ADMIN_TOTP_KEY = Buffer.alloc(32, 2).toString("base64url");
    resetEnvCache();
    await expect(codeStep(await passwordStep(), currentCode(secret))).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
    await expect(codeStep(await passwordStep(), recoveryCodes[0]!)).resolves.toMatchObject({
      method: "RECOVERY_CODE",
    });
  });
});

/** Turns two-step sign-in off and on again (fresh secret, fresh recovery codes, fresh limits per kind). */
async function turnOffAndOn(secret: Buffer) {
  await disableTwoFactor(adminId, undefined, { password: PASSWORD, code: currentCode(secret) }, ctx);
  return turnOn();
}

describe("turning it off and new recovery codes", () => {
  it("turns off with the password and a code, signs out other devices and drops the recovery codes", async () => {
    const current = await signInWithPassword();
    const { secret, recoveryCodes } = await turnOn(current.sessionId);
    const other = await redeemLoginTicket({
      ticket: (await codeStep(await passwordStep(), currentCode(secret))).ticket,
      ...FROM,
    });
    nextTimeStep();

    await expect(
      disableTwoFactor(adminId, current.sessionId, { password: "wrong-password-1", code: currentCode(secret) }, ctx),
    ).rejects.toMatchObject({ details: { issues: [{ path: "password" }] } });
    await expect(
      disableTwoFactor(adminId, current.sessionId, { password: PASSWORD, code: wrongCode(secret) }, ctx),
    ).rejects.toMatchObject({ details: { issues: [{ path: "code" }] } });
    await disableTwoFactor(adminId, current.sessionId, { password: PASSWORD, code: recoveryCodes[0]! }, ctx);

    const admin = await db.admin.findUniqueOrThrow({ where: { id: adminId } });
    expect(admin.totpSecret).toBeNull();
    expect(admin.totpEnabledAt).toBeNull();
    expect(await db.adminRecoveryCode.count()).toBe(0);
    expect(await validateAdminSession(current.sessionId, current.sessionVersion, adminId)).toBe(true);
    expect(await validateAdminSession(other.sessionId, other.sessionVersion, adminId)).toBe(false);
    await expect(signInWithPassword()).resolves.toMatchObject({ id: adminId });
    expect(await countRows("auth.two_factor_disabled")).toBe(1);
  });

  it("makes new recovery codes after a code; the old ones stop working", async () => {
    const { secret, recoveryCodes } = await turnOn();
    await expect(regenerateRecoveryCodes(adminId, { code: "12345" }, ctx)).rejects.toBeInstanceOf(ValidationError);
    const { recoveryCodes: fresh } = await regenerateRecoveryCodes(adminId, { code: currentCode(secret) }, ctx);
    expect(fresh).toHaveLength(10);
    expect(fresh).not.toContain(recoveryCodes[0]);
    await expect(codeStep(await passwordStep(), recoveryCodes[1]!)).rejects.toBeInstanceOf(InvalidTwoFactorCodeError);
    await expect(codeStep(await passwordStep(), fresh[1]!)).resolves.toMatchObject({ method: "RECOVERY_CODE" });
    expect(await countRows("auth.recovery_codes_regenerated")).toBe(1);
  });

  it("limits wrong codes on the Settings screen", async () => {
    const { secret } = await turnOn();
    const wrong = wrongCode(secret);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(regenerateRecoveryCodes(adminId, { code: wrong }, ctx)).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(regenerateRecoveryCodes(adminId, { code: currentCode(secret) }, ctx)).rejects.toBeInstanceOf(
      RateLimitError,
    );
  });
});

describe("two-step sign-in routes", () => {
  const context = { params: Promise.resolve({}) };
  const post = (path: string, body: unknown) =>
    new NextRequest(`http://localhost:3000/api/v1/auth/two-factor${path}`, {
      method: "POST",
      headers: { origin: "http://localhost:3000", "content-type": "application/json" },
      body: JSON.stringify(body),
    });

  it("turns it on through the API and keeps the current session", async () => {
    const current = await signInWithPassword();
    vi.mocked(getCurrentAdmin).mockResolvedValue({
      id: adminId,
      name: "Owner",
      email: EMAIL,
      sessionId: current.sessionId,
    });

    const status = await statusRoute.GET(new NextRequest("http://localhost:3000/api/v1/auth/two-factor"), context);
    expect(((await status.json()) as { data: { enabled: boolean } }).data.enabled).toBe(false);

    const setup = await setupRoute.POST(post("/setup", { password: PASSWORD }), context);
    expect(setup.status).toBe(200);
    expect(setup.headers.get("cache-control")).toBe("no-store");
    const { data } = (await setup.json()) as { data: { secret: string; uri: string } };
    expect(data.uri).toMatch(/^otpauth:\/\/totp\//);

    const badCode = await enableRoute.POST(post("/enable", { code: "abc" }), context);
    expect(badCode.status).toBe(400);
    const enabled = await enableRoute.POST(post("/enable", { code: currentCode(base32Decode(data.secret)) }), context);
    expect(enabled.status).toBe(200);
    expect(((await enabled.json()) as { data: { recoveryCodes: string[] } }).data.recoveryCodes).toHaveLength(10);
    expect(await validateAdminSession(current.sessionId, current.sessionVersion, adminId)).toBe(true);

    const crossSite = await setupRoute.POST(
      new NextRequest("http://localhost:3000/api/v1/auth/two-factor/setup", {
        method: "POST",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ password: PASSWORD }),
      }),
      context,
    );
    expect(crossSite.status).toBe(403);
  });
});
