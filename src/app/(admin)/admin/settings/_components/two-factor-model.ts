/**
 * Two-step sign-in on the Settings page: API shapes and small pure helpers (client-safe, unit tested).
 */
import { fieldErrorsFromApiError, getErrorMessage } from "@/lib/http/client";

export interface TwoFactorStatusDto {
  enabled: boolean;
  enabledAt: string | null;
  recoveryCodesLeft: number;
  recoveryCodesTotal: number;
  /** Where security alerts are emailed, or null while email is not set up. */
  alertsTo: string | null;
}

export interface TwoFactorSetupDto {
  /** The key to type into the app instead of scanning, in groups of four. */
  secret: string;
  /** The otpauth:// address shown as a QR code. */
  uri: string;
  expiresAt: string;
}

export interface RecoveryCodesDto {
  recoveryCodes: string[];
}

/** When so few recovery codes are left, the card asks for new ones. */
export const LOW_RECOVERY_CODES = 3;

/** An API failure split into messages for the dialog's fields and one for the whole dialog. */
export interface DialogErrors {
  fields: Partial<Record<string, string>>;
  form: string | null;
}

export const NO_DIALOG_ERRORS: DialogErrors = { fields: {}, form: null };

export function dialogErrorsFrom(error: unknown, fieldNames: readonly string[]): DialogErrors {
  const fields: Partial<Record<string, string>> = {};
  const unmatched: string[] = [];
  for (const issue of fieldErrorsFromApiError(error)) {
    if (fieldNames.includes(issue.path)) fields[issue.path] ??= issue.message;
    else unmatched.push(issue.message);
  }
  if (Object.keys(fields).length > 0) return { fields, form: unmatched[0] ?? null };
  return { fields, form: getErrorMessage(error) };
}

/** What the person typed as an app code, without the spaces and dashes apps and people add. */
export function compactAppCode(value: string): string {
  return value.replace(/[\s-]/g, "");
}

export function isAppCode(value: string): boolean {
  return /^\d{6}$/.test(compactAppCode(value));
}

/** The text file the owner downloads with their recovery codes. */
export function recoveryCodesFileText(codes: readonly string[], shopName: string, createdAt: Date): string {
  return [
    `${shopName} admin: recovery codes for two-step sign-in`,
    `Made on ${createdAt.toISOString().slice(0, 10)}.`,
    "",
    "Each code works once, instead of a code from the authenticator app.",
    "Keep them somewhere safe, away from your phone (for example printed, or in a password manager).",
    "Making new codes in Settings stops these from working.",
    "",
    ...codes,
    "",
  ].join("\r\n");
}

export function recoveryCodesSummary(status: Pick<TwoFactorStatusDto, "recoveryCodesLeft" | "recoveryCodesTotal">): {
  text: string;
  tone: "ok" | "low" | "none";
} {
  const { recoveryCodesLeft: left, recoveryCodesTotal: total } = status;
  if (left === 0) {
    return {
      text: "No recovery codes left. Make new ones now, so you can still sign in without your phone.",
      tone: "none",
    };
  }
  if (left <= LOW_RECOVERY_CODES) {
    return { text: `Only ${left} of ${total} recovery codes left. Make new ones soon.`, tone: "low" };
  }
  return { text: `${left} of ${total} recovery codes left.`, tone: "ok" };
}
