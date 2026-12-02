import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ServiceContext } from "@/lib/api/handler";
import { base32Decode, totpCode, totpStep } from "@/lib/auth/totp";
import { db } from "@/lib/db";
import { type EmailTransport, type OutgoingEmail, setEmailTransportForTesting } from "@/lib/email/mailer";
import { BusinessRuleError } from "@/lib/errors";
import {
  authenticateAdmin,
  beginAdminLogin,
  changePassword,
  completeAdminTwoFactor,
  LOGIN_LIMITS,
  LoginRateLimitedError,
  redeemLoginTicket,
} from "@/modules/auth/auth.service";
import { hashPassword } from "@/modules/auth/password";
import {
  disableTwoFactor,
  enableTwoFactor,
  getTwoFactorStatus,
  regenerateRecoveryCodes,
  startTwoFactorSetup,
} from "@/modules/auth/two-factor.service";
import { dispatchDueEmails } from "@/modules/notifications/notifications.dispatcher";
import { listEmailMessages, previewEmailMessage, resendEmail } from "@/modules/notifications/notifications.service";
import { parseSecurityAlert } from "@/modules/security-alerts/security-alerts.rules";
import type { SecurityAlertKind } from "@/modules/security-alerts/security-alerts.types";

import { ensureSettings } from "../helpers/factories";

/** Records every email instead of sending it. */
class FakeTransport implements EmailTransport {
  sent: OutgoingEmail[] = [];
  async send(email: OutgoingEmail) {
    this.sent.push(email);
    return { messageId: `<alert-${this.sent.length}@example.test>` };
  }
  describe() {
    return { from: "Silk Corner <shop@example.test>", host: "smtp.example.test" };
  }
}

const EMAIL = "owner@example.com";
const PASSWORD = "Correct-horse-42!";
const CHROME =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const FROM = { ipAddress: "203.0.113.10", userAgent: CHROME, requestId: "test" };
/** A verified known-device id, as from the device cookie. */
const DEVICE = "AAAAAAAAAAAAAAAAAAAAAA";

let transport: FakeTransport;
let adminId = "";
let ctx: ServiceContext;

/**
 * Only Date is faked: 20 minutes into the next clock hour, so the once-an-hour alerts never straddle
 * an hour, and ahead of real time, so rows the database timestamps itself are never "in the future".
 */
function freezeMidHour() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((Math.floor(Date.now() / 3_600_000) + 1) * 3_600_000 + 20 * 60_000);
}

beforeEach(async () => {
  freezeMidHour();
  await ensureSettings({ shopName: "Silk Corner" });
  const admin = await db.admin.create({
    data: { email: EMAIL, name: "Owner", passwordHash: await hashPassword(PASSWORD) },
  });
  adminId = admin.id;
  ctx = { adminId, ...FROM };
  transport = new FakeTransport();
  setEmailTransportForTesting(transport);
});

afterEach(() => {
  setEmailTransportForTesting(null);
  vi.useRealTimers();
});

async function alerts(kind?: SecurityAlertKind) {
  const rows = await db.emailMessage.findMany({ where: { type: "SECURITY_ALERT" }, orderBy: { createdAt: "asc" } });
  return rows
    .map((row) => ({ ...row, alert: parseSecurityAlert(row.payload)! }))
    .filter((row) => !kind || row.alert.kind === kind);
}

/** Sends the queued emails (made due first: they were queued at the faked, later time). */
async function sendQueued() {
  await db.emailMessage.updateMany({ where: { status: "PENDING" }, data: { nextAttemptAt: new Date(0) } });
  await dispatchDueEmails();
}

function signIn(deviceId?: string) {
  return authenticateAdmin({ email: EMAIL, password: PASSWORD, ...FROM, deviceId });
}

async function codeStep(code: string) {
  const started = await beginAdminLogin({ email: EMAIL, password: PASSWORD, ...FROM, deviceId: DEVICE });
  if (started.status !== "two_factor") throw new Error("expected the code step");
  return completeAdminTwoFactor({ challenge: started.challenge, code, ...FROM });
}

describe("security alerts", () => {
  it("emails the owner about a sign-in from a new browser, and not from a known one", async () => {
    const session = await signIn();
    await signIn(DEVICE);

    const rows = await alerts();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      toEmail: EMAIL,
      orderId: null,
      dedupeKey: `SECURITY_ALERT:NEW_DEVICE_SIGN_IN:${session.sessionId}`,
    });
    expect(rows[0]!.alert).toMatchObject({
      kind: "NEW_DEVICE_SIGN_IN",
      method: "PASSWORD",
      ip: "203.0.113.10",
      device: "Chrome on Windows",
    });

    await sendQueued();
    expect(transport.sent).toHaveLength(1);
    expect(transport.sent[0]).toMatchObject({ to: EMAIL, subject: "New sign-in to the Silk Corner admin" });
    expect(transport.sent[0]!.text).toContain("Signed in with: Password only");
    expect(transport.sent[0]!.replyTo).toBeNull();
    expect((await alerts())[0]!.status).toBe("SENT");
  });

  it("queues nothing while email is not set up", async () => {
    setEmailTransportForTesting(null);
    await signIn();
    await changePassword(adminId, { currentPassword: PASSWORD, newPassword: "Another-horse-43!" }, ctx);
    expect(await alerts()).toHaveLength(0);
    expect((await getTwoFactorStatus(adminId)).alertsTo).toBeNull();
  });

  it("reports a password change only when it was saved", async () => {
    await expect(
      changePassword(adminId, { currentPassword: "wrong-password-1", newPassword: "Another-horse-43!" }, ctx),
    ).rejects.toThrow();
    expect(await alerts("PASSWORD_CHANGED")).toHaveLength(0);
    await changePassword(adminId, { currentPassword: PASSWORD, newPassword: "Another-horse-43!" }, ctx);
    expect(await alerts("PASSWORD_CHANGED")).toHaveLength(1);
  });

  it("sends one email an hour when the sign-in limit is reached, however often it is hit", async () => {
    for (let attempt = 0; attempt < LOGIN_LIMITS.perIp + 3; attempt += 1) {
      await authenticateAdmin({ email: EMAIL, password: "wrong-password-1", ...FROM }).catch(() => undefined);
    }
    await expect(signIn()).rejects.toBeInstanceOf(LoginRateLimitedError);
    const rows = await alerts("SIGN_IN_LIMIT_REACHED");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.alert).toMatchObject({ ip: "203.0.113.10", device: "Chrome on Windows" });
  });

  it("reports two-step changes, used recovery codes, and the right password with wrong codes", async () => {
    const setup = await startTwoFactorSetup(adminId, { password: PASSWORD }, ctx);
    const secret = base32Decode(setup.secret);
    const { recoveryCodes } = await enableTwoFactor(adminId, undefined, { code: totpCode(secret, totpStep()) }, ctx);
    expect(await alerts("TWO_FACTOR_ENABLED")).toHaveLength(1);
    expect((await getTwoFactorStatus(adminId)).alertsTo).toBe(EMAIL);

    // The right password and a wrong code, three times: one email.
    const accepted = new Set([-1, 0, 1].map((offset) => totpCode(secret, totpStep() + offset)));
    const wrong = ["000000", "111111", "222222"].find((code) => !accepted.has(code))!;
    for (let attempt = 0; attempt < 3; attempt += 1) await codeStep(wrong).catch(() => undefined);
    expect(await alerts("TWO_FACTOR_FAILED")).toHaveLength(1);

    // A recovery code at sign-in from a known browser: a recovery-code email, no new-browser email.
    const { ticket } = await codeStep(recoveryCodes[0]!);
    await redeemLoginTicket({ ticket, ...FROM });
    expect((await alerts("RECOVERY_CODE_USED"))[0]!.alert).toMatchObject({ where: "sign-in", recoveryCodesLeft: 9 });
    expect(await alerts("NEW_DEVICE_SIGN_IN")).toHaveLength(0);

    const { recoveryCodes: fresh } = await regenerateRecoveryCodes(adminId, { code: recoveryCodes[1]! }, ctx);
    expect(await alerts("RECOVERY_CODES_REGENERATED")).toHaveLength(1);
    await disableTwoFactor(adminId, undefined, { password: PASSWORD, code: fresh[0]! }, ctx);
    expect(await alerts("TWO_FACTOR_DISABLED")).toHaveLength(1);
    expect((await alerts("RECOVERY_CODE_USED")).map((row) => row.alert.where)).toEqual([
      "sign-in",
      "settings",
      "settings",
    ]);

    await sendQueued();
    const subjects = transport.sent.map((email) => email.subject);
    expect(subjects).toContain("Two-step sign-in is now on for the Silk Corner admin");
    expect(subjects).toContain("Someone entered your Silk Corner admin password");
    expect(subjects).toContain("New recovery codes for the Silk Corner admin");
    expect(subjects).toContain("Two-step sign-in was turned off for the Silk Corner admin");
    expect(transport.sent.every((email) => email.to === EMAIL)).toBe(true);
  });

  it("lists alerts in the email log, previews them, and never sends them again", async () => {
    await signIn();
    await sendQueued();
    const page = await listEmailMessages({ page: 1, pageSize: 20, search: undefined, type: "SECURITY_ALERT" });
    expect(page.data).toHaveLength(1);
    const [row] = page.data;
    expect((await previewEmailMessage(row!.id)).subject).toBe("New sign-in to the Silk Corner admin");
    await expect(resendEmail(row!.id, {}, ctx)).rejects.toBeInstanceOf(BusinessRuleError);
  });
});
