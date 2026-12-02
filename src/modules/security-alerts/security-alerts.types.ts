/**
 * Security alerts: emails to the shop owner (the admin's own email address) about sign-ins and
 * security changes, so a stranger's sign-in or a change the owner did not make is noticed within
 * minutes. Client-safe (no server imports).
 */

export const SECURITY_ALERT_KINDS = [
  "NEW_DEVICE_SIGN_IN",
  "TWO_FACTOR_FAILED",
  "SIGN_IN_LIMIT_REACHED",
  "PASSWORD_CHANGED",
  "PASSWORD_RESET_ON_SERVER",
  "TWO_FACTOR_ENABLED",
  "TWO_FACTOR_DISABLED",
  "TWO_FACTOR_RESET_ON_SERVER",
  "RECOVERY_CODE_USED",
  "RECOVERY_CODES_REGENERATED",
  /** A refund was sent through Razorpay from the admin (money left the shop's account). */
  "RAZORPAY_REFUND_STARTED",
  /** An online payment needs the owner: see PaymentProblem. */
  "PAYMENT_PROBLEM",
  /** The daily check found differences between Razorpay and the shop. */
  "RAZORPAY_RECONCILIATION",
  /** A website customer cancelled an order (an online payment is refunded automatically). */
  "ORDER_CANCELLED_BY_CUSTOMER",
  /** A website customer asked to return items: the owner accepts or declines it. */
  "RETURN_REQUESTED_BY_CUSTOMER",
  /** A website order's automatic invoice could not be issued. */
  "AUTO_INVOICE_FAILED",
  /** More sign-in code emails were asked for than the shop app ever lets through: some were held back. */
  "CODE_EMAILS_HELD",
] as const;

export type SecurityAlertKind = (typeof SECURITY_ALERT_KINDS)[number];

/** Alerts a stranger can cause over and over: at most one email per hour of each. */
export const HOURLY_SECURITY_ALERTS: readonly SecurityAlertKind[] = [
  "TWO_FACTOR_FAILED",
  "SIGN_IN_LIMIT_REACHED",
  "CODE_EMAILS_HELD",
];

export type SecurityAlertSignInMethod = "PASSWORD" | "TOTP" | "RECOVERY_CODE";

/** Where a recovery code was used. */
export type SecurityAlertPlace = "sign-in" | "settings" | "refund";

/** What went wrong with an online payment (PAYMENT_PROBLEM alerts). */
export const PAYMENT_PROBLEMS = [
  /** Money arrived that is more than the order's total: it could not be recorded. */
  "PAID_MORE_THAN_DUE",
  /** Money arrived for a cancelled or returned order. */
  "PAID_AFTER_CANCELLATION",
  /** A website order was paid after it was cancelled (not paid in time): refunded automatically. */
  "LATE_PAYMENT_REFUNDED",
  /** Razorpay could not send a refund. */
  "REFUND_FAILED",
  /** A message from Razorpay could not be handled, even after several tries. */
  "WEBHOOK_FAILED",
  /** The daily check with Razorpay could not run, even after trying for hours. */
  "RECONCILIATION_FAILED",
] as const;
export type PaymentProblem = (typeof PAYMENT_PROBLEMS)[number];

/** What an alert email says; kept in email_messages.payload. Never holds a secret. */
export interface SecurityAlert {
  kind: SecurityAlertKind;
  /** When it happened (ISO). */
  at: string;
  ip: string | null;
  /** The browser in plain words, e.g. "Chrome on Windows". */
  device: string | null;
  /** How a sign-in was proven (new-device sign-ins). */
  method: SecurityAlertSignInMethod | null;
  /** Unused recovery codes after one was used. */
  recoveryCodesLeft: number | null;
  /** Where a recovery code was used. */
  where: SecurityAlertPlace | null;
  /** Payment alerts: the order number. */
  orderNumber: string | null;
  /** Payment alerts: the amount, in paise. */
  amount: number | null;
  problem: PaymentProblem | null;
  /** Payment alerts: Razorpay's ids or reason, in plain words (never a secret or card details). */
  detail: string | null;
  /** Reconciliation alerts: the business-local day compared ("YYYY-MM-DD"). */
  day: string | null;
  /** Reconciliation alerts: how many differences, and the first ones in plain words. */
  count: number | null;
  lines: string[] | null;
}

/** Short names for the admin, e.g. in the email log. */
export const SECURITY_ALERT_LABELS: Record<SecurityAlertKind, string> = {
  NEW_DEVICE_SIGN_IN: "Sign-in from a new browser",
  TWO_FACTOR_FAILED: "Right password, wrong two-step code",
  SIGN_IN_LIMIT_REACHED: "Too many failed sign-ins",
  PASSWORD_CHANGED: "Password changed",
  PASSWORD_RESET_ON_SERVER: "Password reset on the server",
  TWO_FACTOR_ENABLED: "Two-step sign-in turned on",
  TWO_FACTOR_DISABLED: "Two-step sign-in turned off",
  TWO_FACTOR_RESET_ON_SERVER: "Two-step sign-in turned off on the server",
  RECOVERY_CODE_USED: "Recovery code used",
  RECOVERY_CODES_REGENERATED: "New recovery codes",
  RAZORPAY_REFUND_STARTED: "Refund sent through Razorpay",
  PAYMENT_PROBLEM: "Online payment needs attention",
  RAZORPAY_RECONCILIATION: "Razorpay and the shop differ",
  ORDER_CANCELLED_BY_CUSTOMER: "Order cancelled by the customer",
  RETURN_REQUESTED_BY_CUSTOMER: "Return requested by a customer",
  AUTO_INVOICE_FAILED: "Automatic invoice failed",
  CODE_EMAILS_HELD: "Sign-in code emails held back",
};
