/**
 * Pure helpers for security alerts (client-safe; unit-tested in tests/unit/security-alerts.test.ts).
 */
import {
  HOURLY_SECURITY_ALERTS,
  PAYMENT_PROBLEMS,
  SECURITY_ALERT_KINDS,
  type PaymentProblem,
  type SecurityAlert,
  type SecurityAlertKind,
  type SecurityAlertSignInMethod,
} from "./security-alerts.types";

const HOUR_MS = 3_600_000;

/**
 * The browser and system from a user agent, in plain words ("Chrome on Windows", "Safari on iPhone"),
 * or null when nothing is recognised. The order of the checks matters: Edge and Opera also say
 * "Chrome", Chrome also says "Safari", Android also says "Linux".
 */
export function describeDevice(userAgent: string | null | undefined): string | null {
  if (!userAgent) return null;
  const ua = userAgent.slice(0, 512);
  const browser = /Edg(e|A|iOS)?\//.test(ua)
    ? "Edge"
    : /OPR\/|Opera/.test(ua)
      ? "Opera"
      : /SamsungBrowser\//.test(ua)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(ua)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(ua)
            ? "Chrome"
            : /Safari\//.test(ua)
              ? "Safari"
              : null;
  const system = /iPhone/.test(ua)
    ? "iPhone"
    : /iPad/.test(ua)
      ? "iPad"
      : /Android/.test(ua)
        ? "Android"
        : /Windows/.test(ua)
          ? "Windows"
          : /CrOS/.test(ua)
            ? "Chromebook"
            : /Macintosh|Mac OS X/.test(ua)
              ? "Mac"
              : /Linux/.test(ua)
                ? "Linux"
                : null;
  if (browser && system) return `${browser} on ${system}`;
  if (browser) return browser;
  return system ? `A browser on ${system}` : null;
}

/** One email per event; the hourly kinds share one key per clock hour, so a flood sends one email. */
export function securityAlertDedupeKey(kind: SecurityAlertKind, eventId: string, now: Date): string {
  const id = HOURLY_SECURITY_ALERTS.includes(kind) ? `hour-${Math.floor(now.getTime() / HOUR_MS)}` : eventId;
  return `SECURITY_ALERT:${kind}:${id}`;
}

function text(value: unknown, max: number): string | null {
  return typeof value === "string" && value.trim() ? value.trim().slice(0, max) : null;
}

/** A stored alert payload, checked field by field (null when it is not a security alert). */
export function parseSecurityAlert(payload: unknown): SecurityAlert | null {
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const kind = record.kind;
  if (typeof kind !== "string" || !(SECURITY_ALERT_KINDS as readonly string[]).includes(kind)) return null;
  const at = text(record.at, 40);
  const method = record.method;
  const left = record.recoveryCodesLeft;
  const amount = record.amount;
  const problem = record.problem;
  return {
    kind: kind as SecurityAlertKind,
    at: at && !Number.isNaN(Date.parse(at)) ? at : new Date(0).toISOString(),
    ip: text(record.ip, 64),
    device: text(record.device, 80),
    method:
      method === "PASSWORD" || method === "TOTP" || method === "RECOVERY_CODE"
        ? (method satisfies SecurityAlertSignInMethod)
        : null,
    recoveryCodesLeft: typeof left === "number" && Number.isInteger(left) && left >= 0 ? left : null,
    where: record.where === "sign-in" || record.where === "settings" || record.where === "refund" ? record.where : null,
    orderNumber: text(record.orderNumber, 30),
    amount: typeof amount === "number" && Number.isSafeInteger(amount) && amount >= 0 ? amount : null,
    problem:
      typeof problem === "string" && (PAYMENT_PROBLEMS as readonly string[]).includes(problem)
        ? (problem as PaymentProblem)
        : null,
    detail: text(record.detail, 300),
    day: typeof record.day === "string" && /^\d{4}-\d{2}-\d{2}$/.test(record.day) ? record.day : null,
    count:
      typeof record.count === "number" && Number.isSafeInteger(record.count) && record.count >= 0 ? record.count : null,
    lines: Array.isArray(record.lines)
      ? record.lines
          .slice(0, 20)
          .map((line) => text(line, 300))
          .filter((line): line is string => line !== null)
      : null,
  };
}
