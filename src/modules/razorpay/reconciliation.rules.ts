/**
 * The daily reconciliation with Razorpay (pure, client-safe): which day is due, the window of a
 * business-local day, and the words for each difference. See docs/lifecycles.md §3.
 */
import {
  addDaysToDateOnly,
  endOfZonedDayExclusive,
  formatDateOnly,
  formatDateTime,
  getZonedParts,
  isValidDateOnly,
  startOfZonedDay,
  toZonedDateOnly,
} from "@/lib/datetime";
import { formatINR } from "@/lib/money";

/** Yesterday is compared from this hour (business time), long after its last webhook arrived. */
export const RECONCILIATION_HOUR = 2;
/** How far back a check by hand can go. */
export const RECONCILIATION_MAX_DAYS_BACK = 60;
/** A refund through Razorpay still not settled after this long is reported. */
export const STUCK_REFUND_MS = 24 * 3_600_000;
/** At most this many differences are listed in the owner's email (all are kept in the run). */
export const RECONCILIATION_EMAIL_LINES = 10;

export type ReconciliationStatusValue = "RUNNING" | "MATCHED" | "DIFFERENCES" | "FAILED";

export const RECONCILIATION_STATUS_LABELS: Record<ReconciliationStatusValue, string> = {
  RUNNING: "Checking",
  MATCHED: "All matched",
  DIFFERENCES: "Differences",
  FAILED: "Could not check",
};

export type ReconciliationDifferenceKind =
  /** Captured at Razorpay, not recorded in the shop. */
  | "PAYMENT_NOT_RECORDED"
  /** Recorded in the shop, not captured at Razorpay. */
  | "PAYMENT_NOT_AT_RAZORPAY"
  | "PAYMENT_AMOUNT_DIFFERS"
  /** Processed at Razorpay, not recorded in the shop. */
  | "REFUND_NOT_RECORDED"
  /** Recorded in the shop, not processed at Razorpay. */
  | "REFUND_NOT_AT_RAZORPAY"
  | "REFUND_AMOUNT_DIFFERS"
  /** Asked for in the shop more than a day ago and still not settled. */
  | "REFUND_STUCK";

export interface ReconciliationDifference {
  kind: ReconciliationDifferenceKind;
  /** Razorpay's payment or refund id. */
  razorpayId: string | null;
  orderNumber: string | null;
  /** Razorpay's amount (paise), or the shop's when Razorpay has none. */
  amount: number;
  /** The shop's amount, when it differs from Razorpay's. */
  shopAmount: number | null;
  /** The difference in plain words. */
  text: string;
}

/** What a run recorded itself, because a webhook about it went missing. */
export interface ReconciliationFix {
  kind: "PAYMENT_RECORDED" | "REFUND_RECORDED";
  razorpayId: string;
  orderNumber: string | null;
  amount: number;
}

/** The business-local day before `now` ("YYYY-MM-DD"). */
export function previousDay(now: Date, timeZone: string): string {
  return addDaysToDateOnly(toZonedDateOnly(now, timeZone), -1);
}

/** True from RECONCILIATION_HOUR (business time) onwards: then yesterday may be compared. */
export function isReconciliationDue(now: Date, timeZone: string, hour: number = RECONCILIATION_HOUR): boolean {
  return getZonedParts(now, timeZone).hour >= hour;
}

/** The instants of a business-local day: [from, to). */
export function reconciliationWindow(day: string, timeZone: string): { from: Date; to: Date } {
  return { from: startOfZonedDay(day, timeZone), to: endOfZonedDayExclusive(day, timeZone) };
}

/** Why a day cannot be checked by hand, or null when it can (today is allowed: it compares so far). */
export function reconciliationDayProblem(day: string, now: Date, timeZone: string): string | null {
  if (!isValidDateOnly(day)) return "Enter a date as YYYY-MM-DD.";
  const today = toZonedDateOnly(now, timeZone);
  if (day > today) return "That day has not happened yet.";
  if (day < addDaysToDateOnly(today, -RECONCILIATION_MAX_DAYS_BACK)) {
    return `Only the last ${RECONCILIATION_MAX_DAYS_BACK} days can be checked.`;
  }
  return null;
}

function forOrder(orderNumber: string | null): string {
  return orderNumber ? ` for order ${orderNumber}` : "";
}

function ref(id: string | null): string {
  return id ? ` (${id})` : "";
}

/** The difference in plain words (shown in Settings and the owner's email). */
export function differenceText(
  kind: ReconciliationDifferenceKind,
  details: {
    razorpayId: string | null;
    orderNumber: string | null;
    amount: number;
    shopAmount?: number | null;
    since?: Date | string | null;
    timeZone?: string;
  },
): string {
  const amount = formatINR(details.amount);
  const order = forOrder(details.orderNumber);
  const id = ref(details.razorpayId);
  switch (kind) {
    case "PAYMENT_NOT_RECORDED":
      return `Razorpay has a payment of ${amount}${order}${id} that the shop has not recorded.`;
    case "PAYMENT_NOT_AT_RAZORPAY":
      return `The shop has a Razorpay payment of ${amount}${order}${id} that Razorpay does not show as paid.`;
    case "PAYMENT_AMOUNT_DIFFERS":
      return `Payment${id}${order} is ${amount} at Razorpay but ${formatINR(details.shopAmount ?? 0)} in the shop.`;
    case "REFUND_NOT_RECORDED":
      return `Razorpay refunded ${amount}${order}${id}, but the shop has not recorded it.`;
    case "REFUND_NOT_AT_RAZORPAY":
      return `The shop recorded a refund of ${amount}${order}${id} that Razorpay does not show as refunded.`;
    case "REFUND_AMOUNT_DIFFERS":
      return `Refund${id}${order} is ${amount} at Razorpay but ${formatINR(details.shopAmount ?? 0)} in the shop.`;
    case "REFUND_STUCK":
      return `A refund of ${amount}${order} has been waiting for Razorpay since ${formatDateTime(details.since ?? null, details.timeZone)}.`;
  }
}

/** "27 Nov 2026" for a "YYYY-MM-DD" day. */
export function reconciliationDayLabel(day: string): string {
  return formatDateOnly(day);
}
