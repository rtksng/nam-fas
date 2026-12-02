import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { db } from "@/lib/db";
import { RateLimitError, ValidationError } from "@/lib/errors";
import {
  authenticateAdmin,
  changePassword,
  InvalidCredentialsError,
  LOGIN_LIMITS,
  LoginRateLimitedError,
  revokeAdminSession,
  validateAdminSession,
} from "@/modules/auth/auth.service";
import { hashPassword } from "@/modules/auth/password";

vi.mock("@/lib/auth/current-admin", () => ({ getCurrentAdmin: vi.fn(), requireAdminPage: vi.fn() }));

const { getCurrentAdmin } = await import("@/lib/auth/current-admin");
const settingsRoute = await import("@/app/api/v1/settings/route");

const PASSWORD = "Correct-horse-42!";

async function createAdmin() {
  return db.admin.create({
    data: { email: "owner@example.com", name: "Owner", passwordHash: await hashPassword(PASSWORD) },
  });
}

function login(password: string, ipAddress = "203.0.113.10") {
  return authenticateAdmin({ email: "Owner@Example.com ", password, ipAddress, requestId: "test" });
}

describe("admin authentication", () => {
  beforeEach(async () => {
    await createAdmin();
  });

  it("signs in with valid credentials, creating a session and recording the login", async () => {
    const result = await login(PASSWORD);
    const session = await db.adminSession.findUniqueOrThrow({ where: { id: result.sessionId } });
    expect(session.revokedAt).toBeNull();
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now());
    const admin = await db.admin.findUniqueOrThrow({ where: { id: result.id } });
    expect(admin.lastLoginAt).not.toBeNull();
    expect(await db.auditLog.count({ where: { action: "auth.login" } })).toBe(1);
    expect(await validateAdminSession(result.sessionId, result.sessionVersion, result.id)).toBe(true);
  });

  it("rejects invalid credentials with a generic error", async () => {
    await expect(login("wrong-password")).rejects.toBeInstanceOf(InvalidCredentialsError);
    await expect(
      authenticateAdmin({ email: "nobody@example.com", password: PASSWORD, ipAddress: "203.0.113.10", requestId: "t" }),
    ).rejects.toBeInstanceOf(InvalidCredentialsError);
    expect(await db.auditLog.count({ where: { action: "auth.login_failed" } })).toBe(2);
    expect(await db.adminSession.count()).toBe(0);
  });

  it("rate limits repeated failures per IP, even for the correct password", async () => {
    for (let attempt = 0; attempt < LOGIN_LIMITS.perIp; attempt += 1) {
      await expect(login("wrong-password")).rejects.toBeInstanceOf(InvalidCredentialsError);
    }
    await expect(login(PASSWORD)).rejects.toBeInstanceOf(LoginRateLimitedError);
    // A different IP is not affected by the per-IP limit.
    await expect(login(PASSWORD, "198.51.100.7")).resolves.toMatchObject({ email: "owner@example.com" });
  });

  it("counts every attempt before checking the password, so parallel guesses cannot exceed the limit", async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => login("wrong-password")));
    const reasons = results.map((result) => (result.status === "rejected" ? result.reason : result.value));
    expect(reasons.filter((reason) => reason instanceof InvalidCredentialsError)).toHaveLength(LOGIN_LIMITS.perIp);
    expect(reasons.filter((reason) => reason instanceof LoginRateLimitedError)).toHaveLength(12 - LOGIN_LIMITS.perIp);
  });

  it("keeps a known device usable while strangers exhaust the account-wide limit", async () => {
    // 20 failures from four addresses use up the shared counter for unknown browsers.
    for (let ip = 1; ip <= LOGIN_LIMITS.perAccount / LOGIN_LIMITS.perIp; ip += 1) {
      for (let attempt = 0; attempt < LOGIN_LIMITS.perIp; attempt += 1) {
        await expect(login("wrong-password", `198.51.100.${ip}`)).rejects.toBeInstanceOf(InvalidCredentialsError);
      }
    }
    await expect(login(PASSWORD, "192.0.2.50")).rejects.toBeInstanceOf(LoginRateLimitedError);

    // The owner's usual browser (verified known-device cookie) has its own counter.
    await expect(
      authenticateAdmin({
        email: "owner@example.com",
        password: PASSWORD,
        ipAddress: "192.0.2.51",
        requestId: "test",
        deviceId: "known-device-1",
      }),
    ).resolves.toMatchObject({ email: "owner@example.com" });
  });

  it("gives a successful sign-in's attempt back to the shared counter", async () => {
    await expect(login("wrong-password")).rejects.toBeInstanceOf(InvalidCredentialsError);
    await login(PASSWORD, "198.51.100.20");
    const bucket = await db.rateLimitBucket.findFirst({ where: { key: "login:account" } });
    expect(bucket?.count).toBe(1);
  });

  it("invalidates revoked, expired and outdated sessions", async () => {
    const first = await login(PASSWORD);
    await revokeAdminSession(first.sessionId);
    expect(await validateAdminSession(first.sessionId, first.sessionVersion, first.id)).toBe(false);

    const second = await login(PASSWORD);
    await db.adminSession.update({ where: { id: second.sessionId }, data: { expiresAt: new Date(Date.now() - 1000) } });
    expect(await validateAdminSession(second.sessionId, second.sessionVersion, second.id)).toBe(false);

    const third = await login(PASSWORD);
    expect(await validateAdminSession(third.sessionId, third.sessionVersion + 1, third.id)).toBe(false);
    expect(await validateAdminSession(undefined, third.sessionVersion, third.id)).toBe(false);
  });

  it("signs the admin out 12 hours after signing in, however active (sign in once a working day)", async () => {
    const hour = 3_600_000;
    const session = await login(PASSWORD);
    // Used a minute ago and not yet expired by idleness, but signed in 11 hours ago: still fine.
    await db.adminSession.update({
      where: { id: session.sessionId },
      data: {
        createdAt: new Date(Date.now() - 11 * hour),
        lastSeenAt: new Date(Date.now() - 60_000),
        expiresAt: new Date(Date.now() + hour),
      },
    });
    expect(await validateAdminSession(session.sessionId, session.sessionVersion, session.id)).toBe(true);
    // Signed in 12 hours and a minute ago: over, even though it was used just now.
    await db.adminSession.update({
      where: { id: session.sessionId },
      data: { createdAt: new Date(Date.now() - 12 * hour - 60_000) },
    });
    expect(await validateAdminSession(session.sessionId, session.sessionVersion, session.id)).toBe(false);
  });

  it("changing the password revokes every session and bumps the session version", async () => {
    const sessionA = await login(PASSWORD);
    const sessionB = await login(PASSWORD, "198.51.100.8");
    const ctx = { adminId: sessionA.id, requestId: "test", ipAddress: "203.0.113.10" };

    await expect(
      changePassword(sessionA.id, { currentPassword: "nope", newPassword: "Another-pass-77!" }, ctx),
    ).rejects.toBeInstanceOf(ValidationError);
    await changePassword(sessionA.id, { currentPassword: PASSWORD, newPassword: "Another-pass-77!" }, ctx);

    expect(await validateAdminSession(sessionA.sessionId, sessionA.sessionVersion, sessionA.id)).toBe(false);
    expect(await validateAdminSession(sessionB.sessionId, sessionB.sessionVersion, sessionB.id)).toBe(false);
    await expect(login(PASSWORD, "198.51.100.9")).rejects.toBeInstanceOf(InvalidCredentialsError);
    const fresh = await login("Another-pass-77!", "198.51.100.10");
    expect(fresh.sessionVersion).toBe(sessionA.sessionVersion + 1);
    expect(await db.auditLog.count({ where: { action: "auth.password_changed" } })).toBe(1);
  });

  it("throttles repeated wrong current-password attempts", async () => {
    const session = await login(PASSWORD);
    const ctx = { adminId: session.id, requestId: "test" };
    for (let attempt = 0; attempt < 5; attempt += 1) {
      await expect(
        changePassword(session.id, { currentPassword: "nope", newPassword: "Another-pass-77!" }, ctx),
      ).rejects.toBeInstanceOf(ValidationError);
    }
    await expect(
      changePassword(session.id, { currentPassword: PASSWORD, newPassword: "Another-pass-77!" }, ctx),
    ).rejects.toBeInstanceOf(RateLimitError);
  });
});

describe("API protection", () => {
  const context = { params: Promise.resolve({}) };

  it("returns 401 for unauthenticated API access", async () => {
    vi.mocked(getCurrentAdmin).mockResolvedValue(null);
    const response = await settingsRoute.GET(new NextRequest("http://localhost:3000/api/v1/settings"), context);
    expect(response.status).toBe(401);
    const body = (await response.json()) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe("UNAUTHENTICATED");
    expect(body.error.requestId).toBeTruthy();
  });

  it("serves authenticated requests and rejects cross-origin writes", async () => {
    const admin = await createAdmin();
    vi.mocked(getCurrentAdmin).mockResolvedValue({ id: admin.id, name: admin.name, email: admin.email });

    const ok = await settingsRoute.GET(new NextRequest("http://localhost:3000/api/v1/settings"), context);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as { data: { currency: string } }).data.currency).toBe("INR");

    const crossOrigin = await settingsRoute.PATCH(
      new NextRequest("http://localhost:3000/api/v1/settings", {
        method: "PATCH",
        headers: { origin: "https://evil.example", "content-type": "application/json" },
        body: JSON.stringify({ shopName: "Hacked" }),
      }),
      context,
    );
    expect(crossOrigin.status).toBe(403);

    const sameOrigin = await settingsRoute.PATCH(
      new NextRequest("http://localhost:3000/api/v1/settings", {
        method: "PATCH",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ shopName: "Silk Corner" }),
      }),
      context,
    );
    expect(sameOrigin.status).toBe(200);
    expect(((await sameOrigin.json()) as { data: { shopName: string } }).data.shopName).toBe("Silk Corner");

    const invalid = await settingsRoute.PATCH(
      new NextRequest("http://localhost:3000/api/v1/settings", {
        method: "PATCH",
        headers: { origin: "http://localhost:3000", "content-type": "application/json" },
        body: JSON.stringify({ gstRegistered: true, gstin: "INVALID" }),
      }),
      context,
    );
    expect(invalid.status).toBe(400);
    const invalidBody = (await invalid.json()) as { error: { code: string; details: { issues: { path: string }[] } } };
    expect(invalidBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidBody.error.details.issues.some((issue) => issue.path === "gstin")).toBe(true);
  });
});
