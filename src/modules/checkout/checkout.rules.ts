/**
 * Website checkout rules (client-safe; docs/storefront-plan.md §6). The amounts and counts come from the
 * shop rules (Settings → Shop rules); these functions only word the answers.
 */
import { formatINR } from "@/lib/money";

/** How the shop app waits for the admin app to carry out an order request. */
export const ORDER_REQUEST_TIMING = {
  /** How often the shop app looks for the answer. */
  pollMs: 150,
  /** How long the shop app waits for the admin app to start; then it gives up on the request. */
  waitMs: 20_000,
  /** How much longer it waits once the admin app has started. */
  extraWaitMs: 20_000,
  /** A request nobody started after this is given up by the admin app (the customer was told). */
  abandonAfterMs: 30_000,
  /** A crashed worker's claim on a request expires after this. */
  leaseMs: 60_000,
  /** Tries of one request before it is answered with an error. */
  maxAttempts: 3,
} as const;

/** How long the payment confirmation waits for the admin app before answering "still confirming". */
export const PAYMENT_CONFIRM_WAIT_MS = 10_000;

/** How long an order waiting for a payment that Razorpay has authorized (not captured) is kept past due. */
export const AUTHORIZED_GRACE_MS = 15 * 60_000;
/** How long an overdue order is kept while Razorpay cannot be asked whether it was paid. */
export const UNREACHABLE_GRACE_MS = 2 * 60 * 60_000;

/** Statuses in which a cash on delivery order is still open (not delivered, cancelled or returned). */
export const OPEN_COD_STATUSES = ["PENDING", "CONFIRMED", "PACKED", "SHIPPED"] as const;

export interface CodCheck {
  codEnabled: boolean;
  /** What the order comes to, paid cash on delivery (the COD fee included). */
  total: number;
  maxTotal: number;
  openCodOrders: number;
  maxOpenOrders: number;
}

/** Why a website order cannot be paid cash on delivery (null when it can). */
export function codRefusal(check: CodCheck): string | null {
  if (!check.codEnabled) return "Cash on delivery is not offered at the moment. Please pay online.";
  if (check.total > check.maxTotal) {
    return `Cash on delivery is possible for orders up to ${formatINR(check.maxTotal)}. Please pay online.`;
  }
  if (check.openCodOrders >= check.maxOpenOrders) {
    return check.maxOpenOrders === 1
      ? "You already have a cash on delivery order on its way. Please pay this one online."
      : `You already have ${check.openCodOrders} cash on delivery orders on their way. Please pay this one online.`;
  }
  return null;
}

/** Why another online order cannot wait for its payment (null when it can). */
/**
 * Online orders left unpaid hold stock for a while each: an account whose last few online orders all ran
 * out of time waits a day before the next one (cash on delivery stays open, with its own limits).
 */
export const UNPAID_COOLDOWN = { expiredOrders: 3, hours: 24 } as const;

export function unpaidCooldownRefusal(expiredRecently: number): string | null {
  if (expiredRecently < UNPAID_COOLDOWN.expiredOrders) return null;
  return "Your last online orders were not paid in time, so online payment is paused for a day. Please try again tomorrow, choose cash on delivery, or contact the shop.";
}

export function unpaidLimitRefusal(openUnpaid: number, maxOpen: number, holdMinutes: number): string | null {
  if (openUnpaid < maxOpen) return null;
  return `You have ${openUnpaid === 1 ? "an order" : `${openUnpaid} orders`} waiting for payment. Please pay ${openUnpaid === 1 ? "it" : "one of them"} first, or try again after ${holdMinutes} minutes.`;
}

export const CHECKOUT_MESSAGES = {
  noAddress: "Choose one of your saved addresses.",
  onlinePaymentOff: "Online payment is not available at the moment. Please choose cash on delivery.",
  paymentNotReady: "Online payment could not start just now. Please try again in a minute.",
  tooLate: "This order can no longer be paid: it was not paid in time, so it was cancelled.",
  notWaiting: "This order is not waiting for a payment.",
  wrongPayment: "This payment is not for this order.",
  badSignature: "The payment could not be verified.",
  notPlaced: "We could not place your order just now. Nothing was ordered; please try again.",
  slow: "Your order is taking longer than usual. Please check your orders in a minute before ordering again.",
  botCheck: "Please confirm you are a person (the check above the button), then place the order again.",
} as const;

/**
 * In the details of an answer that says for certain no order was placed (refused, or given up before it
 * started). The same Idempotency-Key would only bring that answer back, so the checkout page asks again
 * under a new key. Answers without it (no answer at all, "taking longer", a failure on our side after
 * filing) keep the key: an order placed meanwhile is then found, never placed twice.
 */
export const NOTHING_ORDERED = { orderPlaced: false } as const;

/** True for an answer carrying NOTHING_ORDERED: the checkout page may try again under a new key. */
export function nothingWasOrdered(details: unknown): boolean {
  return (
    typeof details === "object" && details !== null && (details as { orderPlaced?: unknown }).orderPlaced === false
  );
}

/** Problems with a cart line at checkout (never how many are left). */
export type CheckoutLineProblem = "UNAVAILABLE" | "SOLD_OUT" | "NOT_ENOUGH_STOCK";

export const CHECKOUT_LINE_MESSAGES: Record<CheckoutLineProblem, string> = {
  UNAVAILABLE: "This item is no longer available.",
  SOLD_OUT: "Sold out.",
  NOT_ENOUGH_STOCK: "Not enough left for this quantity. Choose fewer.",
};

// ───────────── My orders (storefront step 7) ─────────────

/** Orders on one page of "My orders". */
export const MY_ORDERS_PAGE_SIZE = 10;

export const MY_ORDERS_MESSAGES = {
  tooLateToCancel:
    "This order is already packed or on its way, so it can no longer be cancelled here. Please contact the shop.",
  notWebsite: "This order was not placed on the website. Please contact the shop to change it.",
  notCancellable: "Only an order that is not packed yet can be cancelled.",
  cancelNotDone: "Your order could not be cancelled just now. Please try again in a minute.",
  cancelSlow: "Cancelling is taking longer than usual. Please look at the order again in a minute.",
} as const;
