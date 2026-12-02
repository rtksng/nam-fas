import "server-only";

import { after } from "next/server";

import { getEnv } from "@/config/env";
import type { Prisma } from "@/generated/prisma/client";
import { db, withTransaction } from "@/lib/db";
import { AppError } from "@/lib/errors";
import { logger } from "@/lib/logger";
import { RazorpayError } from "@/lib/payments/razorpay";
import { runsWorkers } from "@/lib/surface";
import { onWorkSignal, signalWork } from "@/lib/work-signal";

/**
 * Webhooks from every provider (Razorpay; the courier), stored the moment they arrive and handled by the
 * admin app's worker (docs/storefront-plan.md §7–8):
 * - The receiving route checks the provider's signature or secret, then stores the event once (the pair
 *   provider + event id is unique) with only what handling needs, and answers at once.
 * - The event is handled right after the response when this app runs the workers, and the admin app is
 *   woken (NOTIFY) when the shop app received it; a timer picks up anything left over.
 * - Rows are claimed with `FOR UPDATE SKIP LOCKED` and a lease, so several processes never handle an
 *   event twice. A failing event is tried again on a schedule (about a day in all), then given up.
 * Each provider's module handles its own events (dynamic imports below keep this module free of cycles).
 */

export type WebhookProvider = "RAZORPAY" | "DELHIVERY";

export interface StoredWebhookEvent {
  id: string;
  provider: WebhookProvider;
  eventType: string;
  payload: Prisma.JsonValue;
  attempts: number;
}

export interface WebhookHandler {
  /** Handles one event; "IGNORED" when it is not about anything of this shop. */
  handle(event: StoredWebhookEvent): Promise<"PROCESSED" | "IGNORED">;
  /** Called once when the event is given up (e.g. to alert the owner). Never throws. */
  givenUp?(event: StoredWebhookEvent, reason: string): Promise<void>;
}

async function handlerFor(provider: WebhookProvider): Promise<WebhookHandler> {
  if (provider === "RAZORPAY")
    return (await import("@/modules/razorpay/razorpay-webhooks.service")).razorpayWebhookHandler;
  return (await import("@/modules/shipping/courier-webhooks.service")).courierWebhookHandler;
}

/** A crashed worker's claim on an event expires after this. */
const CLAIM_LEASE_MS = 5 * 60_000;
/** Waits before each new try of a failing event (about a day in all), then it is given up. */
const RETRY_DELAYS_MS = [
  30_000,
  2 * 60_000,
  10 * 60_000,
  30 * 60_000,
  60 * 60_000,
  3 * 60 * 60_000,
  6 * 60 * 60_000,
  12 * 60 * 60_000,
];
const BATCH_SIZE = 20;
const MAX_ROUNDS = 10;
/** The timer that picks up anything a signal or the after-response run missed. */
const WORKER_INTERVAL_MS = 60_000;
/** Handled events are kept this long (for questions about a payment or a delivery), then removed. */
const KEEP_HANDLED_EVENTS_MS = 30 * 24 * 60 * 60_000;
const CLEANUP_INTERVAL_MS = 60 * 60_000;

// ───────────── Storing ─────────────

export interface NewWebhookEvent {
  provider: WebhookProvider;
  /** Unique per provider: a repeated delivery is stored once. */
  eventId: string;
  eventType: string;
  /** Only what handling needs (no personal or card details). */
  payload: Prisma.InputJsonValue;
  occurredAt?: Date | null;
  /** False for events of a kind the shop does not act on: kept as IGNORED. */
  handled?: boolean;
}

/** Stores an event once and starts its handling (here, or by waking the admin app). */
export async function storeWebhookEvent(event: NewWebhookEvent): Promise<{ duplicate: boolean }> {
  const handled = event.handled ?? true;
  const result = await db.webhookEvent.createMany({
    data: [
      {
        provider: event.provider,
        eventId: event.eventId,
        eventType: event.eventType,
        payload: event.payload,
        status: handled ? "PENDING" : "IGNORED",
        processedAt: handled ? null : new Date(),
        lastError: handled ? null : "Not an event this shop handles.",
        occurredAt: event.occurredAt ?? null,
      },
    ],
    skipDuplicates: true,
  });
  if (handled && result.count > 0) {
    await signalWork(db, "webhook").catch((error: unknown) => logger.warn("webhook signal failed", { error }));
    scheduleWebhookProcessing();
  }
  return { duplicate: result.count === 0 };
}

// ───────────── Handling ─────────────

function failureText(error: unknown): string {
  if (error instanceof AppError || error instanceof RazorpayError) return error.message.slice(0, 500);
  return "Unexpected error (details are in the server log).";
}

/** Claims up to `limit` due events (oldest first) for this worker. */
async function claimDueEvents(limit: number): Promise<string[]> {
  const leaseExpired = new Date(Date.now() - CLAIM_LEASE_MS);
  return withTransaction(async (tx) => {
    const rows = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM webhook_events
      WHERE (status = 'PENDING' AND next_attempt_at <= now())
         OR (status = 'PROCESSING' AND claimed_at < ${leaseExpired})
      ORDER BY received_at
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED`;
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    await tx.$executeRaw`
      UPDATE webhook_events
      SET status = 'PROCESSING', claimed_at = now(), attempts = attempts + 1, updated_at = now()
      WHERE id = ANY(${ids}::uuid[])`;
    return ids;
  });
}

export interface WebhookProcessingSummary {
  processed: number;
  ignored: number;
  retrying: number;
  failed: number;
}

/** Handles one claimed event and records the outcome. Never throws. */
async function processClaimedEvent(id: string, summary: WebhookProcessingSummary): Promise<void> {
  const row = await db.webhookEvent.findUnique({
    where: { id },
    select: { id: true, provider: true, eventType: true, payload: true, attempts: true, status: true },
  });
  if (!row || row.status !== "PROCESSING") return;
  const event: StoredWebhookEvent = { ...row, provider: row.provider as WebhookProvider };
  let handler: WebhookHandler | null = null;
  try {
    handler = await handlerFor(event.provider);
    const outcome = await handler.handle(event);
    await db.webhookEvent.update({
      where: { id },
      data: {
        status: outcome,
        processedAt: new Date(),
        claimedAt: null,
        lastError: outcome === "IGNORED" ? "Not about anything of this shop." : null,
      },
    });
    if (outcome === "PROCESSED") summary.processed += 1;
    else summary.ignored += 1;
  } catch (error) {
    const message = failureText(error);
    const delay = RETRY_DELAYS_MS[event.attempts - 1];
    if (!(error instanceof AppError) && !(error instanceof RazorpayError)) {
      logger.error("webhook could not be handled", {
        eventId: id,
        provider: event.provider,
        eventType: event.eventType,
        error,
      });
    } else {
      logger.warn("webhook not handled yet", { eventId: id, provider: event.provider, reason: message });
    }
    if (delay === undefined) {
      await db.webhookEvent.update({ where: { id }, data: { status: "FAILED", claimedAt: null, lastError: message } });
      summary.failed += 1;
      await handler?.givenUp?.(event, message);
    } else {
      await db.webhookEvent.update({
        where: { id },
        data: { status: "PENDING", claimedAt: null, lastError: message, nextAttemptAt: new Date(Date.now() + delay) },
      });
      summary.retrying += 1;
    }
  }
}

/** Handles every due webhook event (oldest first). Safe to run in several processes at once. */
export async function processDueWebhookEvents(): Promise<WebhookProcessingSummary> {
  const summary: WebhookProcessingSummary = { processed: 0, ignored: 0, retrying: 0, failed: 0 };
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    const ids = await claimDueEvents(BATCH_SIZE);
    for (const id of ids) await processClaimedEvent(id, summary);
    if (ids.length < BATCH_SIZE) break;
  }
  if (summary.processed + summary.ignored + summary.retrying + summary.failed > 0) {
    logger.info("webhooks handled", { ...summary });
  }
  return summary;
}

/**
 * Removes handled (PROCESSED or IGNORED) events older than 30 days, from every provider. Failed ones
 * stay, for the owner to look at.
 */
export async function removeOldWebhookEvents(now: Date = new Date()): Promise<number> {
  const removed = await db.webhookEvent.deleteMany({
    where: {
      status: { in: ["PROCESSED", "IGNORED"] },
      receivedAt: { lt: new Date(now.getTime() - KEEP_HANDLED_EVENTS_MS) },
    },
  });
  if (removed.count > 0) logger.info("old webhooks removed", { count: removed.count });
  return removed.count;
}

interface Runner {
  running: Promise<void> | null;
  again: boolean;
  timer: ReturnType<typeof setInterval> | null;
  cleanup?: ReturnType<typeof setInterval> | null;
}

const runner: Runner = ((globalThis as unknown as { __webhookRunner?: Runner }).__webhookRunner ??= {
  running: null,
  again: false,
  timer: null,
  cleanup: null,
});

/** Starts a processing run, or joins the one already running (which then does one more round). */
export function requestWebhookProcessing(): Promise<void> {
  if (runner.running) {
    runner.again = true;
    return runner.running;
  }
  runner.running = (async () => {
    try {
      do {
        runner.again = false;
        await processDueWebhookEvents();
      } while (runner.again);
    } catch (error) {
      logger.error("webhook processing failed", { error });
    } finally {
      runner.running = null;
    }
  })();
  return runner.running;
}

/**
 * Handles stored events right after the current response, when this app runs the workers (the shop
 * app only signals). Outside a request the worker's timer or the signal does it.
 */
export function scheduleWebhookProcessing(): void {
  if (!runsWorkers(getEnv().APP_SURFACE)) return;
  try {
    after(() => requestWebhookProcessing());
  } catch {
    // Not inside a request scope.
  }
}

/** Starts the timers once per process (the admin app; not in tests). */
export function startWebhookWorker(): void {
  if (runner.timer || getEnv().NODE_ENV === "test") return;
  runner.timer = setInterval(() => void requestWebhookProcessing(), WORKER_INTERVAL_MS);
  runner.timer.unref?.();
  setTimeout(() => void requestWebhookProcessing(), 10_000).unref?.();
  runner.cleanup = setInterval(
    () =>
      void removeOldWebhookEvents().catch((error: unknown) =>
        logger.warn("old webhooks could not be removed", { error }),
      ),
    CLEANUP_INTERVAL_MS,
  );
  runner.cleanup.unref?.();
  logger.info("webhook worker started", { intervalSeconds: WORKER_INTERVAL_MS / 1000 });
}

onWorkSignal("webhook", requestWebhookProcessing);
