import "server-only";

import { getEnv } from "@/config/env";
import type { OrderRequestKind, Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { AppError, type ErrorCode, ProviderError } from "@/lib/errors";
import { IdempotencyKeyReusedError } from "@/lib/idempotency";
import { logger } from "@/lib/logger";
import { runsWorkers } from "@/lib/surface";
import { onWorkSignal, signalWork } from "@/lib/work-signal";

import { CHECKOUT_MESSAGES, ORDER_REQUEST_TIMING } from "./checkout.rules";

/**
 * The shop app's order requests (storefront step 6). The shop app's database user cannot read cost
 * prices, tax details or stock counts, which placing an order needs, so:
 * 1. the shop app files the customer's request (once per idempotency key) and wakes the admin app;
 * 2. the admin app's worker claims it (`FOR UPDATE SKIP LOCKED`, with a lease), carries it out in one
 *    transaction and writes the answer back: DONE (with the order) or REJECTED (with the error to show);
 * 3. the shop app waits for the answer (usually well under a second) and answers the customer.
 * A request nobody started in time is given up (ABANDONED) by whichever side notices first, so an order
 * is never placed after the customer was told it failed.
 */

// ───────────── The shop app: file and wait ─────────────

export interface NewOrderRequest {
  kind: OrderRequestKind;
  accountId: string;
  customerId: string;
  idempotencyKey: string;
  requestHash: string;
  payload: Prisma.InputJsonValue;
  /** PAY: the order it is about. */
  orderId?: string | null;
}

/**
 * Files a request once per (account, kind, idempotency key): the same key again returns the request
 * already filed (422 when it was another request).
 */
export async function fileOrderRequest(input: NewOrderRequest): Promise<{ id: string; created: boolean }> {
  const inserted = await db.orderRequest.createMany({
    data: [
      {
        kind: input.kind,
        accountId: input.accountId,
        customerId: input.customerId,
        idempotencyKey: input.idempotencyKey,
        requestHash: input.requestHash,
        payload: input.payload,
        orderId: input.orderId ?? null,
      },
    ],
    skipDuplicates: true,
  });
  const row = await db.orderRequest.findUnique({
    where: {
      accountId_kind_idempotencyKey: {
        accountId: input.accountId,
        kind: input.kind,
        idempotencyKey: input.idempotencyKey,
      },
    },
    select: { id: true, requestHash: true },
  });
  if (!row) throw new Error("The order request could not be read back.");
  if (row.requestHash !== input.requestHash) throw new IdempotencyKeyReusedError();
  const created = inserted.count > 0;
  if (created) await wakeOrderWorker();
  return { id: row.id, created };
}

async function wakeOrderWorker(): Promise<void> {
  await signalWork(db, "order").catch((error: unknown) => logger.warn("order signal failed", { error }));
  // One app for both (development, tests): carry it out here, while the customer's request waits.
  if (runsWorkers(getEnv().APP_SURFACE)) void requestOrderProcessing();
}

export interface OrderRequestAnswer {
  status: "DONE" | "REJECTED";
  result: Prisma.JsonValue;
  orderId: string | null;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for the admin app's answer. Not started in time: the request is given up (nothing was done).
 * Started but slow: waits a little longer, then says to look at the orders before ordering again.
 */
export async function waitForOrderRequest(
  id: string,
  timing: { pollMs: number; waitMs: number; extraWaitMs: number } = ORDER_REQUEST_TIMING,
): Promise<OrderRequestAnswer> {
  let deadline = Date.now() + timing.waitMs;
  let extended = false;
  for (;;) {
    const row = await db.orderRequest.findUnique({
      where: { id },
      select: { status: true, result: true, orderId: true },
    });
    if (!row) throw new Error("The order request disappeared.");
    if (row.status === "DONE" || row.status === "REJECTED") {
      return { status: row.status, result: row.result, orderId: row.orderId };
    }
    if (row.status === "ABANDONED") throw new ProviderError(CHECKOUT_MESSAGES.notPlaced, { unavailable: true });
    if (Date.now() >= deadline) {
      if (row.status === "PENDING") {
        const gaveUp = await db.orderRequest.updateMany({
          where: { id, status: "PENDING" },
          data: { status: "ABANDONED", processedAt: new Date() },
        });
        if (gaveUp.count > 0) {
          logger.warn("order request given up: the admin app did not start it in time", { requestId: id });
          throw new ProviderError(CHECKOUT_MESSAGES.notPlaced, { unavailable: true });
        }
        continue; // Started just now.
      }
      if (extended) throw new ProviderError(CHECKOUT_MESSAGES.slow, { unavailable: true });
      extended = true;
      deadline = Date.now() + timing.extraWaitMs;
    }
    await sleep(timing.pollMs);
  }
}

const ERROR_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  "VALIDATION_ERROR",
  "NOT_FOUND",
  "CONFLICT",
  "INVALID_STATE_TRANSITION",
  "INSUFFICIENT_STOCK",
  "BUSINESS_RULE_VIOLATION",
  "PROVIDER_ERROR",
  "PROVIDER_UNAVAILABLE",
  "INTERNAL_ERROR",
]);

/** The error stored with a REJECTED request, as the customer gets it. */
export function rejectionError(result: Prisma.JsonValue): AppError {
  const record = typeof result === "object" && result !== null && !Array.isArray(result) ? result : {};
  const code = typeof record.code === "string" && ERROR_CODES.has(record.code) ? (record.code as ErrorCode) : null;
  const status = typeof record.status === "number" && record.status >= 400 && record.status < 600 ? record.status : 500;
  const message = typeof record.message === "string" ? record.message : CHECKOUT_MESSAGES.notPlaced;
  return code
    ? new AppError(code, status, message, record.details === undefined ? {} : { details: record.details })
    : new AppError("INTERNAL_ERROR", 500, CHECKOUT_MESSAGES.notPlaced);
}

function errorResult(error: AppError): Prisma.InputJsonValue {
  return {
    code: error.code,
    status: error.status,
    message: error.message,
    ...(error.details !== undefined && { details: error.details as Prisma.InputJsonValue }),
  };
}

// ───────────── The admin app: claim and carry out ─────────────

export interface ClaimedOrderRequest {
  id: string;
  kind: OrderRequestKind;
  accountId: string;
  customerId: string;
  payload: Prisma.JsonValue;
  orderId: string | null;
  attempts: number;
}

/** What carrying out a request came to (the order it is about, and the answer for the shop app). */
export interface OrderRequestOutcome {
  orderId: string;
  result: Prisma.InputJsonValue;
}

export type OrderRequestHandler = (request: ClaimedOrderRequest) => Promise<OrderRequestOutcome>;

const BATCH_SIZE = 10;
const MAX_ROUNDS = 10;

async function handlerFor(kind: OrderRequestKind): Promise<OrderRequestHandler> {
  if (kind === "CANCEL") return (await import("./customer-cancellation.service")).carryOutCancelRequest;
  const checkout = await import("./checkout.service");
  return kind === "PLACE" ? checkout.carryOutPlaceRequest : checkout.carryOutPayRequest;
}

async function finish(
  id: string,
  status: "DONE" | "REJECTED",
  result: Prisma.InputJsonValue,
  orderId?: string,
): Promise<void> {
  await db.orderRequest.updateMany({
    where: { id, status: "PROCESSING" },
    data: { status, result, processedAt: new Date(), ...(orderId && { orderId }) },
  });
}

async function carryOut(id: string): Promise<"DONE" | "REJECTED" | null> {
  const row = await db.orderRequest.findUnique({
    where: { id },
    select: {
      id: true,
      kind: true,
      accountId: true,
      customerId: true,
      payload: true,
      orderId: true,
      attempts: true,
      status: true,
    },
  });
  if (!row || row.status !== "PROCESSING") return null;
  if (row.attempts > ORDER_REQUEST_TIMING.maxAttempts) {
    if (await finishPlacedOrder(row)) return "DONE";
    logger.error("order request given up after several tries", { requestId: id, kind: row.kind });
    await finish(id, "REJECTED", errorResult(new AppError("INTERNAL_ERROR", 500, CHECKOUT_MESSAGES.notPlaced)));
    return "REJECTED";
  }
  try {
    const handle = await handlerFor(row.kind);
    const outcome = await handle(row);
    await finish(id, "DONE", outcome.result, outcome.orderId);
    return "DONE";
  } catch (error) {
    // The order may have been placed before something failed (the request then holds it): never tell the
    // customer "nothing was ordered" about an order that exists.
    if (await finishPlacedOrder(row).catch(() => false)) return "DONE";
    if (!(error instanceof AppError)) {
      logger.error("order request failed", { requestId: id, kind: row.kind, error });
    }
    const appError =
      error instanceof AppError ? error : new AppError("INTERNAL_ERROR", 500, CHECKOUT_MESSAGES.notPlaced);
    await finish(id, "REJECTED", errorResult(appError));
    return "REJECTED";
  }
}

/** A PLACE request whose order was placed (its id is on the request): answered as done. */
async function finishPlacedOrder(row: { id: string; kind: OrderRequestKind }): Promise<boolean> {
  if (row.kind !== "PLACE") return false;
  const current = await db.orderRequest.findUnique({ where: { id: row.id }, select: { orderId: true } });
  if (!current?.orderId) return false;
  logger.warn("order request answered as done: its order was placed before a later step failed", {
    requestId: row.id,
    orderId: current.orderId,
  });
  await finish(row.id, "DONE", { orderId: current.orderId }, current.orderId);
  return true;
}

export interface OrderRequestSummary {
  done: number;
  rejected: number;
  abandoned: number;
}

/** One round of work: gives up on requests nobody started in time, then carries out the due ones. */
export async function processDueOrderRequests(now: Date = new Date()): Promise<OrderRequestSummary> {
  const summary: OrderRequestSummary = { done: 0, rejected: 0, abandoned: 0 };
  const stale = await db.orderRequest.updateMany({
    where: { status: "PENDING", createdAt: { lt: new Date(now.getTime() - ORDER_REQUEST_TIMING.abandonAfterMs) } },
    data: { status: "ABANDONED", processedAt: now },
  });
  summary.abandoned = stale.count;
  const leaseCutoff = new Date(now.getTime() - ORDER_REQUEST_TIMING.leaseMs);
  // A waiting request too old to start is never carried out: the customer may have been told it failed.
  const freshCutoff = new Date(now.getTime() - ORDER_REQUEST_TIMING.abandonAfterMs);
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const claimed = await db.$queryRaw<{ id: string }[]>`
      UPDATE order_requests SET status = 'PROCESSING', claimed_at = now(), attempts = attempts + 1
       WHERE id IN (
         SELECT id FROM order_requests
          WHERE (status = 'PENDING' AND created_at >= ${freshCutoff})
             OR (status = 'PROCESSING' AND claimed_at < ${leaseCutoff})
          ORDER BY created_at
          LIMIT ${BATCH_SIZE}
          FOR UPDATE SKIP LOCKED)
      RETURNING id`;
    for (const { id } of claimed) {
      const outcome = await carryOut(id);
      if (outcome === "DONE") summary.done += 1;
      else if (outcome === "REJECTED") summary.rejected += 1;
    }
    if (claimed.length < BATCH_SIZE) break;
  }
  if (summary.done + summary.rejected + summary.abandoned > 0) logger.info("order requests handled", { ...summary });
  return summary;
}

const runner = ((
  globalThis as unknown as { __orderRequestRunner?: { running: Promise<void> | null; again: boolean } }
).__orderRequestRunner ??= { running: null, again: false });

/** Starts a round of work, or joins the one already running (which then does one more round). */
export function requestOrderProcessing(): Promise<void> {
  if (runner.running) {
    runner.again = true;
    return runner.running;
  }
  runner.running = (async () => {
    try {
      do {
        runner.again = false;
        await processDueOrderRequests();
      } while (runner.again);
    } catch (error) {
      logger.error("order request processing failed", { error });
    } finally {
      runner.running = null;
    }
  })();
  return runner.running;
}

/** Removes finished requests after 30 days (the orders themselves stay). */
export async function removeOldOrderRequests(now: Date = new Date()): Promise<number> {
  const removed = await db.orderRequest.deleteMany({
    where: {
      status: { in: ["DONE", "REJECTED", "ABANDONED"] },
      createdAt: { lt: new Date(now.getTime() - 30 * 24 * 60 * 60_000) },
    },
  });
  return removed.count;
}

onWorkSignal("order", requestOrderProcessing);
