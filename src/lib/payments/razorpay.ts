import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { type Env, getEnv, isRazorpayConfigured } from "@/config/env";
import { logger } from "@/lib/logger";

/**
 * Razorpay's REST API (https://razorpay.com/docs/api/), with Node's own fetch and crypto, no SDK: the
 * official SDK pulls in an HTTP library, cannot send the refund idempotency header and compares
 * webhook signatures with a plain `===`.
 *
 * - Every request has a timeout, never follows redirects, and is logged without its body or the keys.
 * - Failures are "uncertain" (no answer, a timeout, HTTP 409, 429 or 5xx: the request may or may not have
 *   happened, so it is repeated with the same reference or idempotency key) or "rejected" (Razorpay
 *   refused it; its reason is safe to show to the admin).
 * - Answers are checked field by field before use, and only the fields the shop needs are kept.
 */

export type RazorpayMode = "test" | "live";

export interface RazorpayConfig {
  keyId: string;
  keySecret: string;
  /** Null until the webhook is set up (then payments are only picked up by "Check payment" and the worker). */
  webhookSecret: string | null;
  apiUrl: string;
  timeoutMs: number;
  mode: RazorpayMode;
}

/** The Razorpay settings, or null while the keys are not set. */
export function getRazorpayConfig(env: Env = getEnv()): RazorpayConfig | null {
  if (!isRazorpayConfigured(env) || !env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return null;
  return {
    keyId: env.RAZORPAY_KEY_ID,
    keySecret: env.RAZORPAY_KEY_SECRET,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET ?? null,
    apiUrl: env.RAZORPAY_API_URL,
    timeoutMs: env.RAZORPAY_HTTP_TIMEOUT_MS,
    mode: env.RAZORPAY_KEY_ID.startsWith("rzp_live_") ? "live" : "test",
  };
}

/** What the shop app needs of Razorpay: never the key secret. */
export interface RazorpayCheckoutConfig {
  /** Public: the browser's Razorpay Checkout uses it. */
  keyId: string;
  /** Checks what Razorpay sends to the webhook (null until the webhook is set up). */
  webhookSecret: string | null;
  mode: RazorpayMode;
}

/**
 * Razorpay as the website's checkout sees it: the key id and the webhook secret. The key secret, which
 * can refund money and read every payment through Razorpay's API, stays with the admin app (the shop app
 * never has it in production); one app for both also needs it, since it calls Razorpay itself.
 */
export function getRazorpayCheckoutConfig(env: Env = getEnv()): RazorpayCheckoutConfig | null {
  if (!env.RAZORPAY_KEY_ID) return null;
  if (env.APP_SURFACE !== "store" && !env.RAZORPAY_KEY_SECRET) return null;
  return {
    keyId: env.RAZORPAY_KEY_ID,
    webhookSecret: env.RAZORPAY_WEBHOOK_SECRET ?? null,
    mode: env.RAZORPAY_KEY_ID.startsWith("rzp_live_") ? "live" : "test",
  };
}

export type RazorpayFailureKind = "uncertain" | "rejected";

export class RazorpayError extends Error {
  readonly kind: RazorpayFailureKind;
  readonly status: number | null;
  /** Razorpay's error code, e.g. BAD_REQUEST_ERROR. */
  readonly code: string | null;
  /** Razorpay's own words (safe to show to the admin), when it sent any. */
  readonly description: string | null;
  readonly operation: string;

  constructor(
    kind: RazorpayFailureKind,
    message: string,
    details: { operation: string; status?: number; code?: string | null; description?: string | null },
  ) {
    super(message);
    this.name = "RazorpayError";
    this.kind = kind;
    this.operation = details.operation;
    this.status = details.status ?? null;
    this.code = details.code ?? null;
    this.description = details.description ?? null;
  }
}

// ───────────── Entities (only the fields the shop uses) ─────────────

const unixSeconds = z.number().int().nonnegative();
const paise = z.number().int().nonnegative();
/** Razorpay ids are short ASCII strings such as pay_29QQoUBi66xm2f. */
const razorpayId = (prefix: string) =>
  z
    .string()
    .max(40)
    .regex(new RegExp(`^${prefix}_[A-Za-z0-9]+$`));

/** Only https addresses are kept (the short link is shown and copied in the admin). */
const httpsUrl = z
  .string()
  .max(255)
  .refine((value) => {
    try {
      return new URL(value).protocol === "https:";
    } catch {
      return false;
    }
  });

const linkPaymentSchema = z.object({
  payment_id: razorpayId("pay"),
  amount: paise,
  status: z.string().max(40),
  method: z.string().max(30).nullish(),
  created_at: unixSeconds.nullish(),
});

const paymentLinkSchema = z.object({
  id: razorpayId("plink"),
  status: z.string().max(40),
  amount: paise,
  amount_paid: paise.nullish(),
  currency: z.string().max(3),
  reference_id: z.string().max(40).nullish(),
  short_url: httpsUrl,
  expire_by: unixSeconds.nullish(),
  order_id: z.string().max(40).nullish(),
  payments: z.array(linkPaymentSchema).nullish(),
  created_at: unixSeconds.nullish(),
});

const paymentSchema = z.object({
  id: razorpayId("pay"),
  amount: paise,
  currency: z.string().max(3),
  /** created, authorized, captured, refunded or failed. */
  status: z.string().max(40),
  order_id: z.string().max(40).nullish(),
  /** upi, card, netbanking, wallet, emi, cardless_emi, paylater… */
  method: z.string().max(30).nullish(),
  captured: z.boolean().nullish(),
  amount_refunded: paise.nullish(),
  fee: paise.nullish(),
  tax: paise.nullish(),
  created_at: unixSeconds,
});

const refundSchema = z.object({
  id: razorpayId("rfnd"),
  payment_id: razorpayId("pay"),
  amount: paise,
  currency: z.string().max(3),
  /** pending, processed or failed. */
  status: z.string().max(40),
  receipt: z.string().max(40).nullish(),
  speed_processed: z.string().max(20).nullish(),
  created_at: unixSeconds,
});

/** A Razorpay order: what the website's checkout pays (one per website order). */
const orderSchema = z.object({
  id: razorpayId("order"),
  amount: paise,
  amount_paid: paise.nullish(),
  amount_due: paise.nullish(),
  currency: z.string().max(3),
  /** Our order number. */
  receipt: z.string().max(40).nullish(),
  /** created, attempted or paid. */
  status: z.string().max(40),
  /** Razorpay sends [] when there are none. */
  notes: z.unknown().optional(),
  created_at: unixSeconds,
});

export type RazorpayOrder = z.output<typeof orderSchema>;
export type RazorpayLinkPayment = z.output<typeof linkPaymentSchema>;
export type RazorpayPaymentLink = z.output<typeof paymentLinkSchema>;
export type RazorpayPayment = z.output<typeof paymentSchema>;
export type RazorpayRefund = z.output<typeof refundSchema>;

const errorBodySchema = z.object({
  error: z
    .object({
      code: z.string().max(80).nullish(),
      description: z.string().nullish(),
      reason: z.string().max(200).nullish(),
      field: z.string().max(80).nullish(),
    })
    .partial(),
});

// ───────────── Requests ─────────────

interface RequestOptions<S extends z.ZodType> {
  operation: string;
  method: "GET" | "POST";
  path: string;
  schema: S;
  query?: Record<string, string>;
  body?: unknown;
  headers?: Record<string, string>;
}

function cleanDescription(value: string | null | undefined): string | null {
  const text = value?.replace(/\s+/g, " ").trim();
  // Razorpay fills fields it has nothing for with "NA".
  return text && text.toUpperCase() !== "NA" ? text.slice(0, 300) : null;
}

async function razorpayRequest<S extends z.ZodType>(
  config: RazorpayConfig,
  options: RequestOptions<S>,
): Promise<z.output<S>> {
  const { operation } = options;
  const url = new URL(`/v1${options.path}`, config.apiUrl);
  for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, value);
  const headers: Record<string, string> = {
    authorization: `Basic ${Buffer.from(`${config.keyId}:${config.keySecret}`).toString("base64")}`,
    accept: "application/json",
    ...options.headers,
  };
  if (options.body !== undefined) headers["content-type"] = "application/json";

  const started = Date.now();
  let response: Response;
  try {
    response = await fetch(url, {
      method: options.method,
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
      signal: AbortSignal.timeout(config.timeoutMs),
      cache: "no-store",
      redirect: "error",
    });
  } catch (error) {
    const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    logger.warn("razorpay request failed", { operation, timedOut, durationMs: Date.now() - started });
    throw new RazorpayError(
      "uncertain",
      timedOut ? "Razorpay did not answer in time." : "Razorpay could not be reached.",
      { operation },
    );
  }
  const text = await response.text().catch(() => "");
  logger.info("razorpay request", { operation, status: response.status, durationMs: Date.now() - started });

  let data: unknown = null;
  try {
    data = text ? (JSON.parse(text) as unknown) : null;
  } catch {
    // Handled below: an unreadable answer.
  }

  if (response.ok) {
    const parsed = options.schema.safeParse(data);
    if (!parsed.success) {
      logger.error("razorpay answer not understood", {
        operation,
        status: response.status,
        issues: parsed.error.issues.slice(0, 5).map((issue) => `${issue.path.join(".")}: ${issue.message}`),
      });
      throw new RazorpayError("uncertain", "Razorpay sent an answer this shop could not read.", {
        operation,
        status: response.status,
      });
    }
    return parsed.data;
  }

  const error = errorBodySchema.safeParse(data);
  const details = error.success ? error.data.error : {};
  const description = cleanDescription(details.description);
  const base = { operation, status: response.status, code: details.code ?? null, description };
  // 409: "another request with the same idempotency key is still in progress" (or a clash a later try
  // settles): nothing definite has happened yet.
  if (response.status >= 500 || response.status === 429 || response.status === 409) {
    throw new RazorpayError("uncertain", `Razorpay is not available right now (HTTP ${response.status}).`, base);
  }
  if (response.status === 401) {
    throw new RazorpayError(
      "rejected",
      "Razorpay refused the API keys. Check RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET on the server.",
      base,
    );
  }
  throw new RazorpayError("rejected", description ?? `Razorpay refused the request (HTTP ${response.status}).`, base);
}

// ───────────── Payment links ─────────────

export interface CreatePaymentLinkInput {
  /** Paise, at least 100 (₹1). */
  amount: number;
  /** Unique for the account, at most 40 characters. */
  referenceId: string;
  description: string;
  expireBy: Date;
  customer: { name: string; contact?: string | null; email?: string | null };
  /** At most 15 short key/value pairs; never personal data. */
  notes: Record<string, string>;
}

/**
 * Creates a payment link for the full amount (no part payments). Razorpay does not send it to the
 * customer itself: the owner shares the short link on WhatsApp.
 */
export function createPaymentLink(config: RazorpayConfig, input: CreatePaymentLinkInput): Promise<RazorpayPaymentLink> {
  const customer: Record<string, string> = { name: input.customer.name.slice(0, 120) };
  // Razorpay takes 8 to 14 characters, country code included (+91 and 10 digits is 13).
  const contact = input.customer.contact?.trim();
  if (contact && contact.length >= 8 && contact.length <= 14) customer.contact = contact;
  if (input.customer.email) customer.email = input.customer.email;
  return razorpayRequest(config, {
    operation: "payment-link.create",
    method: "POST",
    path: "/payment_links",
    schema: paymentLinkSchema,
    body: {
      amount: input.amount,
      currency: "INR",
      accept_partial: false,
      reference_id: input.referenceId,
      description: input.description.slice(0, 2048),
      expire_by: Math.floor(input.expireBy.getTime() / 1000),
      customer,
      notify: { sms: false, email: false },
      reminder_enable: false,
      notes: input.notes,
    },
  });
}

export function fetchPaymentLink(config: RazorpayConfig, linkId: string): Promise<RazorpayPaymentLink> {
  return razorpayRequest(config, {
    operation: "payment-link.fetch",
    method: "GET",
    path: `/payment_links/${encodeURIComponent(linkId)}`,
    schema: paymentLinkSchema,
  });
}

/** The link made with this reference id, or null when Razorpay has none (it was never created). */
export async function findPaymentLinkByReference(
  config: RazorpayConfig,
  referenceId: string,
): Promise<RazorpayPaymentLink | null> {
  const result = await razorpayRequest(config, {
    operation: "payment-link.find",
    method: "GET",
    path: "/payment_links",
    query: { reference_id: referenceId },
    schema: z.object({ payment_links: z.array(paymentLinkSchema).default([]) }),
  });
  return result.payment_links.find((link) => link.reference_id === referenceId) ?? null;
}

export function cancelPaymentLink(config: RazorpayConfig, linkId: string): Promise<RazorpayPaymentLink> {
  return razorpayRequest(config, {
    operation: "payment-link.cancel",
    method: "POST",
    path: `/payment_links/${encodeURIComponent(linkId)}/cancel`,
    schema: paymentLinkSchema,
  });
}

// ───────────── Orders (the website's checkout) ─────────────

export interface CreateRazorpayOrderInput {
  /** Paise, at least 100 (₹1). */
  amount: number;
  /** Our order number: unique, at most 40 characters. */
  receipt: string;
  /** At most 15 short key/value pairs; never personal data. */
  notes: Record<string, string>;
}

/** Creates the Razorpay order a website customer pays in Razorpay Checkout (the full amount only). */
export function createRazorpayOrder(config: RazorpayConfig, input: CreateRazorpayOrderInput): Promise<RazorpayOrder> {
  return razorpayRequest(config, {
    operation: "order.create",
    method: "POST",
    path: "/orders",
    schema: orderSchema,
    body: {
      amount: input.amount,
      currency: "INR",
      receipt: input.receipt,
      notes: input.notes,
      partial_payment: false,
    },
  });
}

export function fetchRazorpayOrder(config: RazorpayConfig, orderId: string): Promise<RazorpayOrder> {
  return razorpayRequest(config, {
    operation: "order.fetch",
    method: "GET",
    path: `/orders/${encodeURIComponent(orderId)}`,
    schema: orderSchema,
  });
}

/** The Razorpay orders made with this receipt (our order number), newest first; [] when there are none. */
export async function findRazorpayOrdersByReceipt(config: RazorpayConfig, receipt: string): Promise<RazorpayOrder[]> {
  const result = await razorpayRequest(config, {
    operation: "order.find",
    method: "GET",
    path: "/orders",
    query: { receipt, count: "10" },
    schema: z.object({ items: z.array(orderSchema).default([]) }),
  });
  return result.items.filter((order) => order.receipt === receipt).sort((a, b) => b.created_at - a.created_at);
}

/** Every payment attempt made for a Razorpay order (any status). */
export async function listRazorpayOrderPayments(config: RazorpayConfig, orderId: string): Promise<RazorpayPayment[]> {
  const result = await razorpayRequest(config, {
    operation: "order.payments",
    method: "GET",
    path: `/orders/${encodeURIComponent(orderId)}/payments`,
    schema: z.object({ items: z.array(paymentSchema).default([]) }),
  });
  return result.items;
}

/**
 * True when `signature` is the one Razorpay Checkout returns after a successful payment: the HMAC-SHA256
 * of "<order id>|<payment id>" with the key secret. The order id must be the one stored on our side, never
 * one the browser sent. Compared in constant time.
 */
export function verifyCheckoutSignature(
  razorpayOrderId: string,
  razorpayPaymentId: string,
  signature: string | null | undefined,
  keySecret: string,
): boolean {
  const given = signature?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(given) || !keySecret || !razorpayOrderId || !razorpayPaymentId) return false;
  const expected = createHmac("sha256", keySecret).update(`${razorpayOrderId}|${razorpayPaymentId}`).digest();
  const actual = Buffer.from(given, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

// ───────────── Payments and refunds ─────────────

export function fetchPayment(config: RazorpayConfig, paymentId: string): Promise<RazorpayPayment> {
  return razorpayRequest(config, {
    operation: "payment.fetch",
    method: "GET",
    path: `/payments/${encodeURIComponent(paymentId)}`,
    schema: paymentSchema,
  });
}

export interface CreateRefundInput {
  amount: number;
  /** Our own id for the refund (at most 40 characters), to find it again. */
  receipt: string;
  notes: Record<string, string>;
}

/**
 * Asks Razorpay to refund part or all of a captured payment at normal speed. The idempotency key makes a
 * repeated request return the first refund instead of refunding twice.
 */
export function createRefund(
  config: RazorpayConfig,
  paymentId: string,
  input: CreateRefundInput,
  idempotencyKey: string,
): Promise<RazorpayRefund> {
  return razorpayRequest(config, {
    operation: "refund.create",
    method: "POST",
    path: `/payments/${encodeURIComponent(paymentId)}/refund`,
    schema: refundSchema,
    headers: { "x-refund-idempotency": idempotencyKey },
    body: { amount: input.amount, speed: "normal", receipt: input.receipt, notes: input.notes },
  });
}

export function fetchRefund(config: RazorpayConfig, refundId: string): Promise<RazorpayRefund> {
  return razorpayRequest(config, {
    operation: "refund.fetch",
    method: "GET",
    path: `/refunds/${encodeURIComponent(refundId)}`,
    schema: refundSchema,
  });
}

/** Every refund of a payment (Razorpay's newest first). */
export async function listPaymentRefunds(config: RazorpayConfig, paymentId: string): Promise<RazorpayRefund[]> {
  const result = await razorpayRequest(config, {
    operation: "refund.list",
    method: "GET",
    path: `/payments/${encodeURIComponent(paymentId)}/refunds`,
    query: { count: "100" },
    schema: z.object({ items: z.array(refundSchema).default([]) }),
  });
  return result.items;
}

// ───────────── Lists (the daily reconciliation) ─────────────

/** Items per page, Razorpay's maximum. */
const LIST_PAGE_SIZE = 100;
/** A day with more than this many payments or refunds is beyond what one run checks (50 pages). */
const LIST_MAX_ITEMS = 5_000;

/**
 * Every item Razorpay created in [from, to), page by page (count + skip). Razorpay's own window is in
 * whole seconds and its order is not documented, so items are filtered by `created_at` here and
 * de-duplicated by id.
 */
async function listCreatedBetween<T extends { id: string; created_at: number }>(
  config: RazorpayConfig,
  operation: string,
  path: string,
  itemSchema: z.ZodType<T>,
  window: { from: Date; to: Date },
): Promise<T[]> {
  const fromSeconds = Math.floor(window.from.getTime() / 1000);
  const toSeconds = Math.ceil(window.to.getTime() / 1000);
  const byId = new Map<string, T>();
  for (let skip = 0; ; skip += LIST_PAGE_SIZE) {
    if (skip >= LIST_MAX_ITEMS) {
      throw new RazorpayError("uncertain", `Razorpay listed more than ${LIST_MAX_ITEMS} items for one day.`, {
        operation,
      });
    }
    const page = await razorpayRequest(config, {
      operation,
      method: "GET",
      path,
      query: { from: String(fromSeconds), to: String(toSeconds), count: String(LIST_PAGE_SIZE), skip: String(skip) },
      schema: z.object({ items: z.array(itemSchema).default([]) }),
    });
    for (const item of page.items) {
      const createdMs = item.created_at * 1000;
      if (createdMs >= window.from.getTime() && createdMs < window.to.getTime()) byId.set(item.id, item);
    }
    if (page.items.length < LIST_PAGE_SIZE) break;
  }
  return [...byId.values()];
}

/** Every payment (any status) Razorpay created in [from, to). */
export function listPayments(config: RazorpayConfig, window: { from: Date; to: Date }): Promise<RazorpayPayment[]> {
  return listCreatedBetween(config, "payment.list", "/payments", paymentSchema, window);
}

/** Every refund (any status) Razorpay created in [from, to). */
export function listRefunds(config: RazorpayConfig, window: { from: Date; to: Date }): Promise<RazorpayRefund[]> {
  return listCreatedBetween(config, "refund.list", "/refunds", refundSchema, window);
}

// ───────────── Webhooks ─────────────

/**
 * True when `signature` (the X-Razorpay-Signature header) is the HMAC-SHA256 of the exact body bytes
 * with the webhook secret. Compared in constant time; anything that is not 64 hex digits is refused.
 */
export function verifyWebhookSignature(
  body: Uint8Array,
  signature: string | null | undefined,
  secret: string,
): boolean {
  const given = signature?.trim() ?? "";
  if (!/^[0-9a-fA-F]{64}$/.test(given) || !secret) return false;
  const expected = createHmac("sha256", secret).update(body).digest();
  const actual = Buffer.from(given, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
