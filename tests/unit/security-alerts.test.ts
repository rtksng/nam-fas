import { describe, expect, it } from "vitest";

import { type EmailShop, renderCustomerEmail } from "@/modules/notifications/notifications.templates";
import {
  describeDevice,
  parseSecurityAlert,
  securityAlertDedupeKey,
} from "@/modules/security-alerts/security-alerts.rules";
import { SECURITY_ALERT_KINDS, type SecurityAlert } from "@/modules/security-alerts/security-alerts.types";

const SHOP: EmailShop = {
  name: "Silk Corner",
  logoUrl: null,
  email: "hello@silkcorner.in",
  phone: "+91 98111 11111",
  whatsapp: null,
  address: "12 Silk Street, Bengaluru",
};

function alert(overrides: Partial<SecurityAlert> = {}): SecurityAlert {
  return {
    kind: "NEW_DEVICE_SIGN_IN",
    at: "2026-11-27T10:15:00.000Z",
    ip: "203.0.113.24",
    device: "Chrome on Windows",
    method: "TOTP",
    recoveryCodesLeft: null,
    where: null,
    orderNumber: null,
    amount: null,
    problem: null,
    detail: null,
    day: null,
    count: null,
    lines: null,
    ...overrides,
  };
}

function render(securityAlert: SecurityAlert) {
  return renderCustomerEmail({
    type: "SECURITY_ALERT",
    shop: SHOP,
    timeZone: "Asia/Kolkata",
    order: null,
    securityAlert,
  });
}

describe("describeDevice", () => {
  it("names common browsers and systems in plain words", () => {
    const cases: [string, string][] = [
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Chrome on Windows",
      ],
      [
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
        "Edge on Windows",
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
        "Safari on iPhone",
      ],
      [
        "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.73 Mobile/15E148 Safari/604.1",
        "Chrome on iPhone",
      ],
      [
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
        "Chrome on Android",
      ],
      [
        "Mozilla/5.0 (Linux; Android 14; SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/26.0 Chrome/122.0.0.0 Mobile Safari/537.36",
        "Samsung Internet on Android",
      ],
      ["Mozilla/5.0 (Macintosh; Intel Mac OS X 14.1; rv:132.0) Gecko/20100101 Firefox/132.0", "Firefox on Mac"],
      ["Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0", "Firefox on Linux"],
    ];
    for (const [userAgent, expected] of cases) expect(describeDevice(userAgent), userAgent).toBe(expected);
  });

  it("says nothing it cannot recognise", () => {
    expect(describeDevice("curl/8.5.0")).toBeNull();
    expect(describeDevice("")).toBeNull();
    expect(describeDevice(undefined)).toBeNull();
    expect(describeDevice("SomeBot (Windows)")).toBe("A browser on Windows");
  });
});

describe("security alert keys and payloads", () => {
  it("sends the alerts strangers can repeat at most once per clock hour", () => {
    const at = new Date("2026-11-27T10:05:00Z");
    const sameHour = new Date("2026-11-27T10:55:00Z");
    const nextHour = new Date("2026-11-27T11:01:00Z");
    expect(securityAlertDedupeKey("TWO_FACTOR_FAILED", "a", at)).toBe(
      securityAlertDedupeKey("TWO_FACTOR_FAILED", "b", sameHour),
    );
    expect(securityAlertDedupeKey("TWO_FACTOR_FAILED", "a", at)).not.toBe(
      securityAlertDedupeKey("TWO_FACTOR_FAILED", "a", nextHour),
    );
    expect(securityAlertDedupeKey("SIGN_IN_LIMIT_REACHED", "a", at)).not.toBe(
      securityAlertDedupeKey("TWO_FACTOR_FAILED", "a", at),
    );
    expect(securityAlertDedupeKey("PASSWORD_CHANGED", "a", at)).not.toBe(
      securityAlertDedupeKey("PASSWORD_CHANGED", "b", sameHour),
    );
  });

  it("reads a stored payload field by field and drops anything unexpected", () => {
    expect(parseSecurityAlert(alert())).toEqual(alert());
    expect(parseSecurityAlert({ ...alert(), kind: "SOMETHING_ELSE" })).toBeNull();
    expect(parseSecurityAlert("not an object")).toBeNull();
    expect(
      parseSecurityAlert({
        kind: "RECOVERY_CODE_USED",
        at: "yesterday",
        ip: "x".repeat(200),
        device: 42,
        method: "MAGIC",
        recoveryCodesLeft: -1,
        where: "elsewhere",
      }),
    ).toEqual({
      kind: "RECOVERY_CODE_USED",
      at: new Date(0).toISOString(),
      ip: "x".repeat(64),
      device: null,
      method: null,
      recoveryCodesLeft: null,
      where: null,
      orderNumber: null,
      amount: null,
      problem: null,
      detail: null,
      day: null,
      count: null,
      lines: null,
    });
  });
});

describe("security alert emails", () => {
  it("renders every kind, to the owner, with the details and no 'contact us' line", () => {
    for (const kind of SECURITY_ALERT_KINDS) {
      const email = render(alert({ kind, recoveryCodesLeft: kind === "RECOVERY_CODE_USED" ? 7 : null }));
      expect(email.subject, kind).toContain("Silk Corner admin");
      expect(email.html, kind).toContain("27 Nov 2026");
      expect(email.html, kind).toContain("you are the administrator of Silk Corner");
      expect(email.html, kind).not.toContain("Questions? Reply");
      expect(email.text, kind).not.toContain("Questions? Reply");
      expect(email.text, kind).toContain("IP address: 203.0.113.24");
      expect(email.html, kind).not.toMatch(/<a\s/);
    }
  });

  it("says how a new browser signed in, in the shop's time zone", () => {
    const email = render(alert());
    expect(email.subject).toBe("New sign-in to the Silk Corner admin");
    expect(email.text).toContain("Signed in with: Password and app code");
    expect(email.text).toContain("Browser: Chrome on Windows");
    expect(email.text).toContain("27 Nov 2026, 3:45");
  });

  it("warns when few recovery codes are left", () => {
    const email = render(alert({ kind: "RECOVERY_CODE_USED", recoveryCodesLeft: 2, where: "sign-in" }));
    expect(email.text).toContain("Recovery codes left: 2");
    expect(email.text).toContain("Only 2 recovery codes left");
  });

  it("escapes whatever the browser claimed to be", () => {
    const email = render(alert({ device: '<img src=x onerror="alert(1)">', ip: "<b>1.2.3.4</b>" }));
    expect(email.html).not.toContain("<img src=x");
    expect(email.html).toContain("&lt;img src=x");
    expect(email.html).not.toContain("<b>1.2.3.4</b>");
  });
});
