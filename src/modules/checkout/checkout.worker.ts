import "server-only";

import { getEnv } from "@/config/env";
import { db } from "@/lib/db";
import { purgeExpiredIdempotencyRecords } from "@/lib/idempotency";
import { logger } from "@/lib/logger";

import { notifyNewReturnRequests } from "@/modules/return-requests/return-requests.service";

import { issueDueWebsiteInvoices } from "./auto-invoices.service";
import { expireUnpaidOrders } from "./checkout-payments.service";
import { removeOldOrderRequests, requestOrderProcessing } from "./order-requests.service";

/**
 * The website orders' timer in the admin app (instrumentation.ts), every minute: order requests a signal
 * missed are carried out (they are usually done within a second of the shop app's signal), unpaid website
 * orders past their time are checked with Razorpay and cancelled, the owner is emailed about new return
 * requests, automatic invoices are issued, and once an hour finished requests older than 30 days and
 * expired idempotency records are removed. Each job runs on its own: one that fails is logged and the
 * others still run.
 */

const TICK_MS = 60_000;
const CLEANUP_EVERY_TICKS = 60;

interface WorkerState {
  timer: ReturnType<typeof setInterval> | null;
  ticks: number;
  busy: boolean;
}

const state: WorkerState = ((globalThis as unknown as { __checkoutWorker?: WorkerState }).__checkoutWorker ??= {
  timer: null,
  ticks: 0,
  busy: false,
});

/** Runs one of the minute's jobs; a failure is logged and never keeps the jobs after it from running. */
async function runStep(step: string, job: () => Promise<unknown>): Promise<void> {
  try {
    await job();
  } catch (error) {
    logger.error("checkout checks failed", { step, error });
  }
}

/** Exported for the tests. */
export async function runCheckoutTick(ticks: number): Promise<void> {
  await runStep("order requests", requestOrderProcessing);
  await runStep("unpaid orders", () => expireUnpaidOrders());
  await runStep("return requests", notifyNewReturnRequests);
  await runStep("automatic invoices", issueDueWebsiteInvoices);
  if (ticks % CLEANUP_EVERY_TICKS === 0) {
    await runStep("old order requests", async () => {
      const removed = await removeOldOrderRequests();
      if (removed > 0) logger.info("old order requests removed", { count: removed });
    });
    // Saved answers to repeated requests (Idempotency-Key) are kept a day; without this they piled up.
    await runStep("expired idempotency records", async () => {
      const removed = await purgeExpiredIdempotencyRecords(db);
      if (removed > 0) logger.info("expired idempotency records removed", { count: removed });
    });
  }
}

async function tick(): Promise<void> {
  state.ticks += 1;
  if (state.busy) return;
  state.busy = true;
  try {
    await runCheckoutTick(state.ticks);
  } finally {
    state.busy = false;
  }
}

/** Starts the timer once per process (the admin app; not in tests). */
export function startCheckoutWorker(): void {
  if (state.timer || getEnv().NODE_ENV === "test") return;
  state.timer = setInterval(() => void tick(), TICK_MS);
  state.timer.unref?.();
  setTimeout(() => void tick(), 15_000).unref?.();
  logger.info("checkout worker started", { intervalSeconds: TICK_MS / 1000 });
}
