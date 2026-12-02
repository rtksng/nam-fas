import { createHmac, randomBytes } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A stand-in for Razorpay's REST API on 127.0.0.1, following the documented behaviour the shop relies on
 * (docs checked 28 Nov 2026): Basic auth with the key pair, payment links whose reference id is never
 * accepted twice and that cannot be cancelled once paid or expired, captured payments with a fee and GST,
 * and refunds that honour X-Refund-Idempotency. Tests pay, expire and settle things through the helpers,
 * and can make the next matching request fail (an HTTP error, or the answer lost after the work is done).
 */

export interface FakeLinkPayment {
  payment_id: string;
  amount: number;
  status: "captured";
  method: string;
  created_at: number;
}

export interface FakeLink {
  id: string;
  amount: number;
  amount_paid: number;
  currency: string;
  reference_id: string;
  short_url: string;
  status: "created" | "paid" | "expired" | "cancelled";
  expire_by: number;
  order_id: string;
  description: string;
  customer: Record<string, string>;
  notes: Record<string, string>;
  payments: FakeLinkPayment[] | null;
  cancelled_at: number;
  created_at: number;
}

/** A Razorpay order (the website's checkout pays one). */
export interface FakeOrder {
  id: string;
  entity: "order";
  amount: number;
  amount_paid: number;
  amount_due: number;
  currency: string;
  receipt: string;
  status: "created" | "attempted" | "paid";
  attempts: number;
  notes: Record<string, string> | [];
  created_at: number;
}

export interface FakePayment {
  id: string;
  entity: "payment";
  amount: number;
  currency: string;
  status: "authorized" | "captured" | "refunded" | "failed";
  captured: boolean;
  order_id: string;
  method: string;
  amount_refunded: number;
  refund_status: null | "partial" | "full";
  fee: number;
  tax: number;
  created_at: number;
}

export interface FakeRefund {
  id: string;
  entity: "refund";
  payment_id: string;
  amount: number;
  currency: string;
  status: "pending" | "processed" | "failed";
  receipt: string | null;
  speed_processed: "normal";
  speed_requested: "normal";
  created_at: number;
  /** Not part of Razorpay's answer: the key it came with. */
  idempotencyKey: string | null;
}

export interface RecordedRequest {
  method: string;
  path: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

type Failure = { status: number; body?: unknown } | "lose-answer";

interface PlannedFailure {
  match: (request: RecordedRequest) => boolean;
  failure: Failure;
  times: number;
}

const now = () => Math.floor(Date.now() / 1000);
const randomId = (prefix: string) => `${prefix}_${randomBytes(7).toString("hex").slice(0, 14)}`;
const razorpayError = (description: string, field?: string) => ({
  error: { code: "BAD_REQUEST_ERROR", description, source: "NA", step: "NA", reason: "NA", field, metadata: {} },
});

const ORDER_FIELDS = new Set(["amount", "currency", "receipt", "notes", "partial_payment", "first_payment_min_amount"]);

const LINK_FIELDS = new Set([
  "amount",
  "currency",
  "accept_partial",
  "first_min_partial_amount",
  "expire_by",
  "reference_id",
  "description",
  "customer",
  "notify",
  "reminder_enable",
  "notes",
  "callback_url",
  "callback_method",
  "upi_link",
]);

export async function startFakeRazorpay(keys: { keyId: string; keySecret: string }) {
  const links = new Map<string, FakeLink>();
  const orders = new Map<string, FakeOrder>();
  const payments = new Map<string, FakePayment>();
  const refunds = new Map<string, FakeRefund>();
  const requests: RecordedRequest[] = [];
  const failures: PlannedFailure[] = [];
  let refundOutcome: FakeRefund["status"] = "processed";
  const expectedAuth = `Basic ${Buffer.from(`${keys.keyId}:${keys.keySecret}`).toString("base64")}`;

  function refundsOf(paymentId: string) {
    return [...refunds.values()].filter((refund) => refund.payment_id === paymentId);
  }

  function refundedSoFar(paymentId: string) {
    return refundsOf(paymentId)
      .filter((refund) => refund.status !== "failed")
      .reduce((sum, refund) => sum + refund.amount, 0);
  }

  function noteRefund(payment: FakePayment) {
    const refunded = refundedSoFar(payment.id);
    payment.amount_refunded = refunded;
    payment.refund_status = refunded === 0 ? null : refunded >= payment.amount ? "full" : "partial";
    payment.status = refunded >= payment.amount ? "refunded" : "captured";
  }

  function makeRefund(payment: FakePayment, amount: number, receipt: string | null, key: string | null) {
    const refund: FakeRefund = {
      id: randomId("rfnd"),
      entity: "refund",
      payment_id: payment.id,
      amount,
      currency: "INR",
      status: refundOutcome,
      receipt,
      speed_processed: "normal",
      speed_requested: "normal",
      created_at: now(),
      idempotencyKey: key,
    };
    refunds.set(refund.id, refund);
    noteRefund(payment);
    return refund;
  }

  function route(request: RecordedRequest, url: URL): { status: number; body: unknown } {
    const { method } = request;
    const path = url.pathname;
    const body = (request.body ?? {}) as Record<string, unknown>;
    let match: RegExpExecArray | null;

    if (method === "POST" && path === "/v1/orders") {
      const extra = Object.keys(body).filter((key) => !ORDER_FIELDS.has(key));
      if (extra.length > 0) return { status: 400, body: razorpayError("extra fields sent.") };
      const amount = body.amount;
      if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 100) {
        return { status: 400, body: razorpayError("The amount must be atleast INR 1.00", "amount") };
      }
      if (body.currency !== "INR") return { status: 400, body: razorpayError("The currency must be INR.") };
      const receipt = String(body.receipt ?? "");
      if (receipt.length > 40)
        return { status: 400, body: razorpayError("receipt: the length must be no more than 40.") };
      const notes = (body.notes ?? []) as Record<string, string>;
      const order: FakeOrder = {
        id: randomId("order"),
        entity: "order",
        amount,
        amount_paid: 0,
        amount_due: amount,
        currency: "INR",
        receipt,
        status: "created",
        attempts: 0,
        notes: Object.keys(notes).length ? notes : [],
        created_at: now(),
      };
      orders.set(order.id, order);
      return { status: 200, body: order };
    }
    if (method === "GET" && path === "/v1/orders") {
      const receipt = url.searchParams.get("receipt");
      const items = [...orders.values()]
        .filter((order) => receipt === null || order.receipt === receipt)
        .sort((a, b) => b.created_at - a.created_at);
      return { status: 200, body: { entity: "collection", count: items.length, items } };
    }
    if ((match = /^\/v1\/orders\/([^/]+)$/.exec(path)) && method === "GET") {
      const order = orders.get(match[1]!);
      return order
        ? { status: 200, body: order }
        : { status: 400, body: razorpayError("The id provided does not exist") };
    }
    if ((match = /^\/v1\/orders\/([^/]+)\/payments$/.exec(path)) && method === "GET") {
      if (!orders.has(match[1]!)) return { status: 400, body: razorpayError("The id provided does not exist") };
      const items = [...payments.values()].filter((payment) => payment.order_id === match![1]);
      return { status: 200, body: { entity: "collection", count: items.length, items } };
    }
    if (method === "POST" && path === "/v1/payment_links") {
      const extra = Object.keys(body).filter((key) => !LINK_FIELDS.has(key));
      if (extra.length > 0) return { status: 400, body: razorpayError("extra fields sent.") };
      const amount = body.amount;
      if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 100) {
        return { status: 400, body: razorpayError("amount: amount should be minimum 100 for INR.", "amount") };
      }
      const reference = String(body.reference_id ?? "");
      if (reference.length > 40) {
        return { status: 400, body: razorpayError("reference_id: the length must be no more than 40.") };
      }
      if ([...links.values()].some((link) => link.reference_id === reference)) {
        return { status: 400, body: razorpayError("payment link creation with reference ID already attempted") };
      }
      const expireBy = Number(body.expire_by);
      if (!Number.isInteger(expireBy) || expireBy < now() + 15 * 60) {
        return { status: 400, body: razorpayError("timestamp must be atleast 15 minutes in future", "expire_by") };
      }
      const link: FakeLink = {
        id: randomId("plink"),
        amount,
        amount_paid: 0,
        currency: String(body.currency ?? "INR"),
        reference_id: reference,
        short_url: `https://rzp.io/i/${randomBytes(4).toString("hex")}`,
        status: "created",
        expire_by: expireBy,
        order_id: randomId("order"),
        description: String(body.description ?? ""),
        customer: (body.customer ?? {}) as Record<string, string>,
        notes: (body.notes ?? {}) as Record<string, string>,
        payments: null,
        cancelled_at: 0,
        created_at: now(),
      };
      links.set(link.id, link);
      // As documented, the create answer has no order id yet.
      const { order_id: _orderId, ...created } = link;
      return { status: 200, body: created };
    }
    if (method === "GET" && path === "/v1/payment_links") {
      const reference = url.searchParams.get("reference_id");
      const found = [...links.values()].filter((link) => !reference || link.reference_id === reference);
      return { status: 200, body: { payment_links: found.map((link) => ({ ...link, payments: [] })) } };
    }
    if ((match = /^\/v1\/payment_links\/([^/]+)$/.exec(path)) && method === "GET") {
      const link = links.get(match[1]!);
      return link
        ? { status: 200, body: link }
        : { status: 400, body: razorpayError("The id provided does not exist") };
    }
    if ((match = /^\/v1\/payment_links\/([^/]+)\/cancel$/.exec(path)) && method === "POST") {
      const link = links.get(match[1]!);
      if (!link) return { status: 400, body: razorpayError("The id provided does not exist") };
      if (link.status === "paid") {
        return { status: 400, body: razorpayError("cannot cancel or expire an already paid/partially paid link") };
      }
      if (link.status !== "created")
        return { status: 400, body: razorpayError("cannot cancel or expire an expired link") };
      link.status = "cancelled";
      link.cancelled_at = now();
      return { status: 200, body: link };
    }
    if (method === "GET" && (path === "/v1/payments" || path === "/v1/refunds")) {
      // Fetch all: created_at within [from, to] (seconds), `count` (1–100) from `skip`, newest first.
      const from = Number(url.searchParams.get("from") ?? 0);
      const to = Number(url.searchParams.get("to") ?? Number.MAX_SAFE_INTEGER);
      const count = Number(url.searchParams.get("count") ?? 10);
      const skip = Number(url.searchParams.get("skip") ?? 0);
      if (!Number.isInteger(count) || count < 1 || count > 100) {
        return { status: 400, body: razorpayError("count must be an integer between 1 and 100.") };
      }
      const all: { created_at: number }[] = path === "/v1/payments" ? [...payments.values()] : [...refunds.values()];
      const items = all
        .filter((item) => item.created_at >= from && item.created_at <= to)
        .sort((a, b) => b.created_at - a.created_at)
        .slice(skip, skip + count);
      return { status: 200, body: { entity: "collection", count: items.length, items } };
    }
    if ((match = /^\/v1\/payments\/([^/]+)$/.exec(path)) && method === "GET") {
      const payment = payments.get(match[1]!);
      return payment
        ? { status: 200, body: payment }
        : { status: 400, body: razorpayError("The id provided does not exist") };
    }
    if ((match = /^\/v1\/payments\/([^/]+)\/refund$/.exec(path)) && method === "POST") {
      const payment = payments.get(match[1]!);
      if (!payment) return { status: 400, body: razorpayError("The id provided does not exist") };
      const key = request.headers["x-refund-idempotency"];
      const idempotencyKey = typeof key === "string" ? key : null;
      if (idempotencyKey !== null) {
        if (!/^[A-Za-z0-9_-]{10,}$/.test(idempotencyKey)) {
          return { status: 400, body: razorpayError("The idempotency key must be at least 10 characters long.") };
        }
        const earlier = [...refunds.values()].find((refund) => refund.idempotencyKey === idempotencyKey);
        if (earlier) return { status: 200, body: earlier };
      }
      const amount = Number(body.amount);
      if (!Number.isInteger(amount) || amount < 100) {
        return { status: 400, body: razorpayError("The amount must be at least INR 1.00.") };
      }
      const receipt = typeof body.receipt === "string" ? body.receipt : null;
      if (receipt && refundsOf(payment.id).some((refund) => refund.receipt === receipt)) {
        return { status: 400, body: razorpayError("Duplicate receipt found for this refund request.") };
      }
      if (amount > payment.amount - refundedSoFar(payment.id)) {
        return { status: 400, body: razorpayError("The refund amount provided is greater than amount captured.") };
      }
      return { status: 200, body: makeRefund(payment, amount, receipt, idempotencyKey) };
    }
    if ((match = /^\/v1\/payments\/([^/]+)\/refunds$/.exec(path)) && method === "GET") {
      const items = refundsOf(match[1]!);
      return { status: 200, body: { entity: "collection", count: items.length, items } };
    }
    if ((match = /^\/v1\/refunds\/([^/]+)$/.exec(path)) && method === "GET") {
      const refund = refunds.get(match[1]!);
      return refund
        ? { status: 200, body: refund }
        : { status: 400, body: razorpayError("The id provided does not exist") };
    }
    return { status: 404, body: razorpayError("The requested URL was not found on the server.") };
  }

  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let parsed: unknown = null;
      try {
        parsed = raw ? (JSON.parse(raw) as unknown) : null;
      } catch {
        parsed = raw;
      }
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const request: RecordedRequest = {
        method: req.method ?? "",
        path: url.pathname + url.search,
        headers: req.headers,
        body: parsed,
      };
      requests.push(request);

      const send = (status: number, body: unknown) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.headers.authorization !== expectedAuth) {
        send(401, razorpayError("Authentication failed"));
        return;
      }
      const planned = failures.find((entry) => entry.times > 0 && entry.match(request));
      if (planned) {
        planned.times -= 1;
        if (planned.failure !== "lose-answer") {
          send(planned.failure.status, planned.failure.body ?? { error: { code: "SERVER_ERROR", description: "NA" } });
          return;
        }
      }
      const answer = route(request, url);
      if (planned?.failure === "lose-answer") {
        // The work is done, but the answer never arrives.
        req.socket.destroy();
        return;
      }
      send(answer.status, answer.body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;

  function linkOrThrow(id: string): FakeLink {
    const link = links.get(id);
    if (!link) throw new Error(`fake razorpay: no link ${id}`);
    return link;
  }

  return {
    url: `http://127.0.0.1:${port}`,
    links,
    payments,
    refunds,
    requests,
    /** Requests to `path` (prefix match on the path without the query). */
    requestsTo(method: string, pathPrefix: string) {
      return requests.filter((request) => request.method === method && request.path.startsWith(pathPrefix));
    },
    /** The next `times` requests matching `match` fail as given. */
    failNext(match: (request: RecordedRequest) => boolean, failure: Failure, times = 1) {
      failures.push({ match, failure, times });
    },
    orders,
    /** Forgets every link, order, payment, refund, request and planned failure (a fresh Razorpay account). */
    reset() {
      links.clear();
      orders.clear();
      payments.clear();
      refunds.clear();
      requests.length = 0;
      failures.length = 0;
      refundOutcome = "processed";
    },
    /** How refunds created from now on start: processed (default), pending or failed. */
    setRefundOutcome(outcome: FakeRefund["status"]) {
      refundOutcome = outcome;
    },
    /** The customer pays the link in full: a captured payment with Razorpay's fee and GST. */
    payLink(linkId: string, options: { method?: string; fee?: number; tax?: number } = {}): FakePayment {
      const link = linkOrThrow(linkId);
      if (link.status !== "created") throw new Error(`fake razorpay: link ${linkId} is ${link.status}`);
      const payment: FakePayment = {
        id: randomId("pay"),
        entity: "payment",
        amount: link.amount,
        currency: "INR",
        status: "captured",
        captured: true,
        order_id: link.order_id,
        method: options.method ?? "upi",
        amount_refunded: 0,
        refund_status: null,
        fee: options.fee ?? Math.round(link.amount * 0.0236),
        tax: options.tax ?? Math.round(link.amount * 0.0036),
        created_at: now(),
      };
      payments.set(payment.id, payment);
      link.payments = [
        ...(link.payments ?? []),
        {
          payment_id: payment.id,
          amount: payment.amount,
          status: "captured",
          method: payment.method,
          created_at: payment.created_at,
        },
      ];
      link.amount_paid = link.amount;
      link.status = "paid";
      return payment;
    },
    /**
     * The customer pays a Razorpay order in Checkout: a captured payment (or only authorized, as before
     * Razorpay captures it), and the signature Checkout hands the browser.
     */
    payOrder(
      orderId: string,
      options: {
        method?: string;
        fee?: number;
        tax?: number;
        status?: "captured" | "authorized";
        amount?: number;
      } = {},
    ): { payment: FakePayment; signature: string } {
      const order = orders.get(orderId);
      if (!order) throw new Error(`fake razorpay: no order ${orderId}`);
      if (order.status === "paid") throw new Error(`fake razorpay: order ${orderId} is already paid`);
      const amount = options.amount ?? order.amount;
      const captured = (options.status ?? "captured") === "captured";
      const payment: FakePayment = {
        id: randomId("pay"),
        entity: "payment",
        amount,
        currency: "INR",
        status: captured ? "captured" : "authorized",
        captured,
        order_id: order.id,
        method: options.method ?? "upi",
        amount_refunded: 0,
        refund_status: null,
        fee: options.fee ?? Math.round(amount * 0.0236),
        tax: options.tax ?? Math.round(amount * 0.0036),
        created_at: now(),
      };
      payments.set(payment.id, payment);
      order.attempts += 1;
      if (captured) {
        order.amount_paid = amount;
        order.amount_due = Math.max(0, order.amount - amount);
        order.status = "paid";
      } else {
        order.status = "attempted";
      }
      return { payment, signature: checkoutSignature(order.id, payment.id, keys.keySecret) };
    },
    /** Razorpay captures an authorized payment (automatic capture). */
    capture(paymentId: string) {
      const payment = payments.get(paymentId);
      if (!payment || payment.status !== "authorized")
        throw new Error(`fake razorpay: payment ${paymentId} is not authorized`);
      payment.status = "captured";
      payment.captured = true;
      const order = orders.get(payment.order_id);
      if (order) {
        order.amount_paid = payment.amount;
        order.amount_due = Math.max(0, order.amount - payment.amount);
        order.status = "paid";
      }
    },
    expireLink(linkId: string) {
      linkOrThrow(linkId).status = "expired";
    },
    /** A captured payment that no payment link of the shop knows (another Razorpay product, say). */
    strayPayment(amount: number, options: { createdAt?: number } = {}): FakePayment {
      const payment: FakePayment = {
        id: randomId("pay"),
        entity: "payment",
        amount,
        currency: "INR",
        status: "captured",
        captured: true,
        order_id: randomId("order"),
        method: "card",
        amount_refunded: 0,
        refund_status: null,
        fee: Math.round(amount * 0.0236),
        tax: Math.round(amount * 0.0036),
        created_at: options.createdAt ?? now(),
      };
      payments.set(payment.id, payment);
      return payment;
    },
    /** A refund made in the Razorpay Dashboard. */
    refundInDashboard(paymentId: string, amount: number): FakeRefund {
      const payment = payments.get(paymentId);
      if (!payment) throw new Error(`fake razorpay: no payment ${paymentId}`);
      return makeRefund(payment, amount, null, null);
    },
    /** Razorpay finishes (or gives up on) a pending refund. */
    settleRefund(refundId: string, status: "processed" | "failed") {
      const refund = refunds.get(refundId);
      if (!refund) throw new Error(`fake razorpay: no refund ${refundId}`);
      refund.status = status;
      const payment = payments.get(refund.payment_id);
      if (payment) noteRefund(payment);
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

export type FakeRazorpay = Awaited<ReturnType<typeof startFakeRazorpay>>;

/** The signature Razorpay Checkout returns for a successful payment (HMAC of "order|payment" with the key secret). */
export function checkoutSignature(orderId: string, paymentId: string, keySecret: string): string {
  return createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex");
}

/** X-Razorpay-Signature for a webhook body. */
export function signWebhook(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("hex");
}

/** A webhook body shaped like Razorpay's (only what the shop reads must be right). */
export function webhookBody(
  event: string,
  entities: { payment_link?: FakeLink; payment?: FakePayment; refund?: FakeRefund; order?: FakeOrder },
): string {
  const payload: Record<string, { entity: unknown }> = {};
  for (const [name, entity] of Object.entries(entities)) if (entity) payload[name] = { entity };
  return JSON.stringify({
    entity: "event",
    account_id: "acc_TestAccount01",
    event,
    contains: Object.keys(payload),
    payload,
    created_at: now(),
  });
}
